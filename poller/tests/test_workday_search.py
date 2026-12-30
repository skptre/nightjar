"""Search mode: a Workday board read by internship search, never closing a job a search missed."""

from __future__ import annotations

import json
import re
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from poller.http import RateLimitedClient
from poller.models import Company, SourceConfig, SourceHealth
from poller.sources.workday import (
    WORKDAY_MAX_LOOKUPS,
    WORKDAY_RESULT_CAP,
    WORKDAY_SEARCH_MIN_TOTAL,
    WORKDAY_SEARCH_TERMS,
    WorkdayAdapter,
)

HOST = "acme.wd5.myworkdayjobs.com"
SITE = "Careers"
BOARD = f"{HOST}/{SITE}"


def job(n: int, title: str) -> dict[str, Any]:
    return {
        "title": title,
        "externalPath": f"/job/Austin-TX/Job-{n}_R{n}",
        "locationsText": "Austin, TX",
        "bulletFields": [f"R{n}"],
    }


def url_of(n: int) -> str:
    return f"https://{HOST}/{SITE}/job/Austin-TX/Job-{n}_R{n}"


class FakeBoard:
    """A Workday board: listing, loose search (like Workday's), and job lookups."""

    def __init__(
        self,
        jobs: list[dict[str, Any]],
        *,
        posted: set[str] | None = None,
        lookup_status: int = 200,
        broad: str | None = None,
        us_only: int | None = None,
    ) -> None:
        self.jobs = jobs
        self.posted = posted or set()  # job ids still posted though no search finds them
        self.lookup_status = lookup_status
        self.broad = broad
        self.us_only = us_only  # internships in the US, when the broad word has a country filter
        self.searches: list[str] = []
        self.lookups: list[str] = []
        self.requests = 0

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests += 1
        path = request.url.path
        if request.method == "POST" and path.endswith("/jobs"):
            body = json.loads(request.content)
            text = body["searchText"].lower()
            if text:
                self.searches.append(text)
            us = body["appliedFacets"].get("locationCountry") == ["usa-id"]
            if text and text == self.broad and us and self.us_only is not None:
                interns = [job(20_000 + n, f"Data Intern {n}") for n in range(self.us_only)]
                page = interns[body["offset"] : body["offset"] + body["limit"]]
                return httpx.Response(200, json={"total": self.us_only, "jobPostings": page})
            if text and text == self.broad:
                # Internships all the way to the most Workday lists for one search.
                many = [
                    job(10_000 + n, f"Student Worker {n}") for n in range(WORKDAY_RESULT_CAP + 20)
                ]
                page = many[body["offset"] : body["offset"] + body["limit"]]
                facets: list[dict[str, Any]] = []
                if self.us_only is not None:
                    country = {
                        "facetParameter": "locationCountry",
                        "values": [
                            {"descriptor": "Canada", "id": "can-id", "count": 3000},
                            {"descriptor": "United States of America", "id": "usa-id", "count": 40},
                        ],
                    }
                    facets = [{"facetParameter": "locationMainGroup", "values": [country]}]
                total = WORKDAY_RESULT_CAP
                return httpx.Response(
                    200, json={"total": total, "jobPostings": page, "facets": facets}
                )
            # Workday's search is loose: a word matches inside longer ones ("intern", "internal").
            hits = [j for j in self.jobs if not text or text in j["title"].lower()]
            page = hits[body["offset"] : body["offset"] + body["limit"]]
            return httpx.Response(200, json={"total": len(hits), "jobPostings": page})
        match = re.search(r"/job/.+_(R\d+)$", path)
        if request.method == "GET" and match:
            self.lookups.append(match.group(1))
            if self.lookup_status != 200:
                return httpx.Response(self.lookup_status, json={"errorCode": "X"})
            n = match.group(1)[1:]
            if f"Job-{n}_R{n}" not in self.posted:
                return httpx.Response(404, json={"errorCode": "S21", "httpStatus": 404})
            return httpx.Response(
                200,
                json={
                    "jobPostingInfo": {
                        "title": "Engineering Program Participant",
                        "location": "Austin, TX",
                        "posted": True,
                        "jobReqId": f"R{n}",
                    }
                },
            )
        return httpx.Response(500)


def board_jobs(total: int = 300) -> list[dict[str, Any]]:
    out = [job(n, "Software Engineer") for n in range(total)]
    out[1] = job(1, "Software Engineering Intern")
    out[2] = job(2, "Finance Summer Analyst")
    out[3] = job(3, "Internal Audit Manager")  # matched by "intern", not a student role
    out[4] = job(4, "Engineering Program Participant")  # a student job no search word finds
    return out


