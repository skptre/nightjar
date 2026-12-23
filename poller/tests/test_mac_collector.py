"""The Workday hand-over: collected on a home connection, merged once by the hourly run."""

from __future__ import annotations

import gzip
import json
import os
import subprocess
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest
import yaml

from poller.collection import Collection, SourceResult
from poller.description_pipeline import collect_descriptions
from poller.exceptions import BotCheckError, RateLimitedError
from poller.main import DROP_CONFIRM_RUNS, collect, run_collector, run_pipeline
from poller.models import SourceHealth
from poller.remote_descriptions import apply_descriptions, describe_workday
from poller.sources.workday import WorkdayAdapter
from poller.store import RunState, load_feed, load_state
from poller.tests.conftest import (
    MockTransport,
    json_response,
    make_company,
    make_mock_client,
    make_posting,
)
from poller.tests.test_pipeline import _FakeAdapter, _write_registry
from poller.tools.check_collection import check

if TYPE_CHECKING:
    from poller.models import Posting

ROOT = Path(__file__).resolve().parents[2]
NOW = "2026-12-22T18:00:00Z"
TEXT = "You will build things. " * 30


def _workday(pid: str, **changes: Any) -> Posting:
    posting = make_posting(pid=pid, company_slug="w", source="workday", source_job_id=pid)
    url = f"https://w.wd1.myworkdayjobs.com/site/job/Austin/Intern_{pid}"
    return replace(posting, url=url, **changes)


class _Details:
    """Answers Workday's per-job endpoint and remembers what was asked."""

    def __init__(self) -> None:
        self.asked: list[str] = []

    async def get_json(
        self,
        url: str,
        source: str = "",
        company_slug: str = "",
        params: dict[str, str] | None = None,
        allow_plain_text: bool = False,
        use_conditional: bool = False,
    ) -> Any:
        self.asked.append(url.rsplit("_", 1)[1])
        return {"jobPostingInfo": {"jobDescription": f"<p>{TEXT}</p>"}}


def _collection(*postings: Posting, healthy: bool = True) -> Collection:
    health = SourceHealth(healthy=healthy)
    return Collection(
        families=["workday"], results=[SourceResult("workday:w", list(postings), health, 1.0)]
    )


@pytest.mark.asyncio
async def test_descriptions_github_was_refused_are_fetched_and_handed_over() -> None:
    client = _Details()
    fetched = {"status": "available", "last_attempt_at": NOW, "last_success_at": NOW}
    feed = {
        "refused": _workday("refused"),
        "gone": _workday("gone"),
        "elsewhere": replace(_workday("elsewhere"), source="simplify", company_slug="x"),
        "closed": _workday("closed", closed_at=NOW),
        "other": make_posting(pid="other"),
    }
    attempts: dict[str, dict[str, Any]] = {}
    # What the hourly run left behind after a bot check: a long wait.
    refused = _Refusing()
    await collect_descriptions([feed["refused"]], {}, refused, state=attempts, now=NOW)
    assert attempts["refused"]["error"] == "BotCheckError"
    before = json.dumps(attempts)

    part = _collection(_workday("refused"), _workday("new"))
    assert await describe_workday(part, feed, attempts, client, NOW) == 3
    assert sorted(client.asked) == ["elsewhere", "new", "refused"]
    assert json.dumps(attempts) == before  # a collector changes no state

    part = Collection.from_dict(json.loads(json.dumps(part.to_dict())))
    merged, applied = apply_descriptions([_workday("refused"), _workday("new")], part, attempts)
    assert applied == {"refused", "new"}
    assert all(p.description_text and p.description_status == "available" for p in merged)
    assert attempts["refused"].items() >= fetched.items()

    # The merge itself has nothing left to ask Workday for.
    again = _Details()
    final, _ = await collect_descriptions(
        merged, feed, again, state=attempts, now=NOW, fresh_description_ids=applied
    )
    assert again.asked == []
    assert all(p.description_status == "available" for p in final)


class _Refusing:
    async def get_json(
        self,
        url: str,
        source: str = "",
        company_slug: str = "",
        params: dict[str, str] | None = None,
        allow_plain_text: bool = False,
        use_conditional: bool = False,
    ) -> Any:
        raise BotCheckError("description", "w", "bot check")


@pytest.mark.asyncio
async def test_a_recent_description_is_not_fetched_again() -> None:
    first, client = _Details(), _Details()
    attempts: dict[str, dict[str, Any]] = {}
    known, _ = await collect_descriptions([_workday("a")], {}, first, state=attempts, now=NOW)
    part = _collection(_workday("a"))
    await describe_workday(part, {"a": known[0]}, attempts, client, "2026-12-23T18:00:00Z")
    assert client.asked == [] and part.descriptions == {} and part.description_attempts == {}


