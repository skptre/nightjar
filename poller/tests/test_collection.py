from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from poller.collection import (
    CHEAP_SOURCE_TYPES,
    Collection,
    SourceResult,
    family_of,
    select_tasks,
)
from poller.main import run_collector, run_pipeline
from poller.models import Company, SourceConfig, SourceHealth
from poller.sources.workday import WorkdayAdapter
from poller.store import load_feed, load_state
from poller.tests.conftest import make_company, make_posting
from poller.tests.test_pipeline import (
    _FakeAdapter,
    _greenhouse_postings,
    _lever_postings,
    _write_registry,
)

if TYPE_CHECKING:
    from pathlib import Path

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=UTC)


def _recently_polled(minutes: int = 5) -> SourceHealth:
    # Plenty of history and no changes: the adaptive scheduler calls this "quiet".
    return SourceHealth(
        last_polled_at=(NOW - timedelta(minutes=minutes)).isoformat(),
        activity_poll_count=100,
        consecutive_unchanged=50,
    )


class TestSelectTasks:
    def test_cheap_boards_are_polled_every_run_even_when_quiet(self) -> None:
        companies = [
            make_company(slug=t, source_type=t, board_token=t) for t in sorted(CHEAP_SOURCE_TYPES)
        ]
        sources = {f"{t}:{t}": _recently_polled() for t in CHEAP_SOURCE_TYPES}
        selection = select_tasks(companies, sources, NOW)
        assert sorted(c.slug for c, _ in selection.due) == sorted(CHEAP_SOURCE_TYPES)
        assert selection.deferred == []

    def test_expensive_boards_keep_their_schedule(self) -> None:
        workday = make_company(
            slug="w", source_type="workday", board_token="w.wd1.myworkdayjobs.com/x"
        )
        selection = select_tasks([workday], {"workday:w": _recently_polled()}, NOW)
        assert selection.due == []
        due_later = select_tasks([workday], {"workday:w": _recently_polled(minutes=7 * 60)}, NOW)
        assert [c.slug for c, _ in due_later.due] == ["w"]

    def test_a_collector_only_takes_its_family(self) -> None:
        companies = [
            make_company(slug="g", source_type="greenhouse"),
            make_company(slug="l", source_type="lever"),
            make_company(slug="i", source_type="icims"),
        ]
        other = select_tasks(companies, {}, NOW, families={"other"})
        assert sorted(c.slug for c, _ in other.due) == ["i", "l"]
        assert [
            c.slug for c, _ in select_tasks(companies, {}, NOW, families={"greenhouse"}).due
        ] == ["g"]

    def test_families(self) -> None:
        assert [family_of(t) for t in ("greenhouse", "ashby", "workday", "lever", "simplify")] == [
            "greenhouse",
            "ashby",
            "workday",
            "other",
            "simplify",
        ]


class TestCollectionFile:
    def test_round_trips_through_json(self, tmp_path: Path) -> None:
        posting = make_posting(pid="p1")
        collection = Collection(
            results=[SourceResult("greenhouse:acme", [posting], SourceHealth(healthy=True), 1.5)],
            simplify=SourceResult("simplify:__meta__", [], None, 0.0),
            attempted=["greenhouse:acme", "simplify:__meta__"],
            http_cache={"https://x": {"etag": "1"}},
            request_counts={"greenhouse": 1},
            workday_locations={
                "workday:w": {"/job/1": {"locations": ["Austin, TX"], "country": ""}}
            },
            families=["greenhouse"],
        )
        collection.save(tmp_path / "c.json")
        assert Collection.load(tmp_path / "c.json") == collection

    def test_combining_rejects_a_source_collected_twice(self) -> None:
        part = Collection(results=[SourceResult("greenhouse:acme", [], SourceHealth(), 0.0)])
        with pytest.raises(ValueError, match="more than one collector"):
            Collection.combine([part, part])

    def test_combining_sums_requests_and_merges_caches(self) -> None:
        a = Collection(
            http_cache={"u1": {"etag": "a"}}, request_counts={"x": 2}, families=["greenhouse"]
        )
        b = Collection(
            http_cache={"u2": {"etag": "b"}}, request_counts={"x": 3}, families=["ashby"]
        )
        combined = Collection.combine([a, b])
        assert combined.http_cache == {"u1": {"etag": "a"}, "u2": {"etag": "b"}}
        assert combined.request_counts == {"x": 5}
        assert combined.families == ["greenhouse", "ashby"]


def _adapter_for(source_type: str, *_: Any) -> _FakeAdapter:
    return _FakeAdapter(
        _greenhouse_postings("alpha") if source_type == "greenhouse" else _lever_postings("beta")
    )