async def read(
    board: FakeBoard, known: dict[str, str] | None = None
) -> tuple[WorkdayAdapter, list[Any]]:
    client = RateLimitedClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(board.handle))
    adapter = WorkdayAdapter()
    adapter.known_open = known or {}
    company = Company(
        slug="acme", name="Acme", tags=[], sources=[SourceConfig(type="workday", board_token=BOARD)]
    )
    with (
        patch("poller.sources.workday.asyncio.sleep", new_callable=AsyncMock),
        patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
    ):
        rows = await adapter.fetch(client, company, company.sources[0])
    await client.close()
    return adapter, rows


@pytest.fixture(autouse=True)
def _search_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NIGHTJAR_WORKDAY_FULL", "0")


@pytest.mark.asyncio
async def test_reads_only_what_the_search_finds_and_reports_the_board_total() -> None:
    board = FakeBoard(board_jobs())
    adapter, rows = await read(board)
    titles = {r.title for r in rows}
    assert {"Software Engineering Intern", "Finance Summer Analyst"} <= titles
    assert "Software Engineer" not in titles
    assert adapter.listed_count == 300
    assert not adapter.potentially_truncated
    assert board.searches == list(WORKDAY_SEARCH_TERMS)
    # A whole read would be 15 pages; the search takes a fraction of that.
    assert board.requests < 15


@pytest.mark.asyncio
async def test_an_open_job_no_search_found_is_kept_when_still_posted() -> None:
    board = FakeBoard(board_jobs(), posted={"Job-4_R4"})
    adapter, rows = await read(board, {"Job-4_R4": url_of(4)})
    kept = [r for r in rows if r.source_job_id == "Job-4_R4"]
    assert len(kept) == 1 and kept[0].title == "Engineering Program Participant"
    assert kept[0].url == url_of(4)
    assert board.lookups == ["R4"]
    assert not adapter.potentially_truncated


@pytest.mark.asyncio
async def test_an_open_job_that_is_gone_is_left_to_close_as_usual() -> None:
    board = FakeBoard(board_jobs())
    adapter, rows = await read(board, {"Job-4_R4": url_of(4)})
    assert all(r.source_job_id != "Job-4_R4" for r in rows)
    assert not adapter.potentially_truncated


@pytest.mark.asyncio
async def test_a_job_found_by_search_needs_no_lookup() -> None:
    board = FakeBoard(board_jobs())
    await read(board, {"Job-1_R1": url_of(1)})
    assert board.lookups == []


@pytest.mark.asyncio
async def test_a_lookup_that_fails_blocks_closures_on_the_board() -> None:
    board = FakeBoard(board_jobs(), lookup_status=500)
    adapter, _ = await read(board, {"Job-4_R4": url_of(4)})
    assert adapter.potentially_truncated


@pytest.mark.asyncio
async def test_only_this_boards_jobs_are_looked_up() -> None:
    board = FakeBoard(board_jobs())
    other = "https://acme.wd1.myworkdayjobs.com/Students/job/Austin-TX/Job-9_R9"
    await read(board, {"Job-9_R9": other, "Job-4_R4": url_of(4)})
    assert board.lookups == ["R4"]


@pytest.mark.asyncio
async def test_many_missing_jobs_at_once_mean_the_board_is_read_whole() -> None:
    board = FakeBoard(board_jobs())
    known = {f"Job-{n}_R{n}": url_of(n) for n in range(100, 100 + WORKDAY_MAX_LOOKUPS + 1)}
    adapter, rows = await read(board, known)
    assert len(rows) == 300
    assert board.lookups == []
    assert adapter.listed_count is None


@pytest.mark.asyncio
async def test_a_small_board_is_read_whole() -> None:
    board = FakeBoard(board_jobs(WORKDAY_SEARCH_MIN_TOTAL))
    adapter, rows = await read(board)
    assert len(rows) == WORKDAY_SEARCH_MIN_TOTAL
    assert board.searches == []


@pytest.mark.asyncio
async def test_a_search_word_that_matches_too_much_means_the_board_is_read_whole() -> None:
    board = FakeBoard(board_jobs(), broad="student")
    adapter, rows = await read(board)
    assert len(rows) == 300
    assert adapter.listed_count is None


@pytest.mark.asyncio
async def test_without_search_mode_the_board_is_read_whole(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NIGHTJAR_WORKDAY_FULL", "1")
    board = FakeBoard(board_jobs())
    _, rows = await read(board)
    assert len(rows) == 300
    assert board.searches == []


@pytest.mark.asyncio
async def test_the_drop_check_compares_the_board_total_not_the_search_results(
    tmp_path: Any,
) -> None:
    from poller.main import _poll_source

    board = FakeBoard(board_jobs())
    client = RateLimitedClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(board.handle))
    company = Company(
        slug="acme", name="Acme", tags=[], sources=[SourceConfig(type="workday", board_token=BOARD)]
    )
    before = SourceHealth(healthy=True, bootstrapped=True, last_complete_count=295)
    with (
        patch("poller.sources.workday.asyncio.sleep", new_callable=AsyncMock),
        patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
    ):
        _, postings, health, _ = await _poll_source(
            client, company, company.sources[0], "2026-12-29T08:00:00Z", before, known_open={}
        )
    await client.close()
    assert len(postings) < 10
    assert health.healthy and not health.potentially_truncated
    assert health.last_complete_count == 300


