from __future__ import annotations

import asyncio
import ipaddress
import os
import random
import re
import time
from contextlib import suppress
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from poller.exceptions import BotCheckError, HttpStatusError, RateLimitedError, SourceFetchError

USER_AGENT = "nightjar/0.1 (+https://github.com/skptre/nightjar)"

DEFAULT_CONNECT_TIMEOUT = 30.0
DEFAULT_READ_TIMEOUT = 60.0
MAX_RETRIES = 3
BASE_DELAY = 1.0
MIN_HOST_DELAY = 1.0
MAX_JITTER = 0.5

_DNS_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.IGNORECASE)
_NON_PUBLIC_SUFFIXES = (".local", ".internal", ".localhost", ".home", ".arpa")


DEFAULT_HOST_BUDGET = 500

# Workday rate-limits one IP across every tenant. An exhausted 429 defers that
# board; after WORKDAY_BREAKER_STRIKES in a row the rest of the run leaves
# Workday alone, since waiting out a refusing tenant only burns the run.
WORKDAY_HOST_SUFFIX = ".myworkdayjobs.com"
WORKDAY_LIMIT_GROUP = "workday"
WORKDAY_RATE_LIMIT_DELAY = 3.0
MAX_RETRY_AFTER = 60.0

# Slow mode, for shared CI addresses that Workday throttles hard (GitHub
# Actions): every Workday request goes through one queue at a steady pace, and a
# 429 is waited out properly before the next attempt.
WORKDAY_SLOW_ENV = "NIGHTJAR_WORKDAY_SLOW"
WORKDAY_SLOW_PACE = 2.0
WORKDAY_SLOW_429_WAIT = 20.0
WORKDAY_BREAKER_STRIKES = 3

# Relay: the hourly run's Workday requests go through a Cloudflare Worker
# (relay/worker.js), because Workday bot-checks GitHub's addresses on nearly every
# board. Requests are not disguised: they keep Nightjar's User-Agent, and a board
# that bot-checks the relay too is left alone like any other.
WORKDAY_RELAY_ENV = "NIGHTJAR_WORKDAY_RELAY"
WORKDAY_RELAY_KEY_ENV = "NIGHTJAR_WORKDAY_RELAY_KEY"
_RELAY_SEND = ("accept", "content-type", "if-none-match", "if-modified-since")


