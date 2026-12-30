from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import os
import sys
import time
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from poller.boards import active_board_keys, load_boards, retire_gone_boards
from poller.collection import (
    FAMILIES,
    SIMPLIFY_KEY,
    Collection,
    SourceResult,
    family_of,
    paused_families,
    select_tasks,
)
from poller.dedupe import dedupe_postings
from poller.description_pipeline import (
    attach_source_context,
    collect_descriptions,
    greenhouse_board_map,
)
from poller.description_tidy import tidy_description
from poller.diff import compute_diff
from poller.exceptions import RateLimitedError, SourceFetchError, SourceParseError
from poller.filter import (
    filter_feed_mapping,
    filter_student_roles,
    filter_us_locations,
    keep_known_places,
)
from poller.highlights import attach_highlights
from poller.http import WORKDAY_LIMIT_GROUP, RateLimitedClient
from poller.models import Posting, SourceHealth
from poller.redaction import safe_error
from poller.registry import (
    classify_tier_distribution,
    update_source_activity,
)
from poller.remote_descriptions import apply_descriptions, describe_workday
from poller.sources import get_adapter
from poller.sources.workday import WorkdayAdapter, build_public_url, parse_board_token
from poller.store import (
    SHARDING_THRESHOLD,
    load_feed,
    load_state,
    save_feed,
    save_feed_sharded,
    save_meta,
    save_state,
)
from poller.workday_checks import WORKDAY_CHECKS_PER_RUN, gone_jobs, to_check

logger = logging.getLogger(__name__)


# A source that loses half its jobs at once is held back from closing them. If the
# lower count then holds steady for a few runs it is real (a season ending, a
# board pruned) and is accepted. A fall to almost nothing looks like a broken
# source instead, so that one waits for someone to approve it, unless the board
# itself loaded in full and simply no longer lists those jobs.
DROP_CONFIRM_RUNS = 3
DROP_AUTO_ACCEPT_SHARE = 0.2
DROP_STEADY_TOLERANCE = 0.1
# Workday boards polled at once; Workday 429s a runner that opens them all together.
WORKDAY_MAX_CONCURRENT_BOARDS = 6
# Stop starting Workday boards after this long so the job ends inside its timeout.
WORKDAY_START_BUDGET_SECONDS = 10 * 60
# At home nothing waits for the result, so every board gets its turn.
WORKDAY_HOME_BUDGET_SECONDS = 60 * 60


def _drop_warning(
    previous_count: int | None, current_count: int, delisted: bool = False
) -> str | None:
    if previous_count is not None and previous_count >= 20 and current_count <= previous_count / 2:
        if current_count < previous_count * DROP_AUTO_ACCEPT_SHARE and not delisted:
            return (
                f"Suspicious result drop: {previous_count} -> {current_count}; "
                "closures blocked until approved"
            )
        return (
            f"Suspicious result drop: {previous_count} -> {current_count}; "
            f"closures blocked until it holds for {DROP_CONFIRM_RUNS} runs"
        )
    return None


def _review_drop(
    health: SourceHealth,
    previous_count: int | None,
    current_count: int,
    run_id: str,
    delisted: bool = False,
) -> tuple[str | None, SourceHealth]:
    """Return the drop warning still in force, and health updated with the confirmation count."""
    warning = _drop_warning(previous_count, current_count, delisted)
    if warning is None or warning.endswith("until approved"):
        return warning, health
    if health.pending_drop_run != run_id:
        pending = health.pending_drop_count
        steady = pending is not None and abs(current_count - pending) <= max(
            2, pending * DROP_STEADY_TOLERANCE
        )
        health = replace(
            health,
            pending_drop_count=current_count,
            pending_drop_runs=health.pending_drop_runs + 1 if steady else 1,
            pending_drop_run=run_id,
        )
    if health.pending_drop_runs >= DROP_CONFIRM_RUNS:
        logger.warning(
            "accepting result drop %s -> %d after %d steady runs",
            previous_count,
            current_count,
            health.pending_drop_runs,
        )
        return None, health
    return warning, health


ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
FEED_PATH = DATA_DIR / "feed.json"
STATE_PATH = DATA_DIR / "state.json"
META_PATH = DATA_DIR / "meta.json"


def _repair_legacy_workday_urls(
    postings: dict[str, Posting],
    companies: list[Any],
) -> tuple[dict[str, Posting], int]:
    sites: dict[str, tuple[str, str]] = {}
    for company in companies:
        for source in company.sources:
            if source.type != "workday":
                continue
            host, _tenant, site = parse_board_token(source.board_token)
            sites[company.slug] = (host, site)

    repaired = dict(postings)
    changed = 0
    for posting_id, posting in postings.items():
        target = sites.get(posting.company_slug)
        if posting.source != "workday" or target is None:
            continue
        host, site = target
        marker = f"/{site}/"
        if marker in posting.url:
            continue
        path_start = posting.url.find("/job/")
        if path_start < 0:
            continue
        new_url = build_public_url(host, site, posting.url[path_start:])
        repaired[posting_id] = replace(posting, url=new_url)
        changed += 1
    return repaired, changed


