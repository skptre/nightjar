"""Open Workday jobs checked one by one, and how the merge closes the ones that are gone."""

from __future__ import annotations

import random
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from poller.diff import compute_diff
from poller.http import RateLimitedClient
from poller.store import RunState
from poller.tests.conftest import make_posting
from poller.workday_checks import gone_jobs, job_api_url, to_check

if TYPE_CHECKING:
    from pathlib import Path

    from poller.models import Posting

T1 = "2026-12-29T06:00:00Z"
T2 = "2026-12-29T07:00:00Z"
T3 = "2026-12-29T08:00:00Z"


def workday(pid: str, slug: str = "w", closed_at: str | None = None) -> Posting:
    posting = make_posting(pid=pid, company_slug=slug, source="workday", source_job_id=pid)
    url = f"https://{slug}.wd1.myworkdayjobs.com/en-US/Site/job/Austin/Intern_{pid}"
    return replace(posting, url=url, ats="workday", closed_at=closed_at)


def test_the_job_api_address_comes_from_the_public_one() -> None:
    assert job_api_url(
        "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/Intern_R1"
    ) == ("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/job/Austin-TX/Intern_R1")
    assert job_api_url("https://acme.wd5.myworkdayjobs.com/Careers/job/X/Intern_R1") == (
        "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/job/X/Intern_R1"
    )
    assert job_api_url("https://boards.greenhouse.io/acme/jobs/1") is None


def test_jobs_missing_once_come_first_then_others_at_random() -> None:
    feed = {p.id: p for p in [workday("a"), workday("b"), workday("c"), workday("d", slug="read")]}
    feed["closed"] = workday("closed", closed_at=T1)
    feed["gh"] = make_posting(pid="gh")
    picked = to_check(feed, {"workday:read"}, {"c"}, 10, random.Random(1))
    assert picked[0].id == "c"
    assert {p.id for p in picked} == {"a", "b", "c"}  # not the read board, closed or other jobs
    assert len(to_check(feed, set(), set(), 2)) == 2


@pytest.mark.asyncio
async def test_only_a_page_that_says_gone_counts() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("Intern_gone"):
            return httpx.Response(404, json={"errorCode": "S21"})
        if path.endswith("Intern_unposted"):
            return httpx.Response(
                200, json={"jobPostingInfo": {"title": "Intern", "posted": False}}
            )
        if path.endswith("Intern_busy"):
            return httpx.Response(503, json={})
        if "checked" in request.url.host:
            return httpx.Response(429, headers={"cf-mitigated": "challenge"}, content=b"<html>")
        return httpx.Response(200, json={"jobPostingInfo": {"title": "Intern", "posted": True}})

    client = RateLimitedClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    jobs = [
        workday("gone"),
        workday("unposted"),
        workday("busy"),
        workday("open"),
        workday("x1", slug="checked"),
        workday("x2", slug="checked"),
    ]
    with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
        gone = await gone_jobs(client, jobs)
    await client.close()
    assert gone == ["gone", "unposted"]


def test_a_gone_job_on_an_incomplete_board_closes_after_a_second_run() -> None:
    job = workday("a")
    feed = {job.id: job}
    state = RunState(active_ids={job.id})
    # Run 1: the board wasn't read whole, but the job's page said it is gone.
    feed, state, diff = compute_diff(
        [], feed, state, T1, complete_sources=set(), confirmed_gone={"a"}
    )
    assert feed["a"].closed_at is None and "a" in state.absent_ids and not diff.closed_ids
    # Run 2 without a new check: it waits, neither open nor closed.
    feed, state, diff = compute_diff([], feed, state, T2, complete_sources=set())
    assert feed["a"].closed_at is None and "a" in state.absent_ids
    # Run 3: gone again, so it closes.
    feed, state, diff = compute_diff(
        [], feed, state, T3, complete_sources=set(), confirmed_gone={"a"}
    )
    assert feed["a"].closed_at == T3 and "a" in diff.closed_ids


def test_a_job_seen_again_is_open_whatever_a_check_said() -> None:
    job = workday("a")
    feed, state, _ = compute_diff(
        [],
        {job.id: job},
        RunState(active_ids={job.id}),
        T1,
        complete_sources=set(),
        confirmed_gone={"a"},
    )
    feed, state, diff = compute_diff(
        [job], feed, state, T2, complete_sources=set(), confirmed_gone={"a"}
    )
    assert feed["a"].closed_at is None and "a" not in state.absent_ids


def test_without_a_check_an_incomplete_board_closes_nothing() -> None:
    job = workday("a")
    feed, state, _ = compute_diff(
        [], {job.id: job}, RunState(active_ids={job.id}), T1, complete_sources=set()
    )
    feed, state, diff = compute_diff([], feed, state, T2, complete_sources=set())
    assert feed["a"].closed_at is None and not diff.closed_ids


@pytest.mark.asyncio
async def test_the_merge_closes_a_checked_job_on_a_board_it_could_not_read_whole(
    tmp_path: Path,
) -> None:
    from poller.collection import Collection, SourceResult
    from poller.main import run_pipeline
    from poller.models import SourceHealth
    from poller.store import load_feed
    from poller.tests.conftest import make_company
    from poller.tests.test_pipeline import _FakeAdapter, _write_registry

    registry = tmp_path / "companies.yaml"
    _write_registry(
        registry,
        [make_company(slug="w", source_type="workday", board_token="w.wd1.myworkdayjobs.com/Site")],
    )
    data = tmp_path / "data"
    data.mkdir()
    jobs = [workday("a"), workday("b")]
    jobs = [
        replace(
            p, title="Software Engineering Intern", location="Austin, TX", locations=["Austin, TX"]
        )
        for p in jobs
    ]
    now = datetime(2026, 12, 29, 6, tzinfo=UTC)
    with patch("poller.main.get_adapter", return_value=_FakeAdapter(jobs)):
        await run_pipeline(
            dry_run=True,
            registry_path=registry,
            data_dir=data,
            now=now,
            description_enrichment=False,
        )
    ids = {p.source_job_id: p.id for p in load_feed(data / "feed.json").values()}

    def cut_short(gone: list[str]) -> Collection:
        health = SourceHealth(
            healthy=False, potentially_truncated=True, bootstrapped=True, error="Incomplete"
        )
        return Collection(
            results=[SourceResult("workday:w", [], health, 1.0)], families=["workday"], gone=gone
        )

    for hours, gone in ((1, [ids["a"]]), (2, [ids["a"]])):
        await run_pipeline(
            dry_run=True,
            registry_path=registry,
            data_dir=data,
            now=now + timedelta(hours=hours),
            description_enrichment=False,
            collections=[cut_short(gone)],
            skip_simplify=True,
        )
    feed = load_feed(data / "feed.json")
    assert feed[ids["a"]].closed_at is not None  # gone twice: closed
    assert feed[ids["b"]].closed_at is None  # never checked, board incomplete: kept open
