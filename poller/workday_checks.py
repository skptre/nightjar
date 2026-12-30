"""Checking open Workday jobs one at a time, for boards a run couldn't read whole.

Through the relay, Cloudflare answers only some of Workday's requests, so a big board
is rarely read from start to end, and a job only closes after a complete read. Instead
each run looks up some of those boards' open jobs on their own job page: one request
each, never repeated after a bot check. A job whose page says it is gone (a 404, or no
longer posted) goes on the collection's ``gone`` list; the merge then lets it go missing,
and it closes only when a later run finds it gone too (the usual two-run rule).
"""

from __future__ import annotations

import logging
import random
import re
import time
from typing import TYPE_CHECKING

from poller.exceptions import HttpStatusError, RateLimitedError, SourceFetchError

if TYPE_CHECKING:
    from poller.http import RateLimitedClient
    from poller.models import Posting

logger = logging.getLogger(__name__)

WORKDAY_CHECKS_PER_RUN = 200
WORKDAY_CHECKS_SECONDS = 4 * 60

_JOB_URL = re.compile(
    r"^https://(([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com)/(?:[a-z]{2}(?:-[A-Z]{2})?/)?([^/]+)(/job/.+)$",
    re.I,
)


def job_api_url(url: str) -> str | None:
    """Workday's job API address for a job's public address."""
    match = _JOB_URL.match(url)
    if not match:
        return None
    host, tenant, site, path = match.groups()
    return f"https://{host}/wday/cxs/{tenant}/{site}{path}"


def to_check(
    feed: dict[str, Posting],
    read_whole: set[str],
    absent: set[str],
    limit: int,
    rng: random.Random | None = None,
) -> list[Posting]:
    """Open Workday jobs on boards not read whole this run: those already missing once
    first (so their second run comes soon), then others at random."""
    open_jobs = [
        p
        for p in feed.values()
        if p.source == "workday"
        and p.closed_at is None
        and f"workday:{p.company_slug}" not in read_whole
        and job_api_url(p.url)
    ]
    first = sorted((p for p in open_jobs if p.id in absent), key=lambda p: p.id)
    rest = [p for p in open_jobs if p.id not in absent]
    (rng or random.Random()).shuffle(rest)
    return (first + rest)[:limit]


async def gone_jobs(
    client: RateLimitedClient,
    jobs: list[Posting],
    seconds: float = WORKDAY_CHECKS_SECONDS,
) -> list[str]:
    """The ids of the jobs whose own page says they are gone. A job that can't be
    checked (a bot check, an error) is simply not on the list."""
    deadline = time.monotonic() + seconds
    gone: list[str] = []
    checked = 0
    for posting in jobs:
        if time.monotonic() > deadline:
            break
        url = job_api_url(posting.url)
        if url is None:
            continue
        try:
            detail = await client.get_json(url, source="workday", company_slug=posting.company_slug)
        except HttpStatusError as exc:
            if exc.status in (404, 410):
                gone.append(posting.id)
            continue
        except (RateLimitedError, SourceFetchError, ValueError):
            continue  # left alone this run: a bot check, the board refusing, or an error
        checked += 1
        info = detail.get("jobPostingInfo") if isinstance(detail, dict) else None
        if isinstance(info, dict) and info.get("posted") is False:
            gone.append(posting.id)
    logger.info("[workday] checked %d open jobs on their own pages: %d gone", checked, len(gone))
    return gone
