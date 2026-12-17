from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest

from poller import publish
from poller.canonical import CanonicalStore, capture, restore
from poller.models import Company, Posting
from poller.publish import listing_row, publish_site, verify_site

if TYPE_CHECKING:
    from pathlib import Path

T0 = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)


def posting(
    pid: str, *, posted: str = "2026-12-01", description: str = "", **changes: Any
) -> Posting:
    base = Posting(
        id=pid,
        company="Example",
        company_slug="example",
        title=f"Software Engineer Intern {pid}",
        location="New York, NY",
        locations=["New York, NY"],
        url=f"https://example.com/jobs/{pid}",
        source="greenhouse",
        source_job_id=pid,
        ats="greenhouse",
        posted_at=posted,
        first_seen_at="2026-12-01T00:00:00Z",
        last_seen_at="2026-12-01T00:00:00Z",
        description_text=description,
        description_status="available" if description else None,
    )
    return replace(base, **changes)


def feed(*items: Posting) -> dict[str, Posting]:
    return {p.id: p for p in items}


def run(
    store: CanonicalStore, out: Path, postings: dict[str, Posting], now: datetime = T0
) -> publish.PublishResult:
    return publish_site(postings, store, out, now=now)


def manifest(out: Path) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    return data


def read(out: Path, entry: dict[str, Any]) -> Any:
    return json.loads((out / entry["path"]).read_text(encoding="utf-8"))


def snapshot_ids(out: Path) -> list[str]:
    chunks = manifest(out)["snapshot"]["chunks"]
    return [row["id"] for chunk in chunks for row in read(out, chunk)["rows"]]


@pytest.fixture
def store(tmp_path: Path) -> CanonicalStore:
    return CanonicalStore(tmp_path / "nightjar.db")


def test_first_publish_is_snapshot_only(store: CanonicalStore, tmp_path: Path) -> None:
    result = run(store, tmp_path / "v1", feed(posting("a"), posting("b")))
    assert (result.version, result.changed, result.deltas) == (1, True, 0)
    m = manifest(tmp_path / "v1")
    assert m["version"] == 1 and m["count"] == 2 and m["deltas"] == []
    assert m["epoch"] == store.epoch
    assert verify_site(tmp_path / "v1")["listings"] == 2


def test_changes_produce_one_delta_with_added_updated_closed(
    store: CanonicalStore, tmp_path: Path
) -> None:
    run(store, tmp_path / "v1", feed(posting("a"), posting("b"), posting("c")))
    later = T0 + timedelta(minutes=30)
    result = run(
        store,
        tmp_path / "v2",
        feed(posting("a"), posting("b", title="Data Intern"), posting("d")),
        later,
    )
    assert (result.version, result.added, result.updated, result.closed) == (2, 1, 1, 1)
    m = manifest(tmp_path / "v2")
    [entry] = m["deltas"]
    assert (entry["version"], entry["previous"]) == (2, 1)
    delta = read(tmp_path / "v2", entry)
    assert [r["id"] for r in delta["added"]] == ["d"]
    assert [r["id"] for r in delta["updated"]] == ["b"]
    assert delta["updated"][0]["title"] == "Data Intern"
    assert delta["closed"] == ["c"]
    verify_site(tmp_path / "v2")