def test_the_run_knows_each_boards_open_jobs(tmp_path: Any) -> None:
    from poller.main import _open_workday_jobs

    feed = {
        "postings": {
            "a": {
                "id": "a",
                "company": "Acme",
                "company_slug": "acme",
                "title": "Intern",
                "location": "",
                "locations": [],
                "ats": "workday",
                "url": url_of(1),
                "source": "workday",
                "source_job_id": "Job-1_R1",
                "first_seen_at": "2026-12-01T00:00:00Z",
                "last_seen_at": "2026-12-01T00:00:00Z",
            },
            "b": {
                "id": "b",
                "company": "Acme",
                "company_slug": "acme",
                "title": "Intern",
                "location": "",
                "locations": [],
                "ats": "workday",
                "url": url_of(2),
                "source": "workday",
                "source_job_id": "Job-2_R2",
                "first_seen_at": "2026-12-01T00:00:00Z",
                "last_seen_at": "2026-12-01T00:00:00Z",
                "closed_at": "2026-12-10T00:00:00Z",
            },
            "c": {
                "id": "c",
                "company": "Beta",
                "company_slug": "beta",
                "title": "Intern",
                "location": "",
                "locations": [],
                "ats": "greenhouse",
                "url": "https://boards.greenhouse.io/beta/jobs/1",
                "source": "greenhouse",
                "source_job_id": "1",
                "first_seen_at": "2026-12-01T00:00:00Z",
                "last_seen_at": "2026-12-01T00:00:00Z",
            },
        }
    }
    (tmp_path / "feed.json").write_text(json.dumps(feed))
    assert _open_workday_jobs(tmp_path) == {"workday:acme": {"Job-1_R1": url_of(1)}}
    assert _open_workday_jobs(tmp_path / "nowhere") == {}


@pytest.mark.asyncio
async def test_a_loose_word_stops_once_its_internships_run_out() -> None:
    # Workday ranks by relevance: interns first, then the "International" jobs "intern" matches.
    jobs = [job(n, f"Software Intern {n}") for n in range(25)]
    jobs += [job(n, "International Sales Manager") for n in range(25, 625)]
    board = FakeBoard(jobs)
    adapter, rows = await read(board)
    assert {r.title for r in rows} >= {f"Software Intern {n}" for n in range(25)}
    # Reading every "intern" match would take 31 pages; it stops two pages after the last intern.
    assert board.requests < 15
    assert adapter.listed_count == 625


@pytest.mark.asyncio
async def test_a_word_with_too_many_internships_worldwide_is_read_for_the_us_alone() -> None:
    board = FakeBoard(board_jobs(), broad="student", us_only=40)
    adapter, rows = await read(board)
    assert sum(r.title.startswith("Data Intern") for r in rows) == 40
    assert adapter.listed_count == 300  # read by search, not whole


@pytest.mark.asyncio
async def test_a_board_with_many_open_jobs_looks_up_a_fifth_of_them_before_reading_whole() -> None:
    board = FakeBoard(board_jobs())
    # 300 open jobs known, 60 of them gone from the board: a fifth is 60, so they are looked up.
    known = {f"Job-{n}_R{n}": url_of(n) for n in range(100, 400)}
    board.jobs = board.jobs[:100] + [job(n, f"Store Intern {n}") for n in range(100, 340)]
    adapter, rows = await read(board, known)
    assert len(board.lookups) == 60
    assert adapter.listed_count == 340


@pytest.mark.asyncio
async def test_a_search_cut_short_still_reports_the_board_size() -> None:
    from poller.main import _poll_source

    class CutShort(FakeBoard):
        def handle(self, request: httpx.Request) -> httpx.Response:
            # A bot check partway through the third search word.
            if request.method == "POST" and len(self.searches) >= 3 and self.requests > 5:
                self.requests += 1
                return httpx.Response(429, headers={"cf-mitigated": "challenge"}, content=b"<html>")
            return super().handle(request)

    board = CutShort(board_jobs())
    client = RateLimitedClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(board.handle))
    company = Company(
        slug="acme", name="Acme", tags=[], sources=[SourceConfig(type="workday", board_token=BOARD)]
    )
    before = SourceHealth(healthy=True, bootstrapped=True, last_complete_count=300)
    with (
        patch("poller.sources.workday.asyncio.sleep", new_callable=AsyncMock),
        patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
    ):
        _, _, health, _ = await _poll_source(
            client, company, company.sources[0], "2026-12-29T08:00:00Z", before, known_open={}
        )
    await client.close()
    assert not health.healthy and health.potentially_truncated
    assert health.error == "Incomplete listing response; closures blocked"
    assert health.last_complete_count == 300
