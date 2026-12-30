from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from typing import TYPE_CHECKING, Any

from poller.exceptions import HttpStatusError, RateLimitedError, SourceFetchError, SourceParseError
from poller.filter import is_explicitly_non_us, is_student_role, is_us_location
from poller.models import Company, Posting, RawPosting, SourceConfig, compute_posting_id
from poller.normalize import clean_title, normalize_location, normalize_locations
from poller.pagination import PaginationGuard
from poller.sources.base import SourceAdapter

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from poller.http import RateLimitedClient

WORKDAY_PAGE_LIMIT = 20
WORKDAY_PAGE_DELAY_MIN = 1.0
WORKDAY_PAGE_DELAY_MAX = 2.0
WORKDAY_THROTTLE_RETRIES = 3
WORKDAY_THROTTLE_DELAY = 3.0
WORKDAY_MAX_UNUSABLE = 3
WORKDAY_RESULT_CAP = 2000
# A facet must list at least this share of a capped search to split it.
WORKDAY_MIN_FACET_COVERAGE = 0.9

# Search mode: read only what an internship search finds, not every job on the
# board. A board this small or smaller is read whole: a few pages cost no more.
# Any job the feed has open on the board that no search found is looked up on its
# own before it may close, so a search that misses a job never closes it.
WORKDAY_FULL_ENV = "NIGHTJAR_WORKDAY_FULL"
WORKDAY_SEARCH_TERMS: tuple[str, ...] = (
    "intern",
    "internship",
    "student",
    "summer",
    "coop",
    "trainee",
    "apprentice",
)
WORKDAY_SEARCH_MIN_TOTAL = 100
# Workday ranks a search by relevance, titles first: after this many pages in a row
# without one internship title, the rest of a loose word's matches ("intern" also
# matches "international") are other jobs, and the word is done.
WORKDAY_SEARCH_QUIET_PAGES = 2
# More open jobs missing than this at once (or a fifth of the board's open jobs, when
# that is more) is not normal churn: read the board whole.
WORKDAY_MAX_LOOKUPS = 40


class _SearchTooBroadError(Exception):
    """Internships ran to the end of what Workday will list for a word: read the board whole."""

_BOARD_TOKEN_RE = re.compile(
    r"^(?P<host>(?P<tenant>[^.]+)\.wd\d+\.myworkdayjobs\.com)/(?P<site>.+)$"
)


def parse_board_token(board_token: str) -> tuple[str, str, str]:
    m = _BOARD_TOKEN_RE.match(board_token)
    if not m:
        raise ValueError(f"invalid Workday board_token format: {board_token!r}")
    return m.group("host"), m.group("tenant"), m.group("site")


def _extract_job_id(external_path: str) -> str:
    parts = external_path.rstrip("/").split("/")
    return parts[-1] if parts else external_path


def build_public_url(host: str, site: str, external_path: str) -> str:
    """Build a Workday browser URL without losing the career-site segment."""
    path = external_path if external_path.startswith("/") else f"/{external_path}"
    if re.match(rf"^/[a-z]{{2}}(?:-[A-Z]{{2}})?/{re.escape(site)}/job/", path):
        return f"https://{host}{path}"
    if path.startswith(f"/{site}/job/"):
        return f"https://{host}{path}"
    locale_match = re.match(r"^(/[a-z]{2}(?:-[A-Z]{2})?)(/job/.*)$", path)
    if locale_match:
        return f"https://{host}{locale_match.group(1)}/{site}{locale_match.group(2)}"
    return f"https://{host}/{site}{path}"


def _extract_location(bullet_fields: list[str]) -> str:
    for field in bullet_fields:
        lower = field.lower().strip()
        if lower.startswith("posted"):
            continue
        skip_values = (
            "full time",
            "part time",
            "full-time",
            "part-time",
            "contract",
            "temporary",
            "regular",
        )
        if lower in skip_values:
            continue
        if field.strip():
            return field.strip()
    return ""