def test_closed_postings_leave_the_snapshot(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a"), posting("b")))
    run(store, tmp_path / "v2", feed(posting("a"), posting("b", closed_at="2026-12-16T12:30:00Z")))
    assert snapshot_ids(tmp_path / "v2") == ["a"]
    assert read(tmp_path / "v2", manifest(tmp_path / "v2")["deltas"][0])["closed"] == ["b"]


def test_no_changes_keeps_the_version(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a")))
    result = run(store, tmp_path / "again", feed(posting("a")))
    assert (result.version, result.changed) == (1, False)
    assert manifest(tmp_path / "again")["version"] == 1


def test_last_seen_refresh_is_not_an_update(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a")))
    seen_again = posting("a", last_seen_at="2026-12-16T12:30:00Z")
    assert not run(store, tmp_path / "v2", feed(seen_again)).changed
    assert "last_seen_at" not in listing_row(seen_again)


def test_new_description_in_same_bucket_does_not_touch_neighbours(
    store: CanonicalStore, tmp_path: Path
) -> None:
    # Pack files are shared by many descriptions; rows must not embed pack names.
    import hashlib

    def bucket(text: str) -> str:
        return hashlib.sha256(text.encode()).hexdigest()[:2]

    first = posting("a", description="Build things.")
    neighbour_text = next(
        f"Doc {n}" for n in range(10_000) if bucket(f"Doc {n}") == bucket("Build things.")
    )
    run(store, tmp_path / "v1", feed(first))
    before = manifest(tmp_path / "v1")
    run(store, tmp_path / "v2", feed(first, posting("b", description=neighbour_text)))
    after = manifest(tmp_path / "v2")
    # Same bucket, so the pack file itself was rewritten...
    assert read(tmp_path / "v1", before["details"]) != read(tmp_path / "v2", after["details"])
    # ...yet the existing row is untouched: only the new posting is in the delta.
    [delta] = after["deltas"]
    content = read(tmp_path / "v2", delta)
    assert [r["id"] for r in content["added"]] == ["b"] and content["updated"] == []
    verify_site(tmp_path / "v2")


def test_descriptions_resolve_through_the_details_index(
    store: CanonicalStore, tmp_path: Path
) -> None:
    run(store, tmp_path / "v1", feed(posting("a", description="Responsibilities\nShip it.")))
    out = tmp_path / "v1"
    [row] = read(out, manifest(out)["snapshot"]["chunks"][0])["rows"]
    assert "description_text" not in row
    packs = read(out, manifest(out)["details"])["packs"]
    pack = json.loads((out / packs[row["description_sha256"][:2]]).read_text(encoding="utf-8"))
    assert pack["documents"][row["description_sha256"]] == "Responsibilities\nShip it."
    assert verify_site(out)["documents"] == 1


def test_snapshot_is_newest_first_and_chunked(
    store: CanonicalStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(publish, "FIRST_CHUNK_SIZE", 2)
    monkeypatch.setattr(publish, "CHUNK_SIZE", 3)
    items = [posting(f"p{n}", posted=f"2026-12-{n + 1:02d}") for n in range(7)]
    run(store, tmp_path / "v1", feed(*items))
    chunks = manifest(tmp_path / "v1")["snapshot"]["chunks"]
    assert [c["count"] for c in chunks] == [2, 3, 2]
    assert snapshot_ids(tmp_path / "v1") == [f"p{n}" for n in reversed(range(7))]


def test_deltas_older_than_retention_are_dropped(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a")))
    run(store, tmp_path / "v2", feed(posting("a"), posting("b")))
    week_later = T0 + timedelta(days=8)
    result = run(store, tmp_path / "v3", feed(posting("a"), posting("b"), posting("c")), week_later)
    m = manifest(tmp_path / "v3")
    assert result.version == 3
    assert [d["version"] for d in m["deltas"]] == [3]
    verify_site(tmp_path / "v3")


def test_every_file_except_the_manifest_is_content_addressed(
    store: CanonicalStore, tmp_path: Path
) -> None:
    companies = [Company(slug="example", name="Example", tags=[], sources=[], typical_open="Aug")]
    out = tmp_path / "v1"
    publish_site(
        feed(posting("a", description="text")), store, out, now=T0, companies=companies
    )
    m = manifest(out)
    assert read(out, m["companies"]) == {"example": {"name": "Example", "typical_open": "Aug"}}
    import hashlib

    for path in out.rglob("*.json"):
        if path.name == "manifest.json":
            continue
        digest = path.name.removesuffix(".json").split("-")[-1]
        assert hashlib.sha256(path.read_bytes()).hexdigest() == digest, path


def test_verify_site_rejects_tampering(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a")))
    run(store, tmp_path / "v2", feed(posting("a"), posting("b")))
    out = tmp_path / "v2"
    chunk = out / manifest(out)["snapshot"]["chunks"][0]["path"]
    chunk.write_text('{"rows":[]}\n', encoding="utf-8")
    with pytest.raises(ValueError, match="checksum"):
        verify_site(out)


def test_store_round_trips_working_files_and_survives_reopen(tmp_path: Path) -> None:
    db = tmp_path / "nightjar.db"
    work = tmp_path / "work"
    work.mkdir()
    (work / "feed.json").write_text('{"postings":{}}\n', encoding="utf-8")
    (work / "state.json").write_text('{"run_count": 7}\n', encoding="utf-8")
    assert capture(db, work) == ["feed.json", "state.json"]

    fresh = tmp_path / "fresh"
    assert restore(db, fresh) == ["feed.json", "state.json"]
    assert (fresh / "state.json").read_text(encoding="utf-8") == '{"run_count": 7}\n'

    with CanonicalStore(db) as first:
        epoch = first.epoch
    with CanonicalStore(db) as again:
        assert again.epoch == epoch


def test_restore_without_a_store_leaves_the_checkout_alone(tmp_path: Path) -> None:
    work = tmp_path / "data"
    work.mkdir()
    (work / "feed.json").write_text("committed\n", encoding="utf-8")
    assert restore(tmp_path / "missing.db", work) == []
    assert (work / "feed.json").read_text(encoding="utf-8") == "committed\n"
    assert not (tmp_path / "missing.db").exists()


def test_a_new_store_gets_a_new_epoch(tmp_path: Path) -> None:
    with CanonicalStore(tmp_path / "one.db") as one, CanonicalStore(tmp_path / "two.db") as two:
        assert one.epoch != two.epoch


def test_byte_order_marks_never_reach_clients(store: CanonicalStore, tmp_path: Path) -> None:
    run(store, tmp_path / "v1", feed(posting("a", description="﻿Why us?\n\nWe﻿ build.")))
    out = tmp_path / "v1"
    [row] = read(out, manifest(out)["snapshot"]["chunks"][0])["rows"]
    packs = read(out, manifest(out)["details"])["packs"]
    pack = json.loads((out / packs[row["description_sha256"][:2]]).read_text(encoding="utf-8"))
    assert pack["documents"][row["description_sha256"]] == "Why us?\n\nWe build."
    verify_site(out)