def test_a_late_failure_does_not_replace_a_newer_description() -> None:
    newer = {"status": "available", "last_attempt_at": NOW}
    attempts = {"a": dict(newer)}
    part = _collection()
    part.description_attempts = {"a": {"status": "failed", "last_attempt_at": "2026-12-22T09:00Z"}}
    posting = _workday("a", description_text="kept")
    assert apply_descriptions([posting], part, attempts) == ([posting], set())
    assert attempts == {"a": newer}


@pytest.mark.asyncio
async def test_a_site_that_showed_a_bot_check_is_left_alone_for_the_run() -> None:
    challenge = httpx.Response(403, headers={"cf-mitigated": "challenge"}, content=b"<html>")
    transport = MockTransport([challenge, json_response({"ok": True})])
    client = await make_mock_client(transport)
    with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
        with pytest.raises(BotCheckError):
            await client.get_json("https://a.wd1.myworkdayjobs.com/1")
        with pytest.raises(RateLimitedError):
            await client.get_json("https://a.wd1.myworkdayjobs.com/2")
        assert await client.get_json("https://b.wd1.myworkdayjobs.com/1") == {"ok": True}
    assert len(transport.requests) == 2
    await client.close()


def _jobs(count: int) -> list[Posting]:
    return [
        make_posting(
            pid=f"greenhouse:alpha:{i}",
            company_slug="alpha",
            title=f"Software Intern, Team {i}",
            source_job_id=str(i),
        )
        for i in range(1, count + 1)
    ]


@pytest.mark.asyncio
async def test_a_steady_drop_is_accepted_when_collecting_and_merging_are_separate(
    tmp_path: Path,
) -> None:
    """The merge starts minutes after the collector; both are still the same run."""
    registry, data = tmp_path / "companies.yaml", tmp_path / "data"
    data.mkdir()
    _write_registry(
        registry, [make_company(slug="alpha", source_type="greenhouse", board_token="alpha")]
    )
    start = datetime(2026, 12, 17, 12, 0, tzinfo=UTC)

    async def run(hour: int, count: int) -> int:
        at = start + timedelta(hours=hour)
        with patch("poller.main.get_adapter", return_value=_FakeAdapter(_jobs(count))):
            part = await run_collector(
                "greenhouse", tmp_path / "g.json", data_dir=data, registry_path=registry, now=at
            )
            await run_pipeline(
                dry_run=True,
                registry_path=registry,
                data_dir=data,
                now=at + timedelta(minutes=6),
                description_enrichment=False,
                collections=[part],
            )
        return sum(p.closed_at is None for p in load_feed(data / "feed.json").values())

    assert await run(0, 44) == 44
    seen = [await run(hour, 16) for hour in range(1, DROP_CONFIRM_RUNS + 3)]
    assert seen[0] == 44  # one odd answer closes nothing
    # A job also has to be missing for a while before it closes, so allow for both waits.
    health = load_state(data / "state.json").sources["greenhouse:alpha"]
    assert health.healthy and health.last_complete_count == 16
    assert seen[-1] == 16


def test_only_a_readable_file_of_the_right_family_is_accepted(tmp_path: Path) -> None:
    path = tmp_path / "workday.json"
    _collection(_workday("a")).save(path)
    assert check(path, "workday") is None
    assert check(path, "ashby") is not None
    wrong = _collection()
    wrong.results[0].key = "greenhouse:w"
    wrong.save(path)
    assert check(path, "workday") is not None
    path.write_text('{"format": 1')
    assert check(path, "workday") is not None


FAKE_GH = """#!/usr/bin/env bash
echo "$*" >> "$LOG"
case "$*" in
  *releases/tags*) printf '%s' "$FOUND" ;;
  *DELETE*) ;;
  *releases/assets/*) cat "$FILE" ;;
esac
"""