@pytest.mark.asyncio()
class TestParallelRunMatchesSingleRun:
    async def test_split_collect_then_merge_produces_the_same_feed(self, tmp_path: Path) -> None:
        registry = tmp_path / "companies.yaml"
        _write_registry(
            registry,
            [
                make_company(slug="alpha", source_type="greenhouse", board_token="alpha"),
                make_company(slug="beta", source_type="lever", board_token="beta"),
            ],
        )
        single, split = tmp_path / "single", tmp_path / "split"
        single.mkdir()
        split.mkdir()

        with patch("poller.main.get_adapter", side_effect=_adapter_for):
            await run_pipeline(
                dry_run=True,
                registry_path=registry,
                data_dir=single,
                skip_simplify=True,
                now=NOW,
                description_enrichment=False,
            )
            parts = [
                await run_collector(
                    family,
                    tmp_path / f"{family}.json",
                    data_dir=split,
                    registry_path=registry,
                    now=NOW,
                )
                for family in ("greenhouse", "other")
            ]
            await run_pipeline(
                dry_run=True,
                registry_path=registry,
                data_dir=split,
                now=NOW,
                description_enrichment=False,
                collections=[
                    Collection.load(tmp_path / f"{f}.json") for f in ("greenhouse", "other")
                ],
            )

        assert [len(p.results) for p in parts] == [1, 1]
        assert load_feed(split / "feed.json") == load_feed(single / "feed.json")
        assert len(load_feed(split / "feed.json")) == 3
        single_sources = load_state(single / "state.json").sources
        assert load_state(split / "state.json").sources.keys() == single_sources.keys()

    async def test_a_collector_writes_nothing_but_its_results(self, tmp_path: Path) -> None:
        registry = tmp_path / "companies.yaml"
        _write_registry(
            registry, [make_company(slug="alpha", source_type="greenhouse", board_token="alpha")]
        )
        data = tmp_path / "data"
        data.mkdir()
        with patch("poller.main.get_adapter", side_effect=_adapter_for):
            await run_collector(
                "greenhouse", tmp_path / "out.json", data_dir=data, registry_path=registry, now=NOW
            )
        assert list(data.iterdir()) == []
        assert json.loads((tmp_path / "out.json").read_text(encoding="utf-8"))["families"] == [
            "greenhouse"
        ]

    async def test_a_missing_simplify_collector_closes_none_of_its_jobs(
        self, tmp_path: Path
    ) -> None:
        registry = tmp_path / "companies.yaml"
        _write_registry(
            registry, [make_company(slug="alpha", source_type="greenhouse", board_token="alpha")]
        )
        data = tmp_path / "data"
        data.mkdir()
        fixtures = tmp_path / "seed"
        fixtures.mkdir()
        simplify_job = make_posting(
            pid="s1", company_slug="other", source="simplify", source_job_id="s1"
        )
        with (
            patch("poller.main.get_adapter", side_effect=_adapter_for),
            patch("poller.main._fetch_simplify", return_value=[simplify_job]),
        ):
            await run_pipeline(
                dry_run=True,
                registry_path=registry,
                data_dir=data,
                now=NOW,
                description_enrichment=False,
            )
            shutil.copytree(data, fixtures, dirs_exist_ok=True)
            # Next run: only the greenhouse collector reported back.
            part = await run_collector(
                "greenhouse",
                tmp_path / "g.json",
                data_dir=data,
                registry_path=registry,
                now=NOW + timedelta(minutes=30),
            )
            await run_pipeline(
                dry_run=True,
                registry_path=registry,
                data_dir=data,
                now=NOW + timedelta(minutes=30),
                description_enrichment=False,
                collections=[part],
            )
        assert load_feed(data / "feed.json")["s1"].closed_at is None


class _FakeWorkdayClient:
    def __init__(self) -> None:
        self.detail_requests: list[str] = []

    async def post_json(self, url: str, **_: Any) -> dict[str, Any]:
        return {
            "total": 1,
            "jobPostings": [
                {
                    "title": "Software Engineering Intern",
                    "externalPath": "/job/Remote/Intern_R1",
                    "locationsText": "2 Locations",
                    "bulletFields": ["R1"],
                }
            ],
        }

    async def get_json(self, url: str, **_: Any) -> dict[str, Any]:
        self.detail_requests.append(url)
        return {
            "jobPostingInfo": {
                "location": "Austin, TX",
                "additionalLocations": [],
                "country": {"descriptor": "United States of America"},
            }
        }