def _has_material_feed_updates(
    previous: dict[str, Posting],
    current: dict[str, Posting],
) -> bool:
    for posting_id in set(previous) & set(current):
        before = previous[posting_id].to_dict()
        after = current[posting_id].to_dict()
        before.pop("last_seen_at", None)
        after.pop("last_seen_at", None)
        if before != after:
            return True
    return False


def _meta_uses_shards(path: Path) -> bool:
    try:
        return bool(json.loads(path.read_text(encoding="utf-8")).get("sharded"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return False


@dataclass(frozen=True)
class PipelineRunResult:
    attempted_keys: frozenset[str] = field(default_factory=frozenset)
    successful_keys: frozenset[str] = field(default_factory=frozenset)
    failed_keys: frozenset[str] = field(default_factory=frozenset)
    new_ids: frozenset[str] = field(default_factory=frozenset)
    closed_ids: frozenset[str] = field(default_factory=frozenset)
    request_counts: dict[str, int] = field(default_factory=dict)


async def _fetch_simplify(
    companies: list[Any],
    state: Any,
    now_str: str,
    skip_registry_candidates: bool,
    data_dir: Path,
    approve_drop: bool = False,
) -> list[Posting]:
    from poller.sources.simplify import SimplifyAdapter, generate_registry_candidates

    adapter = SimplifyAdapter()
    key = "simplify:__meta__"
    prev_health = state.sources.get(key, SourceHealth())

    try:
        async with RateLimitedClient() as client:
            dummy_company = type(
                "Company",
                (),
                {
                    "slug": "__simplify__",
                    "name": "Simplify",
                    "tags": [],
                    "sources": [],
                },
            )()
            dummy_source = type(
                "SourceConfig",
                (),
                {
                    "type": "simplify",
                    "board_token": "",
                },
            )()
            raw_postings = await adapter.fetch(client, dummy_company, dummy_source)

        postings = [adapter.normalize(raw, dummy_company, now_str) for raw in raw_postings]

        truncated = getattr(adapter, "potentially_truncated", False)
        warning = None
        if not approve_drop:
            warning, prev_health = _review_drop(
                prev_health, prev_health.last_complete_count, len(postings), now_str
            )
        state.sources[key] = replace(
            prev_health,
            last_polled_at=now_str,
            healthy=not (truncated or warning),
            potentially_truncated=truncated or warning is not None,
            error=warning
            or ("Incomplete listing response; closures blocked" if truncated else None),
            last_complete_count=(
                prev_health.last_complete_count if truncated or warning else len(postings)
            ),
        )
        logger.info("[simplify] %d postings fetched", len(postings))

        if not skip_registry_candidates:
            known_slugs = {c.slug for c in companies}
            generate_registry_candidates(
                postings,
                known_slugs,
                data_dir / "registry_candidates.json",
                known_source_keys={(s.type, s.board_token) for c in companies for s in c.sources},
            )

        return postings

    except Exception as exc:
        logger.error("[simplify] %s", safe_error(exc))
        state.sources[key] = replace(
            prev_health,
            last_polled_at=prev_health.last_polled_at,
            healthy=False,
            error=safe_error(exc),
            potentially_truncated=(
                not isinstance(exc, SourceFetchError) or prev_health.potentially_truncated
            ),
        )
        return []


async def _poll_source(
    client: RateLimitedClient,
    company: Any,
    source: Any,
    now_str: str,
    prev_health: SourceHealth,
    approve_drop: bool = False,
    location_cache: dict[str, dict[str, Any]] | None = None,
    known_open: dict[str, dict[str, str]] | None = None,
) -> tuple[str, list[Posting], SourceHealth, float]:
    key = f"{source.type}:{company.slug}"
    adapter = get_adapter(source.type)
    if location_cache is not None and isinstance(adapter, WorkdayAdapter):
        adapter.known_locations = location_cache.get(key, {})
    if known_open is not None and isinstance(adapter, WorkdayAdapter):
        adapter.known_open = known_open.get(key, {})
    started = time.monotonic()

    try:
        raw_postings = await adapter.fetch(client, company, source)
        if location_cache is not None and isinstance(adapter, WorkdayAdapter):
            location_cache[key] = adapter.resolved_locations
        postings = [
            attach_source_context(adapter.normalize(raw, company, now_str), raw, source)
            for raw in raw_postings
        ]
        if any(
            not p.id or not p.source_job_id or not p.title.strip() or not p.url for p in postings
        ) or len({p.id for p in postings}) != len(postings):
            raise SourceParseError(
                source.type,
                company.slug,
                "invalid or duplicate posting identity",
            )

        truncated = getattr(adapter, "potentially_truncated", False)
        # A board read by search reports how many jobs it lists in all, so the drop
        # check keeps comparing like with like.
        listed = getattr(adapter, "listed_count", None)
        count = listed if isinstance(listed, int) else len(raw_postings)
        warning = None
        if not approve_drop:
            warning, prev_health = _review_drop(
                prev_health, prev_health.last_complete_count, count, now_str
            )

        health = replace(
            prev_health,
            last_polled_at=now_str,
            healthy=not (truncated or warning),
            bootstrapped=prev_health.bootstrapped,
            potentially_truncated=truncated or warning is not None,
            error=warning
            or ("Incomplete listing response; closures blocked" if truncated else None),
            last_complete_count=(
                prev_health.last_complete_count if truncated or warning else count
            ),
            last_change_at=prev_health.last_change_at,
            change_frequency=prev_health.change_frequency,
            consecutive_unchanged=prev_health.consecutive_unchanged,
            estimated_poll_cost=prev_health.estimated_poll_cost,
            activity_poll_count=prev_health.activity_poll_count,
        )

        duration = time.monotonic() - started
        logger.info("[%s] %d postings fetched (%.1fs)", key, len(postings), duration)
        return key, postings, health, duration

    except RateLimitedError:
        raise  # not a failure of this source: the collector defers it
    except Exception as exc:
        logger.error("[%s] %s", key, safe_error(exc))
        duration = time.monotonic() - started
        health = replace(
            prev_health,
            last_polled_at=prev_health.last_polled_at,
            healthy=False,
            error=safe_error(exc),
            bootstrapped=prev_health.bootstrapped,
            potentially_truncated=(
                not isinstance(exc, SourceFetchError) or prev_health.potentially_truncated
            ),
            last_change_at=prev_health.last_change_at,
            change_frequency=prev_health.change_frequency,
            consecutive_unchanged=prev_health.consecutive_unchanged,
            estimated_poll_cost=prev_health.estimated_poll_cost,
            activity_poll_count=prev_health.activity_poll_count,
        )
        return key, [], health, duration


def _open_workday_jobs(data_dir: Path) -> dict[str, dict[str, str]]:
    """The feed's open Workday jobs by board key, source_job_id -> URL, for search mode."""
    out: dict[str, dict[str, str]] = {}
    for posting in load_feed(data_dir / "feed.json").values():
        if posting.source == "workday" and posting.closed_at is None and posting.url:
            board = out.setdefault(f"workday:{posting.company_slug}", {})
            board[posting.source_job_id] = posting.url
    return out


async def collect(
    companies: list[Any],
    state: Any,
    tasks: list[tuple[Any, Any]],
    now_str: str,
    *,
    approved: set[str],
    include_simplify: bool,
    skip_registry_candidates: bool,
    data_dir: Path,
    families: set[str] | None = None,
    workday_budget: float | None = None,
) -> Collection:
    """Fetch the given boards (and Simplify) without changing the feed or state."""
    collection = Collection(families=sorted(families) if families else [])
    collection.attempted = [f"{source.type}:{company.slug}" for company, source in tasks]
    location_cache = dict(state.workday_locations)
    known_open = _open_workday_jobs(data_dir) if any(s.type == "workday" for _, s in tasks) else {}
    # Stalest first: if time runs out, it is never the same boards that miss out.
    tasks = sorted(
        tasks,
        key=lambda task: (
            state.sources.get(f"{task[1].type}:{task[0].slug}", SourceHealth()).last_polled_at
            or ""
        ),
    )
    if tasks:
        loaded = dict(state.http_cache)
        async with RateLimitedClient() as client:
            client.load_cache(loaded)
            # Slow mode queues every Workday request anyway: one board at a time.
            workday_gate = asyncio.Semaphore(
                1 if client.slow_workday else WORKDAY_MAX_CONCURRENT_BOARDS
            )

            workday_deadline = time.monotonic() + (
                WORKDAY_START_BUDGET_SECONDS if workday_budget is None else workday_budget
            )

            async def poll(
                company: Any, source: Any
            ) -> tuple[str, list[Posting], SourceHealth, float] | None:
                key = f"{source.type}:{company.slug}"

                def call() -> Any:
                    return _poll_source(
                        client,
                        company,
                        source,
                        now_str,
                        state.sources.get(key, SourceHealth()),
                        **({"approve_drop": True} if key in approved else {}),
                        location_cache=location_cache,
                        known_open=known_open,
                    )

                try:
                    if source.type != "workday":
                        return await call()  # type: ignore[no-any-return]
                    # Workday rate-limits one IP across all its tenants: a run that
                    # opens every board at once gets most of them refused with 429s.
                    async with workday_gate:
                        # A board not started in time, or after Workday began
                        # refusing this run, waits for the next run.
                        if time.monotonic() > workday_deadline or client.is_rate_limited(
                            WORKDAY_LIMIT_GROUP
                        ):
                            return None
                        return await call()  # type: ignore[no-any-return]
                except RateLimitedError:
                    return None

            polled = await asyncio.gather(*(poll(company, source) for company, source in tasks))
            results = [result for result in polled if result is not None]
            if len(results) < len(polled):
                limited = client.rate_limited_groups()
                logger.warning(
                    "%d sources left for the next run (%s)",
                    len(polled) - len(results),
                    f"rate-limited: {', '.join(limited)}" if limited else "time budget reached",
                )
                done = {result[0] for result in results}
                collection.attempted = [key for key in collection.attempted if key in done]
                collection.deferred = sorted(
                    f"{source.type}:{company.slug}"
                    for company, source in tasks
                    if f"{source.type}:{company.slug}" not in done
                )
        # Parallel collectors all start from the same cache: hand back only what
        # this one changed, so merging never overwrites newer entries.
        collection.http_cache = {
            url: entry for url, entry in client.dump_cache().items() if loaded.get(url) != entry
        }
        collection.request_counts = client.source_request_counts()
        collection.results = [SourceResult(*result) for result in results]
    # Boards left for the next run keep their cached locations too.
    task_keys = {f"{source.type}:{company.slug}" for company, source in tasks}
    collection.workday_locations = {k: v for k, v in location_cache.items() if k in task_keys}

    if include_simplify:
        postings = await _fetch_simplify(
            companies,
            state,
            now_str,
            skip_registry_candidates,
            data_dir,
            **({"approve_drop": True} if SIMPLIFY_KEY in approved else {}),
        )
        health = state.sources.get(SIMPLIFY_KEY)
        collection.simplify = SourceResult(SIMPLIFY_KEY, postings, health, 0.0)
        collection.attempted.append(SIMPLIFY_KEY)
    return collection


async def run_pipeline(
    dry_run: bool = False,
    *,
    registry_path: Path | None = None,
    data_dir: Path | None = None,
    skip_simplify: bool = False,
    skip_registry_candidates: bool = False,
    only_source_keys: set[str] | None = None,
    force_poll: bool = False,
    description_enrichment: bool | None = None,
    now: datetime | None = None,
    approved_drop_keys: set[str] | None = None,
    collections: list[Collection] | None = None,
) -> PipelineRunResult:
    """Collect (or take collections from parallel collectors) and merge them."""
    resolved_data = data_dir or DATA_DIR
    feed_path = resolved_data / "feed.json"
    state_path = resolved_data / "state.json"
    meta_path = resolved_data / "meta.json"

    started_monotonic = time.monotonic()
    run_now = (now or datetime.now(UTC)).astimezone(UTC)
    now_str = run_now.strftime("%Y-%m-%dT%H:%M:%SZ")

    logger.info("loading registry")
    companies = load_boards(registry_path, resolved_data)
    logger.info(
        "loaded %d companies (%d found by discovery)",
        len(companies),
        sum(company.discovered for company in companies),
    )

    state = load_state(state_path)

    valid_source_keys = {
        f"{source.type}:{company.slug}" for company in companies for source in company.sources
    }
    valid_source_keys.add("simplify:__meta__")
    approved = approved_drop_keys or set()
    if approved - valid_source_keys:
        raise ValueError("Drop approval names an unknown source")
    stale_keys = [k for k in state.sources if k not in valid_source_keys]
    if stale_keys:
        for k in stale_keys:
            del state.sources[k]
        logger.info(
            "pruned %d stale source(s) from state: %s",
            len(stale_keys),
            ", ".join(sorted(stale_keys)[:10]),
        )

    previous_feed = load_feed(feed_path)
    previous_feed, repaired_url_count = _repair_legacy_workday_urls(previous_feed, companies)
    previous_count = len(previous_feed)
    previous_feed = filter_feed_mapping(previous_feed)
    scope_pruned_count = previous_count - len(previous_feed)
    if scope_pruned_count:
        scoped_ids = set(previous_feed)
        state.active_ids.intersection_update(scoped_ids)
        state.absent_ids = {
            posting_id: absent_at
            for posting_id, absent_at in state.absent_ids.items()
            if posting_id in scoped_ids
        }
    logger.info(
        "loaded state (run %d) and feed (%d postings)",
        state.run_count,
        len(previous_feed),
    )

    if collections is None:
        tier_dist = classify_tier_distribution(state.sources)
        logger.info(
            "adaptive tiers: %d hot, %d active, %d quiet, %d unknown",
            tier_dist["hot"],
            tier_dist["active"],
            tier_dist["quiet"],
            tier_dist["unknown"],
        )
        selection = select_tasks(
            companies,
            state.sources,
            run_now,
            force_poll=force_poll,
            only_source_keys=only_source_keys,
            active_keys=active_board_keys(feed_path, run_now),
        )
        if selection.deferred:
            logger.info(
                "cost-aware scheduling deferred %d quiet sources: %s",
                len(selection.deferred),
                ", ".join(t[0].slug for t in selection.deferred[:10]),
            )
        logger.info("%d sources due for polling", len(selection.due))
        logger.info(
            "seasonal scheduling skipped %d off-season companies this cycle",
            len(selection.off_season_skipped),
        )
        collection = await collect(
            companies,
            state,
            selection.due,
            now_str,
            approved=approved,
            include_simplify=not skip_simplify,
            skip_registry_candidates=skip_registry_candidates,
            data_dir=resolved_data,
        )
    else:
        collection = Collection.combine(collections)
        missing = set(FAMILIES) - set(collection.families) - paused_families()
        if missing:
            logger.warning("no results from collectors: %s", ", ".join(sorted(missing)))
        # A missing Simplify collector is treated like a skipped one: its jobs are
        # carried forward and nothing of it is closed.
        skip_simplify = collection.simplify is None

    state.http_cache.update(collection.http_cache)
    state.workday_locations.update(collection.workday_locations)
    request_counts = collection.request_counts

    fetch_results: dict[str, list[Posting]] = {}
    updated_sources: dict[str, SourceHealth] = {}

    for result in collection.results:
        key, postings, duration = result.key, result.postings, result.duration
        # Every board result carries health; a missing one is treated as incomplete.
        health = result.health or SourceHealth(
            healthy=False, potentially_truncated=True, error="Collector reported no health"
        )
        if health.healthy:
            content_parts = sorted(f"{p.id}|{p.title}|{p.url}|{p.location}" for p in postings)
            content_hash = hashlib.sha256("\n".join(content_parts).encode()).hexdigest()[:16]
            changed = content_hash != health.last_content_hash
            health = update_source_activity(
                health,
                changed=changed,
                poll_duration=duration,
                now=run_now,
                content_hash=content_hash,
            )
            fetch_results[key] = postings
        elif health.potentially_truncated and postings:
            # Valid additions from a partial response are still useful;
            # missing jobs remain protected by the separate closure gate.
            fetch_results[key] = postings
        updated_sources[key] = health

    complete_keys = {
        key
        for key, health in updated_sources.items()
        if health.healthy and not health.potentially_truncated
    }
    current_postings: list[Posting] = []

    for postings in fetch_results.values():
        current_postings.extend(keep_known_places(postings, previous_feed))

    if collection.simplify is not None:
        current_postings.extend(collection.simplify.postings)
        simplify_health = collection.simplify.health
        if simplify_health is not None:
            state.sources[SIMPLIFY_KEY] = simplify_health
            if simplify_health.healthy and not simplify_health.potentially_truncated:
                complete_keys.add(SIMPLIFY_KEY)

    # Also protect legacy state (which has no raw-count baseline) and detect
    # filtering/schema regressions that leave raw counts apparently unchanged.
    previous_counts: dict[str, int] = {}
    current_counts: dict[str, int] = {}
    for posting in previous_feed.values():
        if posting.closed_at is None:
            key = (
                "simplify:__meta__"
                if posting.source == "simplify"
                else f"{posting.source}:{posting.company_slug}"
            )
            previous_counts[key] = previous_counts.get(key, 0) + 1
    scoped_current = filter_us_locations(filter_student_roles(current_postings))
    for posting in scoped_current:
        key = (
            "simplify:__meta__"
            if posting.source == "simplify"
            else f"{posting.source}:{posting.company_slug}"
        )
        current_counts[key] = current_counts.get(key, 0) + 1
    listed_ids = {posting.id for posting in current_postings}
    listed_counts: dict[str, int] = {}
    still_listed: dict[str, int] = {}
    for posting in current_postings:
        key = f"{posting.source}:{posting.company_slug}"
        listed_counts[key] = listed_counts.get(key, 0) + 1
    for posting in previous_feed.values():
        if posting.closed_at is None and posting.id in listed_ids:
            key = f"{posting.source}:{posting.company_slug}"
            still_listed[key] = still_listed.get(key, 0) + 1
    for key in list(complete_keys):
        if key in approved:
            continue
        before = previous_counts.get(key, 0)
        # The rest of the board is there and these jobs are not on it: the season
        # closed. Jobs still listed but no longer kept would be our own filter failing.
        delisted = (
            listed_counts.get(key, 0) >= before
            and still_listed.get(key, 0) < before * DROP_AUTO_ACCEPT_SHARE
        )
        holder = state.sources if key == "simplify:__meta__" else updated_sources
        # The board's own poll time names the run: a parallel collector starts
        # before the merge does, and both must count as one confirmation.
        warning, holder[key] = _review_drop(
            holder[key],
            previous_counts.get(key),
            current_counts.get(key, 0),
            holder[key].last_polled_at or now_str,
            delisted,
        )
        if warning:
            health = holder[key]
            health.potentially_truncated = True
            health.healthy = False
            health.error = warning
            complete_keys.remove(key)
            logger.warning("[%s] %s", key, warning)
    reported_sources = dict(updated_sources)
    if not skip_simplify and "simplify:__meta__" in state.sources:
        reported_sources["simplify:__meta__"] = state.sources["simplify:__meta__"]
    # A drop that did not show up again this run is no longer being confirmed.
    for health in reported_sources.values():
        if health.pending_drop_run not in (None, now_str, health.last_polled_at):
            health.pending_drop_count = None
            health.pending_drop_runs = 0
            health.pending_drop_run = None
    for key, health in reported_sources.items():
        if health.potentially_truncated:
            logger.warning("[%s] %s", key, health.error)
            if os.environ.get("GITHUB_ACTIONS") == "true":
                message = f"{key}: {health.error or 'Incomplete source; closures blocked'}"
                message = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
                print(f"::warning title=Job listing completeness::{message}")

    fresh_ids = {p.id for p in current_postings}
    fresh_description_ids = {
        p.id for p in current_postings if p.description_text and p.description_status == "available"
    }
    # Only a complete, verified replacement board can retire its explicitly
    # declared predecessor. Outages never authorize a migration closure.
    for company in companies:
        for source in company.sources:
            if f"{source.type}:{company.slug}" in complete_keys:
                complete_keys.update(source.replaces)

    # Jobs whose own page said they are gone may go missing even on a board that
    # couldn't be read whole; they still close only after a second run says so.
    confirmed_gone = set(collection.gone)
    for posting in previous_feed.values():
        key = (
            "simplify:__meta__"
            if posting.source == "simplify"
            else f"{posting.source}:{posting.company_slug}"
        )
        if (
            key not in complete_keys
            and posting.closed_at is None
            and posting.id not in confirmed_gone
        ):
            current_postings.append(posting)

    current_postings, described_ids = apply_descriptions(
        current_postings, collection, state.description_attempts
    )
    fresh_description_ids |= described_ids
    current_postings = filter_student_roles(current_postings)
    current_postings = filter_us_locations(current_postings)
    current_postings = dedupe_postings(
        current_postings, {pid: p.description_text for pid, p in previous_feed.items()}
    )
    observed_ids = {
        p.id
        for p in current_postings
        if p.id in fresh_ids or any(pid in fresh_ids for pid in p.merged_from)
    }

    # Browser security policies make client-side ATS detail requests unreliable.
    # Runs against the production data directory publish a bounded rotating batch;
    # fixture/custom-data runs remain offline unless explicitly enabled.
    should_enrich_descriptions = (
        data_dir is None if description_enrichment is None else description_enrichment
    )
    if should_enrich_descriptions:
        async with RateLimitedClient() as description_client:
            description_client.load_cache(state.http_cache)
            current_postings, _ = await collect_descriptions(
                current_postings,
                previous_feed,
                description_client,
                state=state.description_attempts,
                now=now_str,
                greenhouse_boards=greenhouse_board_map(companies),
                fresh_description_ids=fresh_description_ids,
            )
            state.http_cache.update(description_client.dump_cache())

    for key, health in updated_sources.items():
        state.sources[key] = health

    updated_feed, updated_state, diff = compute_diff(
        current_postings,
        previous_feed,
        state,
        now_str,
        complete_sources=complete_keys,
        observed_ids=observed_ids,
        confirmed_gone=confirmed_gone,
    )

    logger.info(
        "diff: +%d new, -%d closed, %d active, %d expired, %d bootstrapped",
        len(diff.new_ids),
        len(diff.closed_ids),
        len(updated_feed),
        len(diff.expired_ids),
        len(diff.bootstrapped_ids),
    )

    # Highlights for open listings: reused while a description is unchanged, so
    # only new or edited descriptions are read. A failure here never stops a run.
    highlight_started = time.monotonic()
    extracted = 0
    for pid, posting in list(updated_feed.items()):
        if posting.closed_at:
            continue
        try:
            tidy = tidy_description(posting.description_text)
            if tidy != posting.description_text:
                posting = replace(posting, description_text=tidy)
            with_highlights = attach_highlights(posting, previous_feed.get(pid))
        except Exception:  # noqa: BLE001 - one odd description must not cost the run
            logger.exception("highlights failed for %s", pid)
            continue
        if with_highlights.highlights is not posting.highlights:
            extracted += 1
        updated_feed[pid] = with_highlights
    logger.info(
        "highlights: %d listings updated in %.1fs",
        extracted,
        time.monotonic() - highlight_started,
    )

    should_shard = len(updated_feed) >= SHARDING_THRESHOLD
    sharding_state_changed = should_shard != _meta_uses_shards(meta_path)
    output_changed = (
        diff.has_changes
        or scope_pruned_count > 0
        or repaired_url_count > 0
        or _has_material_feed_updates(previous_feed, updated_feed)
        or sharding_state_changed
    )

    if output_changed:
        save_feed(feed_path, updated_feed, now_str, companies=companies)
        shard_hashes = None
        if should_shard:
            feed_shard_dir = resolved_data / "feed"
            shard_hashes = save_feed_sharded(
                feed_shard_dir,
                updated_feed,
                now_str,
                companies=companies,
            )
            logger.info(
                "feed sharded into %d shards (%d postings)",
                len(shard_hashes),
                len(updated_feed),
            )
        save_meta(
            meta_path,
            feed_path,
            now_str,
            len(updated_feed),
            shard_hashes=shard_hashes,
        )
        logger.info("feed.json written (%d postings)", len(updated_feed))
    else:
        logger.info("no feed changes, skipping write")

    elapsed = time.monotonic() - started_monotonic
    updated_state.run_duration_seconds = elapsed

    save_state(state_path, updated_state)
    # Discovered boards that have been gone for two weeks stop being polled;
    # discovery re-checks them weekly and brings back any that return.
    retire_gone_boards(resolved_data, companies, updated_state.sources, run_now)
    from poller.tools.health import build_health_report

    report = build_health_report(
        updated_state,
        run_now,
        source_keys={
            f"{s.type}:{c.slug}"
            for c in companies
            for s in c.sources
            if family_of(s.type) not in paused_families()
        }
        | ({"simplify:__meta__"} if not skip_simplify else set()),
    )
    (resolved_data / "health.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    logger.info("state.json written (run %d)", updated_state.run_count)

    # Data is never committed: poll.yml publishes it with poller.publish and
    # keeps the working files in nightjar.db (see poller/canonical.py).
    logger.info(
        "pipeline complete in %.1fs: %d active, +%d new, -%d closed",
        elapsed,
        len(updated_feed),
        len(diff.new_ids),
        len(diff.closed_ids),
    )
    attempted_keys = frozenset(collection.attempted)
    successful_keys = frozenset(
        key
        for key in fetch_results
        if updated_sources[key].healthy and not updated_sources[key].potentially_truncated
    )
    if not skip_simplify and "simplify:__meta__" in complete_keys:
        successful_keys |= frozenset({"simplify:__meta__"})
    return PipelineRunResult(
        attempted_keys=attempted_keys,
        successful_keys=successful_keys,
        failed_keys=attempted_keys - successful_keys,
        new_ids=diff.new_ids,
        closed_ids=diff.closed_ids,
        request_counts=request_counts,
    )


def _needs_backup(health: SourceHealth | None, now: datetime, minutes: int) -> bool:
    """A board another collector hasn't read lately, or that refused it with a bot check.

    The Mac collector backs up the hourly run (which reads Workday through the relay):
    it reads only what the hourly run couldn't, so the two never deliver one board twice.
    """
    if health is None or not health.last_polled_at:
        return True
    if not health.healthy and "bot check" in (health.error or ""):
        return True
    polled = datetime.fromisoformat(health.last_polled_at.replace("Z", "+00:00"))
    return (now - polled).total_seconds() > minutes * 60


async def run_collector(
    family: str,
    out_path: Path,
    *,
    data_dir: Path | None = None,
    registry_path: Path | None = None,
    approved_drop_keys: set[str] | None = None,
    force_poll: bool = False,
    skip_registry_candidates: bool = False,
    describe: bool = False,
    only_stale_minutes: int | None = None,
    now: datetime | None = None,
) -> Collection:
    """Collect one ATS family and write its results for the merge step. Changes no data."""
    if family not in FAMILIES:
        raise ValueError(f"unknown collector family {family!r}")
    resolved_data = data_dir or DATA_DIR
    run_now = (now or datetime.now(UTC)).astimezone(UTC)
    now_str = run_now.strftime("%Y-%m-%dT%H:%M:%SZ")
    companies = load_boards(registry_path, resolved_data)
    state = load_state(resolved_data / "state.json")
    selection = select_tasks(
        companies,
        state.sources,
        run_now,
        force_poll=force_poll,
        families={family},
        active_keys=active_board_keys(resolved_data / "feed.json", run_now),
    )
    due = selection.due
    if only_stale_minutes is not None:
        due = [
            (company, source)
            for company, source in due
            if _needs_backup(
                state.sources.get(f"{source.type}:{company.slug}"), run_now, only_stale_minutes
            )
        ]
    logger.info(
        "collector %s: %d sources due, %d deferred",
        family,
        len(due),
        len(selection.deferred),
    )
    collection = await collect(
        companies,
        state,
        due,
        now_str,
        approved=approved_drop_keys or set(),
        include_simplify=family == "simplify",
        skip_registry_candidates=skip_registry_candidates,
        data_dir=resolved_data,
        families={family},
        workday_budget=WORKDAY_HOME_BUDGET_SECONDS if describe else None,
    )
    if describe and family == "workday":
        async with RateLimitedClient() as client:
            await describe_workday(
                collection,
                load_feed(resolved_data / "feed.json"),
                state.description_attempts,
                client,
                now_str,
            )
    if family == "workday":
        # Boards not read whole this run: check some of their open jobs one by one.
        read_whole = {
            r.key
            for r in collection.results
            if r.health and r.health.healthy and not r.health.potentially_truncated
        }
        feed = load_feed(resolved_data / "feed.json")
        jobs = to_check(feed, read_whole, set(state.absent_ids), WORKDAY_CHECKS_PER_RUN)
        async with RateLimitedClient() as client:
            collection.gone = await gone_jobs(client, jobs)
    collection.save(out_path)
    logger.info("collector %s: %d results written to %s", family, len(collection.results), out_path)
    return collection


def main() -> None:
    parser = argparse.ArgumentParser(description="Collect and validate public student job listings")
    parser.add_argument(
        "--once", action="store_true", help="Run one collection pass (data is never committed)"
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skip-simplify", action="store_true")
    parser.add_argument("--skip-registry-candidates", action="store_true")
    parser.add_argument("--skip-description-enrichment", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--registry", type=Path)
    parser.add_argument(
        "--approve-drop",
        action="append",
        default=[],
        metavar="PROVIDER:COMPANY",
        help="Approve a reviewed count drop for this run; never bypasses adapter validation",
    )
    parser.add_argument("--fail-on-degraded", action="store_true")
    parser.add_argument(
        "--collect",
        choices=FAMILIES,
        help="Only fetch this ATS family and write its results to --collection-out",
    )
    parser.add_argument("--collection-out", type=Path)
    parser.add_argument(
        "--describe",
        action="store_true",
        help="With --collect workday: fetch job descriptions too, not only listings",
    )
    parser.add_argument(
        "--only-stale",
        type=int,
        metavar="MINUTES",
        help="With --collect: only boards not read within MINUTES, or that answered a bot check",
    )
    parser.add_argument(
        "--collections",
        type=Path,
        nargs="+",
        help="Merge these collector result files instead of fetching",
    )
    args = parser.parse_args()
    dry_run = args.dry_run or args.once or args.data_dir is not None

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("httpx").setLevel(logging.WARNING)

    if args.collect:
        if args.collection_out is None:
            parser.error("--collect needs --collection-out")
        asyncio.run(
            run_collector(
                args.collect,
                args.collection_out,
                data_dir=args.data_dir,
                registry_path=args.registry,
                approved_drop_keys=set(args.approve_drop),
                force_poll=args.force,
                skip_registry_candidates=args.skip_registry_candidates,
                describe=args.describe,
                only_stale_minutes=args.only_stale,
            )
        )
        return

    collections = [Collection.load(path) for path in args.collections or []]
    asyncio.run(
        run_pipeline(
            dry_run=dry_run,
            skip_simplify=args.skip_simplify,
            skip_registry_candidates=args.skip_registry_candidates,
            description_enrichment=not args.skip_description_enrichment,
            registry_path=args.registry,
            data_dir=args.data_dir,
            force_poll=args.force,
            approved_drop_keys=set(args.approve_drop),
            collections=collections or None,
        )
    )
    if args.fail_on_degraded:
        report_path = (args.data_dir or DATA_DIR) / "health.json"
        report = json.loads(report_path.read_text(encoding="utf-8"))
        # Individual failed sources are expected at this scale (rate limits, moved
        # boards); the report's verdict decides whether the collection is degraded.
        if not report["healthy"]:
            logger.error(
                "collection degraded: %d failing sources (%.0f%%), needs approval: %s",
                report["failing_sources"],
                report["failing_share"] * 100,
                ", ".join(report["needs_approval"]) or "none",
            )
            sys.exit(2)