class WorkdayRelayTransport(httpx.AsyncBaseTransport):
    """Sends each Workday request through the relay and returns Workday's answer as is."""

    def __init__(
        self, relay_url: str, key: str, inner: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._relay = httpx.URL(relay_url)
        self._key = key
        self._inner = inner or httpx.AsyncHTTPTransport()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        content = await request.aread()
        headers = [(k, v) for k, v in request.headers.items() if k.lower() in _RELAY_SEND]
        headers.append(("x-relay-key", self._key))
        relayed = httpx.Request(
            request.method,
            self._relay.copy_merge_params({"u": str(request.url)}),
            headers=headers,
            content=content,
            extensions=request.extensions,
        )
        return await self._inner.handle_async_request(relayed)

    async def aclose(self) -> None:
        await self._inner.aclose()


def workday_relay_from_env() -> WorkdayRelayTransport | None:
    """The relay, when both its address and its key are set."""
    url = os.environ.get(WORKDAY_RELAY_ENV, "").strip()
    key = os.environ.get(WORKDAY_RELAY_KEY_ENV, "").strip()
    if not url or not key:
        return None
    # Plain http only to this computer, for trying the relay out with `wrangler dev`.
    if not url.startswith(("https://", "http://localhost:", "http://127.0.0.1:")):
        raise ValueError(f"{WORKDAY_RELAY_ENV} must be an https address")
    return WorkdayRelayTransport(url, key)

NOT_MODIFIED = object()


def _brief(body: str) -> str:
    """A short, one-line version of an error body for logs (no HTML pages)."""
    if re.match(r"\s*<(?:!doctype|html)", body, re.I):
        title = re.search(r"<title[^>]*>([^<]{1,120})</title>", body, re.I)
        return f"HTML page ({title.group(1).strip()})" if title else "HTML page"
    return " ".join(body.split())[:200]


def _bot_check(response: httpx.Response, source: str, company_slug: str) -> BotCheckError | None:
    """A Cloudflare challenge page (sent with a 403 or 429) is a bot check, not a rate limit."""
    if response.headers.get("cf-mitigated", "").lower() != "challenge":
        return None
    return BotCheckError(
        source,
        company_slug,
        f"HTTP {response.status_code}: the site answered with a bot check (Cloudflare challenge)",
    )


def is_public_hostname(hostname: str) -> bool:
    """Reject local/private URL targets before discovery makes a request."""
    host = hostname.casefold().rstrip(".").strip("[]")
    if not host or host == "localhost" or host.endswith(_NON_PUBLIC_SUFFIXES):
        return False
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        labels = host.split(".")
        return len(labels) >= 2 and all(_DNS_LABEL_RE.fullmatch(label) for label in labels)
    return address.is_global


class RateLimitedClient:
    def __init__(
        self,
        connect_timeout: float = DEFAULT_CONNECT_TIMEOUT,
        read_timeout: float = DEFAULT_READ_TIMEOUT,
        host_budget: int = DEFAULT_HOST_BUDGET,
        slow_workday: bool | None = None,
        workday_relay: WorkdayRelayTransport | None = None,
    ) -> None:
        self._client: httpx.AsyncClient | None = None
        self._connect_timeout = connect_timeout
        self._read_timeout = read_timeout
        self._host_locks: dict[str, asyncio.Lock] = {}
        self._host_last_request: dict[str, float] = {}
        self._http_cache: dict[str, dict[str, str]] = {}
        self._host_request_counts: dict[str, int] = {}
        self._source_request_counts: dict[str, int] = {}
        self._host_budget = host_budget
        self._rate_limited: set[str] = set()
        self._limit_strikes: dict[str, int] = {}
        self._bot_checked: set[str] = set()
        if slow_workday is None:
            slow_workday = os.environ.get(WORKDAY_SLOW_ENV, "") not in ("", "0")
        self.slow_workday = slow_workday
        self.workday_relay = (
            workday_relay if workday_relay is not None else workday_relay_from_env()
        )

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                headers={"User-Agent": USER_AGENT},
                timeout=httpx.Timeout(
                    connect=self._connect_timeout,
                    read=self._read_timeout,
                    write=self._read_timeout,
                    pool=self._read_timeout,
                ),
                follow_redirects=True,
                mounts=(
                    {f"all://*{WORKDAY_HOST_SUFFIX}": self.workday_relay}
                    if self.workday_relay is not None
                    else None
                ),
            )
        return self._client

    def _slow(self, host: str) -> bool:
        return self.slow_workday and host.endswith(WORKDAY_HOST_SUFFIX)

    def _pace_key(self, host: str) -> str:
        """In slow mode all Workday tenants share one queue and one pace."""
        return WORKDAY_LIMIT_GROUP if self._slow(host) else host

    def _get_host_lock(self, host: str) -> asyncio.Lock:
        key = self._pace_key(host)
        if key not in self._host_locks:
            self._host_locks[key] = asyncio.Lock()
        return self._host_locks[key]

    async def _enforce_host_delay(self, host: str) -> None:
        key = self._pace_key(host)
        last = self._host_last_request.get(key, 0.0)
        elapsed = time.monotonic() - last
        base = WORKDAY_SLOW_PACE if self._slow(host) else MIN_HOST_DELAY
        min_delay = base + random.uniform(0, MAX_JITTER)
        if elapsed < min_delay:
            await asyncio.sleep(min_delay - elapsed)
        self._host_last_request[key] = time.monotonic()

    @staticmethod
    def limit_group(host: str) -> str:
        """Hosts that share one rate limiter (all Workday tenants) share a group."""
        return WORKDAY_LIMIT_GROUP if host.endswith(WORKDAY_HOST_SUFFIX) else host

    def is_rate_limited(self, group: str) -> bool:
        return group in self._rate_limited

    def rate_limited_groups(self) -> list[str]:
        return sorted(self._rate_limited)

    def _check_rate_limit(self, host: str, source: str, company_slug: str) -> None:
        # A site that showed a bot check is left alone for the rest of the run.
        if host in self._bot_checked or self.limit_group(host) in self._rate_limited:
            raise RateLimitedError(source, company_slug, f"{host} is refusing this run")

    def _strike(self, host: str) -> None:
        """Count a refusal; WORKDAY_BREAKER_STRIKES in a row stop Workday this run."""
        group = self.limit_group(host)
        strikes = self._limit_strikes.get(group, 0) + 1
        self._limit_strikes[group] = strikes
        if group == WORKDAY_LIMIT_GROUP and strikes >= WORKDAY_BREAKER_STRIKES:
            self._rate_limited.add(group)

    def _strike_bot_check(self, host: str) -> None:
        """A bot check rules out its board. From GitHub a run of them means Workday is checking
        this whole address, so they count toward stopping Workday. Through the relay each is
        that company's own setting, and the boards that answer still should be read."""
        if self.workday_relay is not None and host.endswith(WORKDAY_HOST_SUFFIX):
            return
        self._strike(host)

    def _trip_rate_limit(self, host: str, source: str, company_slug: str) -> RateLimitedError:
        """An exhausted 429 defers this board; enough in a row stop the group."""
        self._strike(host)
        if self.limit_group(host) != WORKDAY_LIMIT_GROUP:
            self._rate_limited.add(self.limit_group(host))
        return RateLimitedError(
            source, company_slug, f"HTTP 429 after {MAX_RETRIES} attempts from {host}"
        )

    def _clear_strikes(self, host: str) -> None:
        self._limit_strikes.pop(self.limit_group(host), None)

    def _retry_delay(self, host: str, response: httpx.Response, attempt: int) -> float:
        if response.status_code == 429:
            floor = WORKDAY_SLOW_429_WAIT * (attempt + 1) if self._slow(host) else 0.0
            retry_after = response.headers.get("Retry-After")
            if retry_after is not None:
                with suppress(ValueError):
                    return max(floor, min(float(retry_after), MAX_RETRY_AFTER))
            if floor:
                return floor + random.uniform(0, floor / 4)
            if host.endswith(WORKDAY_HOST_SUFFIX):
                delay = WORKDAY_RATE_LIMIT_DELAY * (2**attempt)
                return float(min(delay, MAX_RETRY_AFTER) + random.uniform(0, delay / 2))
        return float(BASE_DELAY * (2**attempt))

    def _check_host_budget(self, host: str) -> bool:
        count = self._host_request_counts.get(host, 0)
        return count < self._host_budget

    def _record_request(
        self, host: str, source: str = "", company_slug: str = "",
    ) -> None:
        self._host_request_counts[host] = self._host_request_counts.get(host, 0) + 1
        if source and company_slug:
            key = f"{source}:{company_slug}"
            self._source_request_counts[key] = self._source_request_counts.get(key, 0) + 1

    def source_request_counts(self) -> dict[str, int]:
        return dict(self._source_request_counts)

    def _get_conditional_headers(self, url: str) -> dict[str, str]:
        headers: dict[str, str] = {}
        entry = self._http_cache.get(url)
        if entry:
            if "etag" in entry:
                headers["If-None-Match"] = entry["etag"]
            if "last_modified" in entry:
                headers["If-Modified-Since"] = entry["last_modified"]
        return headers

    def _update_cache(self, url: str, response: httpx.Response) -> None:
        etag = response.headers.get("ETag")
        last_mod = response.headers.get("Last-Modified")
        if etag or last_mod:
            entry: dict[str, str] = {}
            if etag:
                entry["etag"] = etag
            if last_mod:
                entry["last_modified"] = last_mod
            self._http_cache[url] = entry

    def load_cache(self, cache_data: dict[str, dict[str, str]]) -> None:
        self._http_cache = dict(cache_data)

    def dump_cache(self) -> dict[str, dict[str, str]]:
        return dict(self._http_cache)

    async def get_json(
        self,
        url: str,
        source: str = "",
        company_slug: str = "",
        params: dict[str, str] | None = None,
        allow_plain_text: bool = False,
        use_conditional: bool = False,
        headers: dict[str, str] | None = None,
    ) -> Any:
        host = urlparse(url).hostname or ""
        lock = self._get_host_lock(host)
        extra_headers = headers or {}

        if not self._check_host_budget(host):
            raise SourceFetchError(
                source, company_slug,
                f"host budget exceeded for {host} ({self._host_budget} requests)",
            )

        last_status: int = 0
        last_body: str = ""

        cond_headers = self._get_conditional_headers(url)

        self._check_rate_limit(host, source, company_slug)
        for attempt in range(MAX_RETRIES):
            async with lock:
                self._check_rate_limit(host, source, company_slug)
                await self._enforce_host_delay(host)
                self._record_request(host, source, company_slug)

                client = await self._get_client()
                try:
                    response = await client.get(
                        url, params=params, headers={**extra_headers, **cond_headers},
                        follow_redirects=not bool(extra_headers),
                    )
                except httpx.HTTPError as exc:
                    last_body = str(exc)
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(BASE_DELAY * (2**attempt))
                        continue
                    raise SourceFetchError(
                        source, company_slug, f"network error: {exc}"
                    ) from exc

                last_status = response.status_code
                last_body = response.text[:500]

                if (extra_headers and 300 <= response.status_code < 400
                        and response.status_code != 304):
                    raise SourceFetchError(source, company_slug, "authenticated request redirected")
                if response.status_code == 304:
                    if use_conditional:
                        return NOT_MODIFIED
                    cond_headers = {}
                    if attempt < MAX_RETRIES - 1:
                        continue
                    raise SourceFetchError(
                        source, company_slug,
                        "server returned 304 without conditional request",
                    )

                challenged = _bot_check(response, source, company_slug)
                if challenged is not None:
                    self._bot_checked.add(host)
                    self._strike_bot_check(host)
                    raise challenged
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(self._retry_delay(host, response, attempt))
                        continue
                    if response.status_code == 429:
                        raise self._trip_rate_limit(host, source, company_slug)

                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"HTTP {response.status_code} after {MAX_RETRIES} attempts: "
                        f"{_brief(last_body)}",
                    )

                if response.status_code >= 400:
                    raise HttpStatusError(
                        source,
                        company_slug,
                        response.status_code,
                        f"HTTP {response.status_code}: {_brief(last_body)}",
                    )

                self._update_cache(url, response)

                content_type = response.headers.get("content-type", "")
                json_like = "json" in content_type or "javascript" in content_type
                plain_ok = allow_plain_text and "text/plain" in content_type
                if not json_like and not plain_ok:
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"expected JSON but got content-type '{content_type}': "
                        f"{_brief(last_body)}",
                    )

                self._clear_strikes(host)
                return response.json()

        raise SourceFetchError(  # pragma: no cover — loop always returns or raises
            source,
            company_slug,
            f"exhausted {MAX_RETRIES} retries (last status={last_status}): "
            f"{_brief(last_body)}",
        )

    async def get_text(
        self,
        url: str,
        source: str = "",
        company_slug: str = "",
        params: dict[str, str] | None = None,
        follow_redirects: bool = True,
    ) -> str:
        """Fetch public text/NDJSON with the standard retry and rate-limit policy."""
        host = urlparse(url).hostname or ""
        lock = self._get_host_lock(host)
        last_status = 0
        last_body = ""

        for attempt in range(MAX_RETRIES):
            if not self._check_host_budget(host):
                raise SourceFetchError(
                    source,
                    company_slug,
                    f"host budget exceeded for {host} ({self._host_budget} requests)",
                )
            async with lock:
                self._check_rate_limit(host, source, company_slug)
                await self._enforce_host_delay(host)
                self._record_request(host, source, company_slug)
                client = await self._get_client()
                try:
                    response = await client.get(
                        url,
                        params=params,
                        headers={"User-Agent": USER_AGENT},
                        follow_redirects=follow_redirects,
                    )
                except httpx.HTTPError as exc:
                    last_body = str(exc)
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(BASE_DELAY * (2**attempt))
                        continue
                    raise SourceFetchError(
                        source, company_slug, f"network error: {exc}"
                    ) from exc

                last_status = response.status_code
                last_body = response.text[:500]
                if not follow_redirects and 300 <= response.status_code < 400:
                    location = response.headers.get("Location")
                    if not location:
                        raise SourceFetchError(
                            source,
                            company_slug,
                            f"HTTP {response.status_code} redirect lacked Location",
                        )
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"redirect {response.status_code}: {urljoin(url, location)}",
                    )
                challenged = _bot_check(response, source, company_slug)
                if challenged is not None:
                    self._bot_checked.add(host)
                    self._strike_bot_check(host)
                    raise challenged
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt < MAX_RETRIES - 1:
                        delay = BASE_DELAY * (2**attempt)
                        if response.status_code == 429:
                            retry_after = response.headers.get("Retry-After")
                            if retry_after is not None:
                                with suppress(ValueError):
                                    delay = float(retry_after)
                        await asyncio.sleep(delay)
                        continue
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"HTTP {response.status_code} after {MAX_RETRIES} attempts: "
                        f"{_brief(last_body)}",
                    )
                if response.status_code >= 400:
                    raise HttpStatusError(
                        source,
                        company_slug,
                        response.status_code,
                        f"HTTP {response.status_code}: {_brief(last_body)}",
                    )
                content_type = response.headers.get("content-type", "").casefold()
                textual = (
                    not content_type
                    or "text/" in content_type
                    or "json" in content_type
                    or "javascript" in content_type
                    or "xml" in content_type
                )
                if not textual:
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"expected text but got content-type '{content_type}'",
                    )
                return response.text

        raise SourceFetchError(  # pragma: no cover — loop always returns or raises
            source,
            company_slug,
            f"exhausted {MAX_RETRIES} retries (last status={last_status}): "
            f"{_brief(last_body)}",
        )

    async def resolve_url(
        self,
        url: str,
        *,
        source: str = "",
        company_slug: str = "",
        max_redirects: int = 3,
    ) -> tuple[str, int]:
        """Resolve a public URL with an explicit, bounded redirect chain."""
        if max_redirects < 0 or max_redirects > 3:
            raise ValueError("max_redirects must be between 0 and 3")
        current = url
        redirect_count = 0

        while True:
            parsed = urlparse(current)
            if (
                parsed.scheme not in {"http", "https"}
                or parsed.username
                or parsed.password
                or not parsed.hostname
                or not is_public_hostname(parsed.hostname)
            ):
                raise SourceFetchError(source, company_slug, "unsafe redirect URL")
            host = parsed.hostname
            lock = self._get_host_lock(host)
            response: httpx.Response | None = None

            for attempt in range(MAX_RETRIES):
                if not self._check_host_budget(host):
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"host budget exceeded for {host} ({self._host_budget} requests)",
                    )
                async with lock:
                    await self._enforce_host_delay(host)
                    self._record_request(host, source, company_slug)
                    client = await self._get_client()
                    try:
                        response = await client.get(
                            current,
                            follow_redirects=False,
                            headers={"User-Agent": USER_AGENT},
                        )
                    except httpx.HTTPError as exc:
                        if attempt < MAX_RETRIES - 1:
                            await asyncio.sleep(BASE_DELAY * (2**attempt))
                            continue
                        raise SourceFetchError(
                            source, company_slug, f"network error: {exc}"
                        ) from exc
                    challenged = _bot_check(response, source, company_slug)
                    if challenged is not None:
                        self._bot_checked.add(host)
                        self._strike_bot_check(host)
                        raise challenged
                    if response.status_code == 429 or response.status_code >= 500:
                        if attempt < MAX_RETRIES - 1:
                            await asyncio.sleep(BASE_DELAY * (2**attempt))
                            continue
                        raise SourceFetchError(
                            source,
                            company_slug,
                            f"HTTP {response.status_code} after {MAX_RETRIES} attempts",
                        )
                    break

            if response is None:  # pragma: no cover — retry loop returns or raises
                raise SourceFetchError(source, company_slug, "no redirect response")
            if response.status_code >= 400:
                raise SourceFetchError(
                    source, company_slug, f"HTTP {response.status_code}"
                )
            if response.status_code not in {301, 302, 303, 307, 308}:
                return str(response.url), response.status_code
            location = response.headers.get("Location")
            if not location:
                raise SourceFetchError(
                    source, company_slug, "redirect response lacked Location"
                )
            if redirect_count >= max_redirects:
                raise SourceFetchError(
                    source,
                    company_slug,
                    f"redirect limit exceeded ({max_redirects})",
                )
            current = urljoin(current, location)
            redirect_count += 1

    async def post_json(
        self,
        url: str,
        *,
        json_body: dict[str, Any] | None = None,
        source: str = "",
        company_slug: str = "",
    ) -> Any:
        host = urlparse(url).hostname or ""
        lock = self._get_host_lock(host)

        if not self._check_host_budget(host):
            raise SourceFetchError(
                source, company_slug,
                f"host budget exceeded for {host} ({self._host_budget} requests)",
            )

        last_status: int = 0
        last_body: str = ""

        self._check_rate_limit(host, source, company_slug)
        for attempt in range(MAX_RETRIES):
            async with lock:
                self._check_rate_limit(host, source, company_slug)
                await self._enforce_host_delay(host)
                self._record_request(host, source, company_slug)

                client = await self._get_client()
                try:
                    response = await client.post(url, json=json_body)
                except httpx.HTTPError as exc:
                    last_body = str(exc)
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(BASE_DELAY * (2**attempt))
                        continue
                    raise SourceFetchError(
                        source, company_slug, f"network error: {exc}"
                    ) from exc

                last_status = response.status_code
                last_body = response.text[:500]

                challenged = _bot_check(response, source, company_slug)
                if challenged is not None:
                    self._bot_checked.add(host)
                    self._strike_bot_check(host)
                    raise challenged
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt < MAX_RETRIES - 1:
                        await asyncio.sleep(self._retry_delay(host, response, attempt))
                        continue
                    if response.status_code == 429:
                        raise self._trip_rate_limit(host, source, company_slug)

                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"HTTP {response.status_code} after {MAX_RETRIES} attempts: "
                        f"{_brief(last_body)}",
                    )

                if response.status_code >= 400:
                    raise HttpStatusError(
                        source,
                        company_slug,
                        response.status_code,
                        f"HTTP {response.status_code}: {_brief(last_body)}",
                    )

                content_type = response.headers.get("content-type", "")
                if "json" not in content_type and "javascript" not in content_type:
                    raise SourceFetchError(
                        source,
                        company_slug,
                        f"expected JSON but got content-type '{content_type}': "
                        f"{_brief(last_body)}",
                    )

                self._clear_strikes(host)
                return response.json()

        raise SourceFetchError(
            source,
            company_slug,
            f"exhausted {MAX_RETRIES} retries (last status={last_status}): "
            f"{_brief(last_body)}",
        )

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def __aenter__(self) -> RateLimitedClient:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.close()
