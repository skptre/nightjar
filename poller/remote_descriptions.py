"""Workday descriptions, fetched where the listings are.

Workday shows GitHub's addresses a bot check on most boards, so the merge step can
rarely read a Workday job's description. The collector that can reach Workday (the
one on a home connection) fetches them too and hands them over with its listings.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from poller.description_enrich import detect_ats_from_url
from poller.description_pipeline import collect_descriptions
from poller.filter import filter_student_roles, filter_us_locations

if TYPE_CHECKING:
    from poller.collection import Collection
    from poller.description_enrich import JsonClient
    from poller.models import Posting

logger = logging.getLogger(__name__)

DESCRIPTION_LIMIT = 600
TIME_BUDGET_SECONDS = 12 * 60
_FIELDS = (
    "description_text",
    "description_status",
    "description_version",
    "source_metadata",
    "compensation",
)


async def describe_workday(
    collection: Collection,
    feed: dict[str, Posting],
    attempts: dict[str, dict[str, Any]],
    client: JsonClient,
    now: str,
    *,
    limit: int = DESCRIPTION_LIMIT,
    time_budget: float = TIME_BUDGET_SECONDS,
) -> int:
    """Fetch due descriptions for open Workday jobs into the collection."""
    collected = filter_us_locations(
        filter_student_roles([p for r in collection.results for p in r.postings])
    )
    complete = {r.key for r in collection.results if r.health and r.health.healthy}
    jobs = {p.id: p for p in collected}
    for posting in feed.values():
        # A job its own complete board no longer lists is about to close.
        gone = f"{posting.source}:{posting.company_slug}" in complete
        if posting.closed_at is None and not gone:
            jobs.setdefault(posting.id, posting)
    jobs = {i: p for i, p in jobs.items() if detect_ats_from_url(p.url) == "workday"}

    state: dict[str, dict[str, Any]] = {}
    for posting_id in jobs:
        attempt = dict(attempts.get(posting_id, {}))
        if attempt.get("error") == "BotCheckError":
            # Refused at another address: that says nothing about this one.
            attempt.pop("next_attempt_at", None)
        old = feed.get(posting_id)
        if attempt and not (old and old.description_text):
            attempt.pop("last_attempt_at", None)  # jobs with nothing to show go first
        state[posting_id] = attempt

    described, fetched = await collect_descriptions(
        list(jobs.values()), feed, client, state=state, now=now, limit=limit,
        time_budget=time_budget,
    )
    for posting in described:
        attempt = state.get(posting.id, {})
        if attempt.get("last_attempt_at") != now:
            continue
        collection.description_attempts[posting.id] = attempt
        if attempt.get("last_success_at") == now:
            collection.descriptions[posting.id] = {f: getattr(posting, f) for f in _FIELDS}
    logger.info("descriptions: %d of %d open Workday jobs fetched", fetched, len(jobs))
    return fetched


def apply_descriptions(
    postings: list[Posting], collection: Collection, attempts: dict[str, dict[str, Any]]
) -> tuple[list[Posting], set[str]]:
    """Put handed-over descriptions on their jobs, unless a newer try exists."""
    current = {
        posting_id: attempt
        for posting_id, attempt in collection.description_attempts.items()
        if str(attempt.get("last_attempt_at", ""))
        >= str(attempts.get(posting_id, {}).get("last_attempt_at", ""))
        or (
            posting_id in collection.descriptions
            and attempts[posting_id].get("status") != "available"
        )
    }
    attempts.update(current)
    applied: set[str] = set()
    result: list[Posting] = []
    for posting in postings:
        fields = collection.descriptions.get(posting.id) if posting.id in current else None
        if fields:
            applied.add(posting.id)
            posting = replace(
                posting,
                description_text=fields["description_text"],
                description_status=fields["description_status"],
                description_version=fields["description_version"],
                source_metadata={
                    **(posting.source_metadata or {}),
                    **(fields.get("source_metadata") or {}),
                }
                or None,
                compensation=fields.get("compensation") or posting.compensation,
            )
        result.append(posting)
    return result, applied
