"""Discovered boards: auto-added, polled by tier, retired when gone, revived by discovery."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from poller.boards import (
    QUIET_PER_RUN,
    active_board_keys,
    discovered_companies,
    load_boards,
    retire_gone_boards,
)
from poller.collection import select_tasks
from poller.discovery.catalog import load_catalog, save_catalog
from poller.discovery.models import BoardCandidate
from poller.models import Company, SourceConfig, SourceHealth
from poller.store import RunState
from poller.tools.health import build_health_report

if TYPE_CHECKING:
    from pathlib import Path

NOW = datetime(2026, 12, 18, 12, tzinfo=UTC)
STAMP = "2026-12-01T00:00:00Z"


def board(
    token: str,
    ats: str = "greenhouse",
    *,
    name: str | None = "Acme",
    status: str = "verified",
    first_seen: str = STAMP,
) -> BoardCandidate:
    return BoardCandidate(
        ats_type=ats,
        board_token=token,
        board_url=f"https://example.com/{token}",
        discovery_source="feed",
        first_seen=first_seen,
        last_seen=first_seen,
        verification_status=status,
        company_name=name,
    )


def listed(slug: str, ats: str, token: str) -> Company:
    return Company(slug=slug, name=slug.title(), tags=["x"], sources=[SourceConfig(ats, token)])


def hours_ago(hours: float) -> str:
    return (NOW - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


class TestAutoAdd:
    def test_verified_named_cheap_boards_are_added(self) -> None:
        catalog = [
            board("acme"),
            board("beta", "ashby", name="Beta Labs"),
            board("gone", status="dead"),
            board("unnamed", name=None),
            board("big.wd1.myworkdayjobs.com/Careers", "workday"),
        ]
        companies = discovered_companies(catalog, [])
        assert [(c.slug, c.name, c.discovered) for c in companies] == [
            ("beta", "Beta Labs", True),
            ("acme", "Acme", True),
        ]

    def test_companies_yaml_wins_and_slugs_never_clash(self) -> None:
        registry = [listed("stripe", "greenhouse", "stripe"), listed("acme", "lever", "acme")]
        catalog = [board("Stripe"), board("acme"), board("acme", "ashby")]
        companies = discovered_companies(catalog, registry)
        # Stripe's board is hand-listed already; acme's slug is taken, so the
        # ATS goes on the end, and the second acme board gets its own.
        assert sorted(c.slug for c in companies) == ["acme-ashby", "acme-greenhouse"]

    def test_slug_comes_from_the_board_not_the_name(self) -> None:
        first = discovered_companies([board("acme", name="Acme")], [])
        renamed = discovered_companies([board("acme", name="Acme, Inc.")], [])
        assert first[0].slug == renamed[0].slug == "acme"

    def test_a_broken_catalog_never_stops_the_hand_listed_boards(self, tmp_path: Path) -> None:
        registry = tmp_path / "companies.yaml"
        registry.write_text(
            "- slug: acme\n  name: Acme\n  tags: [x]\n"
            "  sources:\n    - type: greenhouse\n      board_token: acme\n",
            encoding="utf-8",
        )
        (tmp_path / "discovered_boards.json").write_text("{not json", encoding="utf-8")
        assert [c.slug for c in load_boards(registry, tmp_path)] == ["acme"]


class TestTiers:
    def test_active_boards_every_run_quiet_ones_daily(self) -> None:
        companies = discovered_companies(
            [board("active"), board("quiet"), board("fresh"), board("stale")], []
        )
        sources = {
            "greenhouse:active": SourceHealth(last_polled_at=hours_ago(1)),
            "greenhouse:quiet": SourceHealth(last_polled_at=hours_ago(2)),
            "greenhouse:stale": SourceHealth(last_polled_at=hours_ago(21)),
        }
        selection = select_tasks(
            companies, sources, NOW, active_keys={"greenhouse:active"}
        )
        assert sorted(c.slug for c, _ in selection.due) == ["active", "fresh", "stale"]

    def test_quiet_and_new_boards_are_capped_per_run_stalest_first(self) -> None:
        catalog = [board(f"co{i:04d}") for i in range(QUIET_PER_RUN + 40)]
        companies = discovered_companies(catalog, [])
        sources = {"greenhouse:co0000": SourceHealth(last_polled_at=hours_ago(30))}
        selection = select_tasks(
            companies, sources, NOW, active_keys={"greenhouse:co0001"}
        )
        slugs = [c.slug for c, _ in selection.due]
        # The active board doesn't count toward the cap.
        assert len(slugs) == QUIET_PER_RUN + 1
        assert "co0001" in slugs
        # Never-polled boards go first; the one polled 30 hours ago waits.
        assert "co0000" not in slugs

    def test_hand_listed_boards_are_still_polled_every_run(self) -> None:
        registry = [listed("acme", "greenhouse", "acme")]
        sources = {"greenhouse:acme": SourceHealth(last_polled_at=hours_ago(1))}
        selection = select_tasks(registry, sources, NOW, active_keys=set())
        assert [c.slug for c, _ in selection.due] == ["acme"]

    def test_active_means_an_open_or_recently_closed_listing(self, tmp_path: Path) -> None:
        feed = tmp_path / "feed.json"
        feed.write_text(
            json.dumps(
                {
                    "postings": {
                        "1": {"source": "greenhouse", "company_slug": "open", "closed_at": None},
                        "2": {
                            "source": "ashby",
                            "company_slug": "recent",
                            "closed_at": hours_ago(24 * 10),
                        },
                        "3": {
                            "source": "lever",
                            "company_slug": "old",
                            "closed_at": hours_ago(24 * 60),
                        },
                    }
                }
            ),
            encoding="utf-8",
        )
        assert active_board_keys(feed, NOW) == {"greenhouse:open", "ashby:recent"}


class TestRetirement:
    def _setup(self, tmp_path: Path, *candidates: BoardCandidate) -> list[Company]:
        save_catalog(tmp_path / "discovered_boards.json", list(candidates))
        return discovered_companies(list(candidates), [])

    def test_a_board_gone_two_weeks_is_retired(self, tmp_path: Path) -> None:
        companies = self._setup(tmp_path, board("gone"), board("blip"), board("down"))
        sources = {
            "greenhouse:gone": SourceHealth(
                healthy=False, last_polled_at=hours_ago(24 * 15), error="HTTP 404: not found"
            ),
            "greenhouse:blip": SourceHealth(
                healthy=False, last_polled_at=hours_ago(24 * 2), error="HTTP 404: not found"
            ),
            "greenhouse:down": SourceHealth(
                healthy=False, last_polled_at=hours_ago(24 * 30), error="HTTP 500 after 3"
            ),
        }
        assert retire_gone_boards(tmp_path, companies, sources, NOW) == ["greenhouse:gone"]
        statuses = {
            c.board_token: c.verification_status
            for c in load_catalog(tmp_path / "discovered_boards.json")
        }
        # Only "not found" counts as gone; a server error is just a failure.
        assert statuses == {"gone": "dead", "blip": "verified", "down": "verified"}

    def test_a_board_that_never_worked_counts_from_when_it_was_found(
        self, tmp_path: Path
    ) -> None:
        companies = self._setup(
            tmp_path,
            board("old", first_seen=hours_ago(24 * 20)),
            board("new", first_seen=hours_ago(24 * 3)),
        )
        sources = {
            key: SourceHealth(healthy=False, error="HTTP 410: gone")
            for key in ("greenhouse:old", "greenhouse:new")
        }
        assert retire_gone_boards(tmp_path, companies, sources, NOW) == ["greenhouse:old"]

    def test_hand_listed_boards_are_never_retired(self, tmp_path: Path) -> None:
        save_catalog(tmp_path / "discovered_boards.json", [board("acme")])
        registry = [listed("acme", "greenhouse", "acme")]
        sources = {
            "greenhouse:acme": SourceHealth(
                healthy=False, last_polled_at=hours_ago(24 * 40), error="HTTP 404"
            )
        }
        assert retire_gone_boards(tmp_path, registry, sources, NOW) == []


class TestHealth:
    def test_boards_waiting_for_their_first_poll_are_pending_not_failing(self) -> None:
        fresh = hours_ago(1)
        state = RunState(
            last_run_at=fresh,
            sources={"greenhouse:acme": SourceHealth(healthy=True, last_polled_at=fresh)},
        )
        report = build_health_report(
            state, NOW, source_keys={"greenhouse:acme", "greenhouse:new1", "ashby:new2"}
        )
        assert report["healthy"]
        assert report["failing_sources"] == 0
        assert report["pending_sources"] == 2
