"""Every board the poller watches: companies.yaml plus the boards discovery found.

companies.yaml is the hand-kept list (names, tags, priority, seasons) and always
wins. Discovery (poller/tools/discover.py) keeps a catalog of boards it found and
checked; every verified board on a cheap ATS (one request per poll) is added
here automatically, so coverage grows without anyone editing YAML.

Discovered boards are polled by how much they matter right now (see
``collection.select_tasks``) and retired here once the board itself is gone.
Retired boards stay in the catalog, and discovery re-checks them every week, so
a board that comes back is polled again on its own.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

from poller.discovery.catalog import (
    PROMOTABLE_ATS_TYPES,
    load_catalog,
    save_catalog,
)
from poller.discovery.common_crawl import format_utc
from poller.models import Company, SourceConfig
from poller.registry import load_registry

if TYPE_CHECKING:
    from poller.discovery.models import BoardCandidate
    from poller.models import SourceHealth

logger = logging.getLogger(__name__)

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
CATALOG_FILE = "discovered_boards.json"

# A discovered board is "active" while it has an internship open, or had one
# close within this window; active boards are polled every run.
ACTIVE_WINDOW = timedelta(days=30)
# Everyone else is checked about once a day. Under 24 hours, so a quiet board is
# never older than the health check's one-day freshness limit.
QUIET_INTERVAL = timedelta(hours=20)
# Quiet and never-polled discovered boards polled per collector per run, stalest
# first. Active ones are not counted. Keeps runs short while boards trickle in.
QUIET_PER_RUN = 150
# A board that answers "not found" this long is retired (marked dead).
RETIRE_AFTER = timedelta(days=14)

_GONE_RE = re.compile(r"\bHTTP (404|410)\b")
_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slugify(value: str) -> str:
    return _SLUG_RE.sub("-", value.casefold()).strip("-") or "board"


def _parse(timestamp: str | None) -> datetime | None:
    if not timestamp:
        return None
    try:
        parsed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def is_auto_added(candidate: BoardCandidate) -> bool:
    """Verified, on a cheap ATS, and named: a board with no company name yet
    waits for the next discovery run rather than showing up as its board code."""
    return (
        candidate.verification_status == "verified"
        and not candidate.review_required
        and candidate.ats_type in PROMOTABLE_ATS_TYPES
        and bool(candidate.company_name)
    )


def discovered_companies(
    catalog: list[BoardCandidate], registry: list[Company]
) -> list[Company]:
    """One company per verified catalog board that companies.yaml doesn't cover.

    The slug comes from the board token, never the display name, so it stays the
    same between runs even when the name discovery reports changes.
    """
    known = {
        (source.type, source.board_token.casefold())
        for company in registry
        for source in company.sources
    }
    slugs = {company.slug for company in registry}
    companies: list[Company] = []
    for candidate in sorted(catalog, key=lambda item: item.key):
        board = (candidate.ats_type, candidate.board_token.casefold())
        if not is_auto_added(candidate) or board in known:
            continue
        slug = _slugify(candidate.board_token.rsplit("/", 1)[-1])
        if slug in slugs:
            slug = f"{slug}-{candidate.ats_type}"
        if slug in slugs:
            continue  # the same board listed twice under two spellings
        companies.append(
            Company(
                slug=slug,
                name=candidate.company_name or candidate.board_token,  # named: see is_auto_added
                tags=[],
                sources=[
                    SourceConfig(
                        type=candidate.ats_type,
                        board_token=candidate.board_token,
                        eu=candidate.eu,
                    )
                ],
                discovered=True,
            )
        )
        known.add(board)
        slugs.add(slug)
    return companies


def load_boards(
    registry_path: Path | None = None, data_dir: Path | None = None
) -> list[Company]:
    """companies.yaml first, then every auto-added board from the catalog."""
    registry = load_registry(registry_path)
    catalog_path = (data_dir or DATA_DIR) / CATALOG_FILE
    try:
        catalog = load_catalog(catalog_path)
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        # A bad catalog must never stop polling the hand-kept boards.
        logger.warning("discovered boards skipped: %s", exc)
        return registry
    return registry + discovered_companies(catalog, registry)


def active_board_keys(feed_path: Path, now: datetime) -> set[str]:
    """Sources with an internship open now or closed within ACTIVE_WINDOW."""
    if not feed_path.exists():
        return set()
    feed = json.loads(feed_path.read_text(encoding="utf-8"))
    cutoff = now - ACTIVE_WINDOW
    keys: set[str] = set()
    for posting in (feed.get("postings") or {}).values():
        closed = _parse(posting.get("closed_at"))
        if closed is None or closed >= cutoff:
            keys.add(f"{posting.get('source')}:{posting.get('company_slug')}")
    return keys


def discovered_board_is_due(
    key: str,
    health: SourceHealth | None,
    now: datetime,
    active_keys: set[str],
) -> bool:
    """Active boards every run; quiet ones about once a day; new ones right away."""
    if key in active_keys:
        return True
    last = _parse(health.last_polled_at if health else None)
    return last is None or now - last >= QUIET_INTERVAL


def quiet_board_order(health: SourceHealth | None) -> str:
    """Sort key: never polled first, then the longest since a good poll."""
    return (health.last_polled_at or "") if health else ""


def retire_gone_boards(
    data_dir: Path,
    companies: list[Company],
    sources: dict[str, SourceHealth],
    now: datetime,
) -> list[str]:
    """Mark discovered boards dead once they have answered "not found" for RETIRE_AFTER."""
    catalog_path = data_dir / CATALOG_FILE
    if not catalog_path.exists():
        return []
    catalog = load_catalog(catalog_path)
    by_board = {(c.ats_type, c.board_token.casefold()): c for c in catalog}
    retired: dict[tuple[str, str], BoardCandidate] = {}
    for company in companies:
        if not company.discovered:
            continue
        for source in company.sources:
            health = sources.get(f"{source.type}:{company.slug}")
            gone = _GONE_RE.search(health.error) if health and health.error else None
            if health is None or gone is None:
                continue
            board = (source.type, source.board_token.casefold())
            candidate = by_board.get(board)
            if candidate is None:
                continue
            # Gone since its last good poll, or since it was found if it never had one.
            since = _parse(health.last_polled_at) or _parse(candidate.first_seen)
            if since is None or now - since < RETIRE_AFTER:
                continue
            retired[board] = replace(
                candidate,
                verification_status="dead",
                response_status=int(gone.group(1)),
                last_verified=format_utc(now),
                job_count_at_verification=None,
            )
    if not retired:
        return []
    updated = [retired.get((c.ats_type, c.board_token.casefold()), c) for c in catalog]
    raw = json.loads(catalog_path.read_text(encoding="utf-8"))
    save_catalog(
        catalog_path,
        updated,
        generated_at=raw.get("generated_at"),
        metrics=raw.get("metrics"),
    )
    names = sorted(f"{ats}:{token}" for ats, token in retired)
    logger.info(
        "retired %d discovered boards (gone %d+ days): %s",
        len(names),
        RETIRE_AFTER.days,
        ", ".join(names[:10]),
    )
    return names
