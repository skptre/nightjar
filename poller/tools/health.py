"""Check collection freshness and source health without exposing raw diagnostics."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from poller.store import RunState, load_state

MAX_FAILING_SHARE = 0.15


def build_health_report(
    state: RunState, now: datetime, *, source_keys: set[str] | None = None
) -> dict[str, Any]:
    def age(timestamp: str | None) -> float | None:
        if not timestamp:
            return None
        try:
            parsed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return round(max(0.0, (now - parsed).total_seconds() / 60), 1)

    # A board with no record yet (just added, waiting for its first poll) is
    # pending, not failing: discovery adds boards a capped number per run.
    pending = sorted(key for key in (source_keys or set()) if key not in state.sources)
    active = (
        state.sources
        if source_keys is None
        else {key: state.sources[key] for key in source_keys if key in state.sources}
    )
    sources = {
        key: {
            "healthy": health.healthy
            and not health.potentially_truncated
            and age(health.last_polled_at) is not None
            and (age(health.last_polled_at) or 0) <= 24 * 60,
            "last_verified_at": health.last_polled_at,
            "age_minutes": age(health.last_polled_at),
            "incomplete": health.potentially_truncated,
            "needs_review": bool(health.error and "Suspicious result drop" in health.error),
            "needs_approval": bool(health.error and "until approved" in health.error),
            # Refused by the host (a rate limit or a bot check), not broken:
            # retried next run, and only a failure once it has gone a day
            # without a good poll.
            "rate_limited": bool(
                health.error
                and ("HTTP 429" in health.error or "bot check" in health.error)
                and (age(health.last_polled_at) or 0) <= 24 * 60
                and age(health.last_polled_at) is not None
            ),
        }
        for key, health in sorted(active.items())
    }
    # A collection of hundreds of boards always has a few rate-limited or briefly
    # stale ones, so the overall verdict tolerates a small share of them. Sources
    # marked incomplete already have closures blocked, which is the safe outcome,
    # so they are counted but do not fail the collection. A drop that confirms
    # itself over a few runs is a warning; one that needs a person fails.
    needs_review = sorted(k for k, s in sources.items() if s["needs_review"])
    needs_approval = sorted(k for k, s in sources.items() if s["needs_approval"])
    failing = sorted(
        k
        for k, s in sources.items()
        if not s["healthy"]
        and not s["incomplete"]
        and not s["needs_review"]
        and not s["rate_limited"]
    )
    rate_limited = sorted(k for k, s in sources.items() if s["rate_limited"])
    incomplete = sorted(k for k, s in sources.items() if s["incomplete"] and not s["needs_review"])
    failing_share = len(failing) / len(sources) if sources else 1.0
    return {
        "checked_at": now.isoformat(),
        "last_collection_at": state.last_run_at,
        "collection_age_minutes": age(state.last_run_at),
        "healthy": bool(sources) and failing_share <= MAX_FAILING_SHARE and not needs_approval,
        "failing_sources": len(failing),
        "failing_share": round(failing_share, 3),
        "incomplete_sources": len(incomplete),
        "rate_limited_sources": len(rate_limited),
        "pending_sources": len(pending),
        "needs_review": needs_review,
        "needs_approval": needs_approval,
        "sources": sources,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--max-age-minutes", type=float, default=120)
    args = parser.parse_args()
    from poller.boards import load_boards
    from poller.collection import family_of, paused_families

    paused = paused_families()
    keys = {
        f"{s.type}:{c.slug}"
        for c in load_boards(data_dir=args.data_dir)
        for s in c.sources
        if family_of(s.type) not in paused
    } | {"simplify:__meta__"}
    report = build_health_report(
        load_state(args.data_dir / "state.json"), datetime.now(UTC), source_keys=keys
    )
    print(json.dumps(report, indent=2))
    age = report["collection_age_minutes"]
    if not report["healthy"] or age is None or age > args.max_age_minutes:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