@pytest.mark.parametrize(
    ("found", "broken", "merged"),
    [("", False, False), ("42 600", False, True), ("42 99999", False, False),
     ("42 600", True, False)],
)
def test_the_merge_job_takes_a_usable_file_once(
    tmp_path: Path, found: str, broken: bool, merged: bool
) -> None:
    source = tmp_path / "w.json"
    _collection(_workday("a")).save(source)
    packed = tmp_path / "w.gz"
    packed.write_bytes(b"not gzip" if broken else gzip.compress(source.read_bytes()))
    tools = tmp_path / "bin"
    tools.mkdir()
    (tools / "gh").write_text(FAKE_GH)
    (tools / "uv").write_text(f'#!/usr/bin/env bash\nshift 2\nPYTHONPATH={ROOT} {_python()} "$@"\n')
    for tool in tools.iterdir():
        tool.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{tools}:{os.environ['PATH']}",
        "FOUND": found,
        "FILE": str(packed),
        "LOG": str(tmp_path / "log"),
        "GH_REPO": "o/r",
    }
    script = str(ROOT / ".github/scripts/mac-collection.sh")
    for step in ("fetch", "done"):
        subprocess.run(["bash", script, step], cwd=tmp_path, env=env, check=True)
        if step == "fetch":
            assert (tmp_path / "mac/workday.json").exists() is merged
    deleted = "DELETE repos/o/r/releases/assets/42" in (tmp_path / "log").read_text()
    assert deleted is bool(found)


def _python() -> str:
    import sys

    return sys.executable


def test_the_workflow_clears_the_file_only_after_saving() -> None:
    workflow = yaml.safe_load((ROOT / ".github/workflows/poll.yml").read_text())
    names = [step.get("name") for step in workflow["jobs"]["merge"]["steps"]]
    order = [
        "Restore collector store",
        "Pick up Workday from the Mac collector",
        "Merge, filter and describe",
        "Save collector store",
        "Clear the merged Workday collection",
    ]
    assert [n for n in names if n in order] == order


class _Board:
    """A Workday board served page by page."""

    def __init__(self, rows: list[dict[str, Any]], total: int | None = None) -> None:
        self.rows, self.total = rows, len(rows) if total is None else total

    async def post_json(self, url: str, json_body: dict[str, Any], **_: Any) -> dict[str, Any]:
        start = json_body["offset"]
        return {"total": self.total, "jobPostings": self.rows[start : start + 20]}

    async def get_json(self, url: str, **_: Any) -> dict[str, Any]:
        info = {"location": "Penang", "country": {"descriptor": "Malaysia"}}
        return {"jobPostingInfo": info}


def _rows(count: int) -> list[dict[str, Any]]:
    return [
        {"title": f"Engineer {i}", "externalPath": f"/job/x/J_{i}", "locationsText": "Austin, TX"}
        for i in range(count)
    ]


ABROAD = {"title": "Intern", "externalPath": "/job/x/J_my", "locationsText": "2 Locations"}
NO_LINK: dict[str, Any] = {"bulletFields": ["2027589"]}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("rows", "total", "listed", "complete"),
    [
        ([*_rows(25), ABROAD], None, 26, True),  # one intern role abroad
        ([*_rows(25), NO_LINK], None, 25, True),  # one row nobody can open
        ([*_rows(25), *({**NO_LINK, "n": i} for i in range(9))], None, 25, False),
        (_rows(632), 633, 632, True),  # the count runs one ahead of the list
        (_rows(600), 633, 600, False),
        (_rows(24), 25, 24, False),  # on a small board one job matters
    ],
)
async def test_one_odd_row_does_not_make_a_board_incomplete(
    rows: list[dict[str, Any]], total: int | None, listed: int, complete: bool
) -> None:
    company = make_company(source_type="workday", board_token="w.wd1.myworkdayjobs.com/site")
    adapter = WorkdayAdapter()
    with patch("poller.sources.workday.asyncio.sleep", new_callable=AsyncMock):
        found = await adapter.fetch(
            _Board(rows, total),  # type: ignore[arg-type]
            company,
            company.sources[0],
        )
    assert len(found) == listed
    assert adapter.potentially_truncated is not complete


@pytest.mark.asyncio
async def test_the_boards_waiting_longest_go_first(tmp_path: Path) -> None:
    order: list[str] = []

    async def poll(client: Any, company: Any, *_: Any, **__: Any) -> Any:
        order.append(company.slug)
        return f"workday:{company.slug}", [], SourceHealth(healthy=True), 0.0

    companies = [
        make_company(slug=slug, source_type="workday", board_token=f"{slug}.wd1.x.com/s")
        for slug in ("today", "never", "yesterday")
    ]
    state = RunState()
    state.sources = {
        "workday:today": SourceHealth(last_polled_at="2026-12-22T09:00:00Z"),
        "workday:yesterday": SourceHealth(last_polled_at="2026-12-21T09:00:00Z"),
    }
    with patch("poller.main._poll_source", side_effect=poll):
        await collect(
            companies,
            state,
            [(c, c.sources[0]) for c in companies],
            NOW,
            approved=set(),
            include_simplify=False,
            skip_registry_candidates=True,
            data_dir=tmp_path,
        )
    assert order == ["never", "yesterday", "today"]