def _count_slack(expected: int) -> int:
    """How far a big board's own count may run ahead of what it lists.

    Jobs come and go while hundreds of rows are paged. A job missed this way is
    not closed: closing takes a second run without it.
    """
    return 0 if expected < 200 else max(2, expected // 200)


class WorkdayAdapter(SourceAdapter):
    # Locations resolved from detail pages on earlier runs, by job path. Set by the
    # caller; a job already resolved needs no detail request (Workday's 429s come
    # from detail requests). After fetch, ``resolved_locations`` holds the entries
    # for jobs still listed, so the cache never outgrows the board.
    known_locations: dict[str, Any] = {}  # read-only default; set per instance

    # Open jobs the feed has on this board, by source_job_id -> public URL. Set by the
    # caller; search mode looks up any of these no search found before they may close.
    known_open: dict[str, str] = {}  # read-only default; set per instance

    def __init__(self) -> None:
        self._unusable: set[str] = set()
        # How many jobs the board lists in all: the drop check compares this from run to run.
        self.listed_count: int | None = None

    async def fetch(
        self,
        client: RateLimitedClient,
        company: Company,
        source: SourceConfig,
    ) -> list[RawPosting]:
        host, tenant, site = parse_board_token(source.board_token)
        api_url = f"https://{host}/wday/cxs/{tenant}/{site}/jobs"
        self.potentially_truncated = False
        self.resolved_locations: dict[str, Any] = {}
        self._discovered: dict[str, RawPosting] = {}
        self._unusable = set()
        self.listed_count = None
        try:
            searched = None
            if os.environ.get(WORKDAY_FULL_ENV, "") in ("", "0"):
                searched = await self._search(client, company, host, tenant, site, api_url)
            rows = (
                searched
                if searched is not None
                else await self._fetch_partition(client, company, host, site, api_url, {})
            )
        except RateLimitedError:
            raise  # the whole board waits for the next run
        except (SourceFetchError, SourceParseError):
            if not self._discovered:
                raise
            self.potentially_truncated = True
            rows = list(self._discovered.values())
        # A few rows without a link are jobs nobody can open; many mean the
        # response changed and can't be trusted to be whole.
        if len(self._unusable) > max(WORKDAY_MAX_UNUSABLE, len(rows) // 100):
            self.potentially_truncated = True
        semaphore = asyncio.Semaphore(4)

        async def resolve(raw: RawPosting) -> None:
            if (
                not is_student_role(raw.title)
                or is_us_location(raw.location, raw.locations)
                or is_explicitly_non_us(raw.location, raw.locations)
            ):
                return
            path = raw.raw_data.get("externalPath", "")
            if not isinstance(path, str) or not path.startswith("/job/"):
                return
            cached = self.known_locations.get(path)
            if (
                isinstance(cached, dict)
                and isinstance(cached.get("locations"), list)
                and cached["locations"]
                and all(isinstance(x, str) for x in cached["locations"])
            ):
                raw.locations = list(cached["locations"])
                raw.location = raw.locations[0]
                raw.raw_data["resolved_country"] = str(cached.get("country") or "")
                self.resolved_locations[path] = cached
                return
            try:
                async with semaphore:
                    detail = await client.get_json(
                        f"https://{host}/wday/cxs/{tenant}/{site}{path}",
                        source="workday",
                        company_slug=company.slug,
                    )
                info = detail.get("jobPostingInfo", {})
                country = info.get("country", {})
                country_name = country.get("descriptor", "") if isinstance(country, dict) else ""
                primary = str(info.get("location") or "").strip()
                other = info.get("additionalLocations") or []
                if not isinstance(other, list):
                    raise SourceParseError("workday", company.slug, "invalid detail locations")
                locations = [primary] + [x for x in other if isinstance(x, str)]
                locations = [
                    x for x in locations if x and not re.fullmatch(r"\d+ Locations?", x, re.I)
                ]
                if country_name:
                    if not locations:
                        locations = [country_name]
                    elif not is_us_location(locations[0], [locations[0]]):
                        locations[0] = f"{locations[0]}, {country_name}"
                if not locations:
                    return
                raw.locations = normalize_locations(locations)
                raw.location = raw.locations[0]
                raw.raw_data["resolved_country"] = country_name
                # Workday names the country itself, so any country settles it.
                if (
                    country_name
                    or is_us_location(raw.location, raw.locations)
                    or is_explicitly_non_us(raw.location, raw.locations)
                ):
                    self.resolved_locations[path] = {
                        "locations": list(raw.locations),
                        "country": country_name,
                    }
            except (
                SourceFetchError,
                SourceParseError,
                ValueError,
                TypeError,
                AttributeError,
            ) as exc:
                # The job is listed, so the board is still complete; the merge
                # keeps the place it had (filter.keep_known_places).
                logger.info("[workday:%s] place unread: %s", company.slug, type(exc).__name__)

        await asyncio.gather(*(resolve(raw) for raw in rows))
        return rows

    async def _fetch_partition(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        site: str,
        api_url: str,
        facets: dict[str, list[str]],
        search_text: str = "",
    ) -> list[RawPosting]:

        all_postings: list[RawPosting] = []
        offset = 0
        guard = PaginationGuard("workday", company.slug, page_size=WORKDAY_PAGE_LIMIT)
        # Pages in a row without one internship title: search is ranked, so the rest has none.
        quiet = 0

        while True:
            body = {
                "appliedFacets": facets,
                "limit": WORKDAY_PAGE_LIMIT,
                "offset": offset,
                "searchText": search_text,
            }

            data = await client.post_json(
                api_url,
                json_body=body,
                source="workday",
                company_slug=company.slug,
            )

            if not isinstance(data, dict):
                raise SourceParseError(
                    "workday",
                    company.slug,
                    f"expected object, got {type(data).__name__}",
                )

            total = data.get("total")
            if offset == 0 and (isinstance(total, bool) or not isinstance(total, int) or total < 0):
                raise SourceParseError(
                    "workday", company.slug, "missing or invalid first-page total"
                )
            job_postings = data.get("jobPostings")

            if not isinstance(job_postings, list):
                raise SourceParseError(
                    "workday",
                    company.slug,
                    f"expected 'jobPostings' array, got {type(job_postings).__name__}",
                )

            capped = isinstance(total, int) and total >= WORKDAY_RESULT_CAP
            if offset == 0 and not search_text and capped:
                # Workday caps broad searches at 2,000 and may echo page one for
                # out-of-range offsets. Split the search instead of losing its tail.
                return await self._split_capped_search(
                    client,
                    company,
                    host,
                    site,
                    api_url,
                    facets,
                    data,
                )

            expected = max(guard.expected, total) if isinstance(total, int) else guard.expected
            slack = _count_slack(expected)
            if not job_postings and 0 < expected - len(guard.seen) <= slack:
                # Workday's own count runs a job or two ahead of its list.
                guard.expected, total = len(guard.seen), len(guard.seen)
            elif not job_postings and offset < expected:
                job_postings = await self._retry_throttled_page(
                    client,
                    api_url,
                    body,
                    company.slug,
                    expected,
                )

            page_ids: list[str] = []
            for job in job_postings:
                try:
                    raw = self._parse_job(job, company, host, site)
                    page_ids.append(raw.source_job_id)
                    all_postings.append(raw)
                    if hasattr(self, "_discovered"):
                        self._discovered[raw.source_job_id] = raw
                except (KeyError, TypeError, AttributeError, ValueError) as exc:
                    page_ids.append(self._note_unusable(job))
                    logger.warning(
                        "[workday:%s] skipping malformed job: %s",
                        company.slug,
                        exc,
                    )

            if search_text:
                found = any(is_student_role(str(job.get("title", ""))) for job in job_postings)
                quiet = 0 if found else quiet + 1
                if quiet >= WORKDAY_SEARCH_QUIET_PAGES:
                    break
                if offset + len(job_postings) >= WORKDAY_RESULT_CAP:
                    raise _SearchTooBroadError(search_text)
            if (
                page_ids
                and guard.seen.issuperset(page_ids)
                and guard.expected - len(guard.seen) <= _count_slack(guard.expected)
            ):
                break  # jobs moved up a page while we read: only repeats are left
            if guard.observe(page_ids, total, terminal=not job_postings):
                break
            offset += len(job_postings)

            await asyncio.sleep(
                WORKDAY_PAGE_DELAY_MIN + (WORKDAY_PAGE_DELAY_MAX - WORKDAY_PAGE_DELAY_MIN) * 0.5
            )

        logger.info(
            "[workday:%s] %d postings from %d total",
            company.slug,
            len(all_postings),
            guard.expected,
        )
        return list({posting.source_job_id: posting for posting in all_postings}.values())

    async def _search(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        tenant: str,
        site: str,
        api_url: str,
    ) -> list[RawPosting] | None:
        """The board's internships by search, or None when it should be read whole."""
        head = await client.post_json(
            api_url,
            json_body={"appliedFacets": {}, "limit": 1, "offset": 0, "searchText": ""},
            source="workday",
            company_slug=company.slug,
        )
        total = head.get("total") if isinstance(head, dict) else None
        if isinstance(total, bool) or not isinstance(total, int) or total < 0:
            raise SourceParseError("workday", company.slug, "missing or invalid board total")
        if total <= WORKDAY_SEARCH_MIN_TOTAL:
            return None
        # Known now, so a search a bot check cuts short still reports the board's size.
        self.listed_count = total
        found: dict[str, RawPosting] = {}
        try:
            for term in WORKDAY_SEARCH_TERMS:
                try:
                    rows = await self._fetch_partition(
                        client, company, host, site, api_url, {}, search_text=term
                    )
                except _SearchTooBroadError:
                    # More internships than Workday lists for one search: the feed is
                    # US-only, so ask again for the United States alone.
                    us = await self._us_facet(client, company, api_url, term)
                    if us is None:
                        raise
                    rows = await self._fetch_partition(
                        client, company, host, site, api_url, us, search_text=term
                    )
                for raw in rows:
                    found.setdefault(raw.source_job_id, raw)
                await asyncio.sleep(WORKDAY_PAGE_DELAY_MIN)
        except _SearchTooBroadError as broad:
            logger.info(
                "[workday:%s] %r matches too much; reading the board whole",
                company.slug,
                str(broad),
            )
            self._discovered = {}
            self.listed_count = None
            return None
        # Only this board's jobs: a company can have more than one Workday board.
        mine = re.compile(
            rf"^https://{re.escape(host)}/(?:[a-z]{{2}}(?:-[A-Z]{{2}})?/)?{re.escape(site)}/job/",
            re.I,
        )
        missing = {
            jid: url for jid, url in self.known_open.items() if jid not in found and mine.match(url)
        }
        if len(missing) > max(WORKDAY_MAX_LOOKUPS, len(self.known_open) // 5):
            logger.info(
                "[workday:%s] %d open jobs not found by search; reading the board whole",
                company.slug,
                len(missing),
            )
            self._discovered = {}
            self.listed_count = None
            return None
        for jid, url in sorted(missing.items()):
            still = await self._look_up(client, company, host, tenant, site, url)
            if still is not None:
                found[jid] = still
        logger.info(
            "[workday:%s] %d by search of %d listed, %d looked up",
            company.slug, len(found), total, len(missing),
        )
        return list(found.values())

    async def _us_facet(
        self, client: RateLimitedClient, company: Company, api_url: str, term: str
    ) -> dict[str, list[str]] | None:
        """The search's own country filter set to the United States, if the board has one."""
        data = await client.post_json(
            api_url,
            json_body={"appliedFacets": {}, "limit": 1, "offset": 0, "searchText": term},
            source="workday",
            company_slug=company.slug,
        )
        pending = list(data.get("facets") or []) if isinstance(data, dict) else []
        while pending:
            facet = pending.pop()
            if not isinstance(facet, dict):
                continue
            values = facet.get("values") or []
            if facet.get("facetParameter") == "locationCountry":
                for value in values:
                    name = str(value.get("descriptor", "")) if isinstance(value, dict) else ""
                    if isinstance(value, dict) and re.fullmatch(
                        r"united states(?: of america)?|usa|us", name.strip(), re.I
                    ) and isinstance(value.get("id"), str):
                        return {"locationCountry": [value["id"]]}
                return None
            pending.extend(v for v in values if isinstance(v, dict) and "facetParameter" in v)
        return None

    async def _look_up(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        tenant: str,
        site: str,
        url: str,
    ) -> RawPosting | None:
        """A job no search found: still posted (its row), gone (None), or unknown (no closing)."""
        match = re.search(r"(/job/.+)$", url)
        if not match:
            self.potentially_truncated = True
            return None
        path = match.group(1)
        try:
            detail = await client.get_json(
                f"https://{host}/wday/cxs/{tenant}/{site}{path}",
                source="workday",
                company_slug=company.slug,
            )
        except RateLimitedError:
            raise
        except HttpStatusError as exc:
            if exc.status in (404, 410):
                return None  # gone: the feed closes it as usual
            self.potentially_truncated = True
            return None
        except (SourceFetchError, SourceParseError):
            self.potentially_truncated = True
            return None
        info = detail.get("jobPostingInfo") if isinstance(detail, dict) else None
        if not isinstance(info, dict) or not isinstance(info.get("title"), str):
            self.potentially_truncated = True
            return None
        if info.get("posted") is False:
            return None
        job = {
            "title": info["title"],
            "externalPath": path,
            "locationsText": str(info.get("location") or ""),
            "postedOn": info.get("postedOn"),
            "bulletFields": [
                x for x in (info.get("jobReqId"), info.get("timeType")) if isinstance(x, str)
            ],
        }
        return self._parse_job(job, company, host, site)

    async def _split_capped_search(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        site: str,
        api_url: str,
        applied: dict[str, list[str]],
        data: dict[str, Any],
    ) -> list[RawPosting]:
        available = data.get("facets", [])
        if not isinstance(available, list):
            available = []
        preferred = [
            "jobFamilyGroup",
            "locationHierarchy1",
            "Location_Country",
            "Country",
            "locationMainGroup",
            "Location_Region_State_Province",
            "State_Region_Province",
            "jobFamily",
            "timeType",
            "workerSubType",
            "company",
            "Job_Profiles",
        ]
        parameters = preferred + sorted(
            {
                str(f.get("facetParameter"))
                for f in available
                if isinstance(f, dict)
                and f.get("facetParameter")
                and f.get("facetParameter") != "distance"
            }
            - set(preferred)
        )
        total = data["total"]
        first_page_ids: set[str] = set()
        unique: dict[str, RawPosting] = {}
        for job in data["jobPostings"]:
            try:
                raw = self._parse_job(job, company, host, site)
                first_page_ids.add(raw.source_job_id)
                unique[raw.source_job_id] = raw
            except (KeyError, TypeError, AttributeError, ValueError):
                self._note_unusable(job)
        if await self._serves_past_cap(
            client, company, host, site, api_url, applied, first_page_ids
        ):
            # This tenant keeps paging past the cap: one straight pass is cheaper
            # than splitting the search into groups.
            await self._page_through(
                client, company, host, site, api_url, applied, total, first_page_ids, unique
            )
            if len(unique) >= total:
                logger.info(
                    "[workday:%s] %d of %d postings paged past the cap",
                    company.slug,
                    len(unique),
                    total,
                )
                return list(unique.values())
        # Rank the facets: one whose every group fits under the cap needs no
        # further splitting, so it beats a complete facet with an oversized group
        # (Capital One: job family covers 2,076 of 2,078 jobs in groups of <300,
        # while full/part time leaves a 2,028-job group that cannot split again).
        # Jobs a facet leaves untagged are picked up by the page-through below.
        candidates: list[tuple[tuple[int, int, int, int], str, list[dict[str, Any]]]] = []
        for rank, parameter in enumerate(parameters):
            if parameter in applied:
                continue
            facet = next(
                (
                    f
                    for f in available
                    if isinstance(f, dict) and f.get("facetParameter") == parameter
                ),
                {},
            )
            values = facet.get("values", [])
            if not isinstance(values, list) or len(values) < 2:
                continue
            if not all(
                isinstance(v, dict)
                and isinstance(v.get("id"), str)
                and isinstance(v.get("count"), int)
                and v["count"] > 0
                for v in values
            ):
                continue
            covered = sum(v["count"] for v in values)
            if covered < total * WORKDAY_MIN_FACET_COVERAGE:
                continue
            fits = max(v["count"] for v in values) < WORKDAY_RESULT_CAP
            key = (0 if fits else 1, 0 if covered >= total else 1, -covered, rank)
            candidates.append((key, parameter, values))
        if not candidates:
            raise SourceParseError(
                "workday",
                company.slug,
                "search result cap reached without a usable facet partition",
            )
        _, parameter, values = min(candidates, key=lambda c: c[0])
        # Avoid exhausting the budget on a giant retail partition before
        # visiting explicitly advertised student opportunities.
        values = sorted(
            values,
            key=lambda v: (
                0 if is_student_role(str(v.get("descriptor", ""))) else 1,
                v["count"],
                v["id"],
            ),
        )
        logger.info(
            "[workday:%s] partitioning capped search by %s (%d groups)",
            company.slug,
            parameter,
            len(values),
        )
        for value in values:
            try:
                rows = await self._fetch_partition(
                    client,
                    company,
                    host,
                    site,
                    api_url,
                    {**applied, parameter: [value["id"]]},
                )
            except RateLimitedError:
                raise
            except (SourceFetchError, SourceParseError):
                self.potentially_truncated = True
                rows = list(getattr(self, "_discovered", {}).values())
            # A group can drift from its facet count while a big board is paged;
            # completeness is judged on the whole search's count below.
            unique.update((row.source_job_id, row) for row in rows)
        if len(unique) < total:
            await self._page_through(
                client, company, host, site, api_url, applied, total, first_page_ids, unique
            )
        if len(unique) + len(self._unusable) < total - _count_slack(total):
            self.potentially_truncated = True
        logger.info(
            "[workday:%s] %d of %d postings from the partitioned search",
            company.slug,
            len(unique),
            total,
        )
        return list(unique.values())

    def _note_unusable(self, job: Any) -> str:
        """Remember a row that is not an openable job, under an id of its own."""
        key = "unusable:" + json.dumps(job, sort_keys=True, default=str)
        self._unusable.add(key)
        return key

    async def _serves_past_cap(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        site: str,
        api_url: str,
        applied: dict[str, list[str]],
        first_page_ids: set[str],
    ) -> bool:
        try:
            data = await client.post_json(
                api_url,
                json_body={
                    "appliedFacets": applied,
                    "limit": WORKDAY_PAGE_LIMIT,
                    "offset": WORKDAY_RESULT_CAP,
                    "searchText": "",
                },
                source="workday",
                company_slug=company.slug,
            )
        except (SourceFetchError, SourceParseError):
            return False
        postings = data.get("jobPostings") if isinstance(data, dict) else None
        if not isinstance(postings, list) or not postings:
            return False
        ids = set()
        for job in postings:
            try:
                ids.add(self._parse_job(job, company, host, site).source_job_id)
            except (KeyError, TypeError, AttributeError, ValueError):
                return False
        return bool(ids) and not ids & first_page_ids

    async def _page_through(
        self,
        client: RateLimitedClient,
        company: Company,
        host: str,
        site: str,
        api_url: str,
        applied: dict[str, list[str]],
        total: int,
        first_page_ids: set[str],
        unique: dict[str, RawPosting],
    ) -> None:
        """Page the capped search itself to find jobs no facet group listed.

        Many tenants keep serving pages past the cap; others echo page one or
        go empty, which ends the pass. Completeness is still judged by count.
        """
        offset = WORKDAY_PAGE_LIMIT
        while offset < total and len(unique) < total:
            await asyncio.sleep(WORKDAY_PAGE_DELAY_MIN)
            try:
                data = await client.post_json(
                    api_url,
                    json_body={
                        "appliedFacets": applied,
                        "limit": WORKDAY_PAGE_LIMIT,
                        "offset": offset,
                        "searchText": "",
                    },
                    source="workday",
                    company_slug=company.slug,
                )
            except (SourceFetchError, SourceParseError):
                return
            postings = data.get("jobPostings") if isinstance(data, dict) else None
            if not isinstance(postings, list) or not postings:
                return
            ids: set[str] = set()
            for job in postings:
                try:
                    raw = self._parse_job(job, company, host, site)
                except (KeyError, TypeError, AttributeError, ValueError):
                    continue
                ids.add(raw.source_job_id)
                unique.setdefault(raw.source_job_id, raw)
            if ids and ids <= first_page_ids:
                return  # page one echoed back: the tenant ends results at the cap
            offset += len(postings)

    async def _retry_throttled_page(
        self,
        client: RateLimitedClient,
        api_url: str,
        body: dict[str, Any],
        company_slug: str,
        total: int,
    ) -> list[dict[str, Any]]:
        for retry in range(WORKDAY_THROTTLE_RETRIES):
            logger.warning(
                "[workday:%s] empty page at offset=%d but total=%d, retry %d/%d (likely throttle)",
                company_slug,
                body["offset"],
                total,
                retry + 1,
                WORKDAY_THROTTLE_RETRIES,
            )
            await asyncio.sleep(WORKDAY_THROTTLE_DELAY)

            data = await client.post_json(
                api_url,
                json_body=body,
                source="workday",
                company_slug=company_slug,
            )

            if not isinstance(data, dict) or not isinstance(data.get("jobPostings"), list):
                raise SourceParseError("workday", company_slug, "invalid retry page")
            job_postings = data["jobPostings"]
            if job_postings:
                return job_postings  # type: ignore[no-any-return]

        logger.error(
            "[workday:%s] exhausted throttle retries at offset=%d",
            company_slug,
            body["offset"],
        )
        raise SourceFetchError(
            "workday",
            company_slug,
            f"Workday returned empty page at offset={body['offset']} "
            f"despite total={total} after {WORKDAY_THROTTLE_RETRIES} retries",
        )

    def _parse_job(
        self,
        job: dict[str, Any],
        company: Company,
        host: str,
        site: str = "",
    ) -> RawPosting:
        external_path = job["externalPath"]
        bullet_fields = job.get("bulletFields", []) or []
        location = str(job.get("locationsText") or "").strip()
        if not location:
            location = _extract_location(bullet_fields)

        employment_type: str | None = None
        for field_val in bullet_fields:
            lower = str(field_val).lower().strip()
            if lower in (
                "full time",
                "full-time",
                "part time",
                "part-time",
                "contract",
                "temporary",
                "regular",
            ):
                employment_type = lower.replace("-", " ")
                break

        return RawPosting(
            source="workday",
            company_slug=company.slug,
            source_job_id=_extract_job_id(external_path),
            title=job["title"],
            location=location,
            locations=[location] if location else [],
            url=build_public_url(host, site, external_path)
            if site
            else f"https://{host}{external_path}",
            posted_at=None,
            description="",
            raw_data=job,
            employment_type=employment_type,
        )

    def normalize(
        self,
        raw: RawPosting,
        company: Company,
        now: str,
    ) -> Posting:
        posting_id = compute_posting_id(raw.source, raw.company_slug, raw.source_job_id)
        return Posting(
            id=posting_id,
            company=company.name,
            company_slug=company.slug,
            title=clean_title(raw.title),
            location=normalize_location(raw.location),
            locations=normalize_locations(raw.locations),
            url=raw.url,
            source="workday",
            source_job_id=raw.source_job_id,
            ats="workday",
            posted_at=raw.posted_at,
            first_seen_at=now,
            last_seen_at=now,
            description_text=raw.description,
            employment_type=raw.employment_type,
        )