@pytest.mark.asyncio()
class TestWorkdayLocationCache:
    async def test_a_resolved_job_is_not_requested_again(self) -> None:
        company = Company(slug="w", name="W", tags=[], sources=[])
        source = SourceConfig(type="workday", board_token="w.wd1.myworkdayjobs.com/site")
        client = _FakeWorkdayClient()

        first = WorkdayAdapter()
        rows = await first.fetch(client, company, source)  # type: ignore[arg-type]
        assert len(client.detail_requests) == 1
        assert rows[0].location == "Austin, TX"
        assert first.resolved_locations == {
            "/job/Remote/Intern_R1": {
                "locations": ["Austin, TX"],
                "country": "United States of America",
            }
        }

        second = WorkdayAdapter()
        second.known_locations = first.resolved_locations
        rows = await second.fetch(client, company, source)  # type: ignore[arg-type]
        assert len(client.detail_requests) == 1
        assert rows[0].location == "Austin, TX"
        assert not second.potentially_truncated
        assert second.resolved_locations == first.resolved_locations


@pytest.mark.asyncio
async def test_workday_boards_are_polled_a_few_at_a_time(tmp_path: Path) -> None:
    import asyncio

    from poller.main import WORKDAY_MAX_CONCURRENT_BOARDS, collect
    from poller.store import RunState

    running = {"workday": 0, "peak": 0, "other": 0}

    async def fake_poll(
        client: Any, company: Any, source: Any, now_str: str, prev: Any, **_: Any
    ) -> tuple[str, list[Any], SourceHealth, float]:
        kind = "workday" if source.type == "workday" else "other"
        running[kind] += 1
        if kind == "workday":
            running["peak"] = max(running["peak"], running["workday"])
        await asyncio.sleep(0.01)
        running[kind] -= 1
        return f"{source.type}:{company.slug}", [], SourceHealth(), 0.0

    tasks = []
    for i in range(WORKDAY_MAX_CONCURRENT_BOARDS * 3):
        company = make_company(
            slug=f"wd-{i}", source_type="workday", board_token=f"wd{i}.wd5.myworkdayjobs.com/Jobs"
        )
        tasks.append((company, company.sources[0]))
    for i in range(10):
        company = make_company(slug=f"gh-{i}")
        tasks.append((company, company.sources[0]))
    with patch("poller.main._poll_source", side_effect=fake_poll):
        collection = await collect(
            [c for c, _ in tasks],
            RunState(),
            tasks,
            "2026-12-17T00:00:00Z",
            approved=set(),
            include_simplify=False,
            skip_registry_candidates=True,
            data_dir=tmp_path,
        )
    assert len(collection.results) == len(tasks)
    assert running["peak"] == WORKDAY_MAX_CONCURRENT_BOARDS


@pytest.mark.asyncio
async def test_workday_boards_not_started_in_time_wait_for_the_next_run(tmp_path: Path) -> None:
    from poller.main import collect
    from poller.store import RunState

    async def fake_poll(
        client: Any, company: Any, source: Any, now_str: str, prev: Any, **_: Any
    ) -> tuple[str, list[Any], SourceHealth, float]:
        return f"{source.type}:{company.slug}", [], SourceHealth(), 0.0

    wd = make_company(slug="wd", source_type="workday", board_token="wd.wd5.myworkdayjobs.com/J")
    gh = make_company(slug="gh")
    tasks = [(wd, wd.sources[0]), (gh, gh.sources[0])]
    state = RunState()
    state.workday_locations = {"workday:wd": {"/job/x": {"locations": ["Austin, TX"]}}}
    with (
        patch("poller.main._poll_source", side_effect=fake_poll),
        patch("poller.main.WORKDAY_START_BUDGET_SECONDS", -1),
    ):
        collection = await collect(
            [wd, gh],
            state,
            tasks,
            "2026-12-17T00:00:00Z",
            approved=set(),
            include_simplify=False,
            skip_registry_candidates=True,
            data_dir=tmp_path,
        )
    assert collection.attempted == ["greenhouse:gh"]
    assert [r.key for r in collection.results] == ["greenhouse:gh"]
    assert "workday:wd" in collection.workday_locations


