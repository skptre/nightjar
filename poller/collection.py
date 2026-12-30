"""Collection: which boards to poll this run, and how parallel collectors hand results over.

A run is split into collectors (one per ATS family, running in parallel, each with
its own time limit) and a single merge step. A collector only fetches; it writes a
``Collection`` file. The merge step combines every collection file and applies the
closure rules, drop guard, filtering, dedupe and descriptions, then publishes.
"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from typing import TYPE_CHECKING, Any

from poller.boards import QUIET_PER_RUN, discovered_board_is_due, quiet_board_order
from poller.models import Posting, SourceHealth
from poller.registry import is_off_season, is_poll_due, prioritize_due_sources

if TYPE_CHECKING:
    from collections.abc import Iterable
    from datetime import datetime
    from pathlib import Path

    from poller.models import Company, SourceConfig

# One request per board, whole board in one response: polling these every run is
# cheap, and skipping them is what used to leave them hours stale.
CHEAP_SOURCE_TYPES = frozenset({"greenhouse", "lever", "ashby", "smartrecruiters"})

# Collectors that run in parallel. Each is its own CI job with its own time limit.
FAMILIES = ("greenhouse", "ashby", "workday", "other", "simplify")
_DEDICATED = {"greenhouse", "ashby", "workday"}

SIMPLIFY_KEY = "simplify:__meta__"


# Collector families switched off on purpose (comma-separated), e.g. "workday"
# while Workday's bot check refuses GitHub's addresses. Their jobs stay in the
# feed unchanged and their boards are left out of the health verdict.
PAUSED_FAMILIES_ENV = "NIGHTJAR_PAUSED_FAMILIES"


def paused_families() -> set[str]:
    raw = os.environ.get(PAUSED_FAMILIES_ENV, "")
    return {name.strip() for name in raw.replace(" ", ",").split(",") if name.strip()}


def family_of(source_type: str) -> str:
    if source_type == "simplify":
        return "simplify"
    return source_type if source_type in _DEDICATED else "other"


@dataclass
class TaskSelection:
    due: list[tuple[Company, SourceConfig]]
    deferred: list[tuple[Company, SourceConfig]]
    off_season_skipped: set[str]


def select_tasks(
    companies: Iterable[Company],
    sources: dict[str, SourceHealth],
    now: datetime,
    *,
    force_poll: bool = False,
    only_source_keys: set[str] | None = None,
    families: set[str] | None = None,
    active_keys: set[str] | None = None,
) -> TaskSelection:
    """Every cheap board, every run; the expensive ones on their adaptive schedule.

    Boards discovery added are the exception: active ones (an internship open or
    recently closed, see ``active_keys``) every run, quiet ones about once a day.
    """
    cheap: list[tuple[Company, SourceConfig]] = []
    adaptive: list[tuple[Company, SourceConfig]] = []
    quiet_discovered: list[tuple[Company, SourceConfig]] = []
    off_season: set[str] = set()
    for company in companies:
        for source in company.sources:
            if source.type == "simplify":
                continue
            if families is not None and family_of(source.type) not in families:
                continue
            key = f"{source.type}:{company.slug}"
            if only_source_keys is not None and key not in only_source_keys:
                continue
            if not force_poll and company.discovered:
                if key in (active_keys or set()):
                    cheap.append((company, source))
                elif discovered_board_is_due(key, sources.get(key), now, set()):
                    quiet_discovered.append((company, source))
            elif force_poll or source.type in CHEAP_SOURCE_TYPES:
                cheap.append((company, source))
            elif is_poll_due(company, sources.get(key), now):
                adaptive.append((company, source))
            elif is_off_season(company, now):
                off_season.add(company.slug)
    if force_poll:
        return TaskSelection(cheap + adaptive, [], off_season)
    # Quiet and brand-new discovered boards: a capped share per collector each
    # run, stalest first; the rest wait for the next run.
    quiet_discovered.sort(
        key=lambda task: quiet_board_order(sources.get(f"{task[1].type}:{task[0].slug}"))
    )
    taken: dict[str, int] = {}
    for company, source in quiet_discovered:
        family = family_of(source.type)
        if taken.get(family, 0) < QUIET_PER_RUN:
            cheap.append((company, source))
            taken[family] = taken.get(family, 0) + 1
    # The cost budget only ever applies to the expensive sources; parallel
    # collectors mean cheap boards no longer compete with them for time.
    prioritized, deferred = prioritize_due_sources(adaptive, sources, now=now)
    return TaskSelection(cheap + prioritized, deferred, off_season)


@dataclass
class SourceResult:
    key: str
    postings: list[Posting]
    # None when a source reported no health: its jobs are kept, none are closed.
    health: SourceHealth | None
    duration: float


@dataclass
class Collection:
    """What collectors fetched this run, ready to be merged."""

    results: list[SourceResult] = field(default_factory=list)
    simplify: SourceResult | None = None
    attempted: list[str] = field(default_factory=list)
    http_cache: dict[str, dict[str, str]] = field(default_factory=dict)
    request_counts: dict[str, int] = field(default_factory=dict)
    # Workday boards polled this run -> {job path: resolved locations}.
    workday_locations: dict[str, dict[str, Any]] = field(default_factory=dict)
    families: list[str] = field(default_factory=list)
    # Due sources not polled this run (rate limit or time budget): unchanged,
    # first in line next run. Never counted as failures.
    deferred: list[str] = field(default_factory=list)
    # Job descriptions this collector fetched itself ({posting id: fields}) and
    # the outcome of each try, for hosts the merge step's address is refused by.
    descriptions: dict[str, dict[str, Any]] = field(default_factory=dict)
    description_attempts: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Open feed jobs whose own job page said, this run, that they are gone (a 404, or
    # no longer posted), on boards that couldn't be read whole. They may go missing
    # like jobs on a complete board, and still close only after two runs.
    gone: list[str] = field(default_factory=list)

    @classmethod
    def combine(cls, parts: Iterable[Collection]) -> Collection:
        combined = cls()
        for part in parts:
            combined.results.extend(part.results)
            combined.simplify = part.simplify or combined.simplify
            combined.attempted.extend(part.attempted)
            combined.http_cache.update(part.http_cache)
            for key, count in part.request_counts.items():
                combined.request_counts[key] = combined.request_counts.get(key, 0) + count
            combined.workday_locations.update(part.workday_locations)
            combined.families.extend(part.families)
            combined.deferred.extend(part.deferred)
            combined.descriptions.update(part.descriptions)
            combined.description_attempts.update(part.description_attempts)
            combined.gone.extend(pid for pid in part.gone if pid not in combined.gone)
        combined.results = _one_per_workday_board(combined.results)
        keys = [r.key for r in combined.results]
        if len(keys) != len(set(keys)):
            raise ValueError("a source was collected by more than one collector")
        return combined

    def to_dict(self) -> dict[str, Any]:
        def result(r: SourceResult) -> dict[str, Any]:
            return {
                "key": r.key,
                "postings": [p.to_dict() for p in r.postings],
                "health": asdict(r.health) if r.health else None,
                "duration": r.duration,
            }

        return {
            "format": 1,
            "families": self.families,
            "results": [result(r) for r in self.results],
            "simplify": result(self.simplify) if self.simplify else None,
            "attempted": self.attempted,
            "http_cache": self.http_cache,
            "request_counts": self.request_counts,
            "workday_locations": self.workday_locations,
            "deferred": self.deferred,
            "descriptions": self.descriptions,
            "description_attempts": self.description_attempts,
            "gone": self.gone,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Collection:
        if data.get("format") != 1:
            raise ValueError("unsupported collection format")

        def result(d: dict[str, Any]) -> SourceResult:
            return SourceResult(
                key=d["key"],
                postings=[Posting.from_dict(p) for p in d["postings"]],
                health=SourceHealth(**d["health"]) if d.get("health") else None,
                duration=float(d["duration"]),
            )

        return cls(
            results=[result(r) for r in data["results"]],
            simplify=result(data["simplify"]) if data.get("simplify") else None,
            attempted=list(data["attempted"]),
            http_cache=dict(data.get("http_cache", {})),
            request_counts=dict(data.get("request_counts", {})),
            workday_locations=dict(data.get("workday_locations", {})),
            families=list(data.get("families", [])),
            deferred=list(data.get("deferred", [])),
            descriptions=dict(data.get("descriptions", {})),
            description_attempts=dict(data.get("description_attempts", {})),
            gone=[str(pid) for pid in data.get("gone", [])],
        )

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self.to_dict(), ensure_ascii=False), encoding="utf-8")

    @classmethod
    def load(cls, path: Path) -> Collection:
        return cls.from_dict(json.loads(path.read_text(encoding="utf-8")))


def _one_per_workday_board(results: list[SourceResult]) -> list[SourceResult]:
    """Workday can arrive twice: from the hourly run (through the relay) and from the Mac
    collector that backs it up. Keep one result per board: a healthy one, else the first."""
    kept: dict[str, int] = {}
    out: list[SourceResult] = []
    for result in results:
        if not result.key.startswith("workday:") or result.key not in kept:
            kept.setdefault(result.key, len(out))
            out.append(result)
            continue
        at = kept[result.key]
        held = out[at]
        if not (held.health and held.health.healthy) and result.health and result.health.healthy:
            out[at] = result
    return out