@pytest.mark.asyncio
async def test_rate_limited_workday_boards_are_deferred_not_failed(tmp_path: Path) -> None:
    from poller.exceptions import RateLimitedError
    from poller.main import collect
    from poller.store import RunState

    async def fake_poll(
        client: Any, company: Any, source: Any, now_str: str, prev: Any, **_: Any
    ) -> tuple[str, list[Any], SourceHealth, float]:
        if company.slug == "wd-0":
            client._rate_limited.add("workday")  # Workday starts refusing this run
            raise RateLimitedError("workday", company.slug, "HTTP 429 after 3 attempts")
        return f"{source.type}:{company.slug}", [], SourceHealth(healthy=True), 0.0

    tasks = []
    for i in range(4):
        company = make_company(
            slug=f"wd-{i}", source_type="workday", board_token=f"wd{i}.wd5.myworkdayjobs.com/J"
        )
        tasks.append((company, company.sources[0]))
    gh = make_company(slug="gh")
    tasks.append((gh, gh.sources[0]))
    with (
        patch("poller.main._poll_source", side_effect=fake_poll),
        patch("poller.main.WORKDAY_MAX_CONCURRENT_BOARDS", 1),
    ):
        collection = await collect(
            [c for c, _ in tasks],
            RunState(),
            tasks,
            "2026-12-17T00:00:00Z",
            approved=set(),
            include_simplify=False,
            skip_registry_candidates=True,
            data_dir=tmp_path,
        )
    assert collection.attempted == ["greenhouse:gh"]
    assert collection.deferred == [f"workday:wd-{i}" for i in range(4)]
    assert Collection.from_dict(collection.to_dict()).deferred == collection.deferred


def test_paused_families_are_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    from poller.collection import PAUSED_FAMILIES_ENV, paused_families

    monkeypatch.delenv(PAUSED_FAMILIES_ENV, raising=False)
    assert paused_families() == set()
    monkeypatch.setenv(PAUSED_FAMILIES_ENV, "workday, other")
    assert paused_families() == {"workday", "other"}


def test_poll_workflow_reads_workday_only_through_the_relay() -> None:
    from pathlib import Path

    import yaml

    workflow = yaml.safe_load(
        (Path(__file__).resolve().parents[2] / ".github/workflows/poll.yml").read_text()
    )
    env = workflow["env"]
    # Without the relay Workday stays paused and slow; with it, neither.
    assert env["NIGHTJAR_PAUSED_FAMILIES"] == (
        "${{ vars.NIGHTJAR_WORKDAY_RELAY == '' && 'workday' || '' }}"
    )
    assert env["NIGHTJAR_WORKDAY_SLOW"] == (
        "${{ vars.NIGHTJAR_WORKDAY_RELAY == '' && '1' || '0' }}"
    )
    collect = workflow["jobs"]["collect"]
    assert "workday" in {row["family"] for row in collect["strategy"]["matrix"]["include"]}
    steps = {step.get("name"): step for step in collect["steps"]}
    gate = "matrix.family != 'workday' || vars.NIGHTJAR_WORKDAY_RELAY != ''"
    names = (
        "Restore collector store",
        "Collect ${{ matrix.family }}",
        "Hand results to the merge job",
    )
    for name in names:
        assert steps[name]["if"] == gate
    merge = {step.get("name"): step for step in workflow["jobs"]["merge"]["steps"]}
    for step in (steps["Collect ${{ matrix.family }}"], merge["Merge, filter and describe"]):
        assert step["env"]["NIGHTJAR_WORKDAY_RELAY"] == "${{ vars.NIGHTJAR_WORKDAY_RELAY }}"
        key = step["env"]["NIGHTJAR_WORKDAY_RELAY_KEY"]
        assert key == "${{ secrets.NIGHTJAR_WORKDAY_RELAY_KEY }}"


def test_a_workday_board_collected_twice_keeps_the_healthy_copy() -> None:
    def part(healthy: bool, slug: str = "w") -> Collection:
        health = SourceHealth(healthy=healthy)
        return Collection(results=[SourceResult(f"workday:{slug}", [], health, 0.0)])

    hourly_refused, mac = part(False), part(True)
    combined = Collection.combine([hourly_refused, mac])
    assert [r.health.healthy for r in combined.results if r.health] == [True]
    combined = Collection.combine([part(True), part(False)])
    assert [r.health.healthy for r in combined.results if r.health] == [True]
    assert len(Collection.combine([part(True), part(True, "x")]).results) == 2


def test_the_mac_collector_backs_up_only_what_the_hourly_run_missed() -> None:
    from poller.main import _needs_backup

    now = datetime(2026, 12, 29, 12, 0, tzinfo=UTC)
    def read(hours_ago: int, **kw: Any) -> SourceHealth:
        polled = (now - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")
        return SourceHealth(last_polled_at=polled, **kw)

    assert _needs_backup(None, now, 180)
    assert _needs_backup(SourceHealth(), now, 180)
    assert not _needs_backup(read(1, healthy=True), now, 180)
    assert _needs_backup(read(4, healthy=True), now, 180)
    refused = "[workday:w] fetch failed: HTTP 429: the site answered with a bot check"
    assert _needs_backup(read(1, healthy=False, error=refused), now, 180)
    assert not _needs_backup(read(1, healthy=False, error="HTTP 500"), now, 180)
