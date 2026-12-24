"""Build the static site clients sync from: manifest, snapshot, deltas, description packs.

Layout of the output directory (deployed to GitHub Pages as-is)::

    manifest.json              small, always fetched first; the only mutable name
    snapshot/<sha256>.json     every open listing, newest first, in chunks
    deltas/<sha256>.json       what changed in one version: added, updated, closed
    details/<bucket>-<sha>.json  description packs, fetched lazily
    details/index-<sha>.json   which pack holds each description bucket
    companies/<sha256>.json    company display names and typical opening months
    logos/index-<sha>.json     which picture each company uses, by normalized name
    logos/<sha16>.webp         the pictures, named by the start of their own hash

Every file except the manifest is named by the SHA-256 of its bytes, so it never
changes once published and caches forever.

How a client syncs::

    fetch manifest.json
    epoch differs from mine, or I have nothing  -> load the snapshot
    my version == manifest version               -> done
    deltas cover every version after mine        -> apply them in order, in one transaction
    otherwise (too far behind)                   -> load the snapshot

A listing row is the posting without its description text and without
``last_seen_at``. The description is referenced by ``description_sha256``: its
pack is ``details index[sha[:2]]``. Keeping the pack location out of the row
means one new description doesn't turn every row in its bucket into an update.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from poller.canonical import CanonicalStore
from poller.description_packs import read_description_pack, write_description_packs
from poller.highlights import published as published_highlights
from poller.store import load_feed
from poller.store_roles import fold_store_roles

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from poller.models import Company, Posting

FORMAT_VERSION = 1
DELTA_RETENTION = timedelta(days=7)
# A small first chunk lets a fresh install show the newest jobs almost at once.
FIRST_CHUNK_SIZE = 250
CHUNK_SIZE = 2000
# Static pages published alongside the feed when present in the data directory.
PASSTHROUGH_FILES = ("index.html", "health.json")
# The reviewed logo set lives with the app, which ships it; the feed carries the same one.
LOGO_INDEX = Path("app/src/logos/index.json")
LOGO_DIR = Path("app/public/logos")


@dataclass(frozen=True)
class PublishResult:
    version: int
    changed: bool
    added: int
    updated: int
    closed: int
    count: int
    chunks: int
    deltas: int


def _encode(data: Any) -> bytes:
    return (json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def _sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def _timestamp(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def published_description(text: str) -> str:
    """Text as clients receive it. U+FEFF (a byte-order mark left over from source
    pages) is invisible, and some storage layers silently drop it, which would
    make a client's stored copy disagree with the published hash."""
    return text.replace("\ufeff", "")


def listing_row(posting: Posting) -> dict[str, Any]:
    row = posting.to_dict()
    text = row.pop("description_text", "")
    # Refreshed on every successful observation; not a change clients care about.
    row.pop("last_seen_at", None)
    if "highlights" in row:
        shown = published_highlights(row.pop("highlights"))
        if shown:
            row["highlights"] = shown
    if text:
        row["description_sha256"] = _sha256(text.encode("utf-8"))
    return row


def row_hash(row: Mapping[str, Any]) -> str:
    return _sha256(json.dumps(row, ensure_ascii=False, sort_keys=True).encode("utf-8"))


def _newest_first(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        rows,
        key=lambda r: (str(r.get("posted_at") or r.get("first_seen_at") or ""), str(r["id"])),
        reverse=True,
    )


def _chunks(rows: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    if not rows:
        return [[]]
    chunks = [rows[:FIRST_CHUNK_SIZE]]
    for start in range(FIRST_CHUNK_SIZE, len(rows), CHUNK_SIZE):
        chunks.append(rows[start : start + CHUNK_SIZE])
    return chunks


def _write_addressed(
    out_dir: Path, folder: str, payload: bytes, *, prefix: str = ""
) -> dict[str, str]:
    digest = _sha256(payload)
    relative = f"{folder}/{prefix}{digest}.json"
    path = out_dir / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    return {"path": relative, "sha256": digest}


def _write_logos(out_dir: Path, root: Path) -> dict[str, str] | None:
    """Publish the app's logo set, so companies added later reach installed copies too."""
    index_path = root / LOGO_INDEX
    if not index_path.is_file():
        return None
    index: dict[str, str] = json.loads(index_path.read_bytes())
    (out_dir / "logos").mkdir(parents=True, exist_ok=True)
    published: dict[str, str] = {}
    for key, name in sorted(index.items()):
        source = root / LOGO_DIR / f"{name}.webp"
        if source.is_file() and _sha256(source.read_bytes()).startswith(name):
            shutil.copyfile(source, out_dir / "logos" / source.name)
            published[key] = name
    return _write_addressed(out_dir, "logos", _encode(published), prefix="index-")


def publish_site(
    postings: Mapping[str, Posting],
    store: CanonicalStore,
    out_dir: Path,
    *,
    now: datetime,
    companies: Iterable[Company] | None = None,
    passthrough_dir: Path | None = None,
    logo_root: Path | None = None,
) -> PublishResult:
    """Advance the published version if listings changed, then write the whole site.

    ``out_dir`` should be empty: Pages replaces the entire site on each deploy,
    so everything clients may still need (recent deltas) is rewritten every run.
    """
    now_str = _timestamp(now)
    active = {
        pid: replace(p, description_text=published_description(p.description_text))
        for pid, p in postings.items()
        if p.closed_at is None
    }
    active = fold_store_roles(active)
    rows = {pid: listing_row(p) for pid, p in active.items()}
    hashes = {pid: row_hash(row) for pid, row in rows.items()}

    previous = store.published_hashes()
    added = sorted(hashes.keys() - previous.keys())
    closed = sorted(previous.keys() - hashes.keys())
    updated = sorted(pid for pid in hashes.keys() & previous.keys() if hashes[pid] != previous[pid])

    version = store.version
    changed = bool(added or updated or closed) or version == 0
    if changed:
        version += 1
        if version > 1:
            # Version 1 is the first snapshot; there is nothing to change from.
            delta = {
                "format": FORMAT_VERSION,
                "version": version,
                "previous": version - 1,
                "created_at": now_str,
                "added": [rows[pid] for pid in added],
                "updated": [rows[pid] for pid in updated],
                "closed": closed,
            }
            store.add_delta(version, now_str, _encode(delta))
        store.replace_published(hashes)
        store.set_meta("version", str(version))
        store.set_meta("version_at", now_str)
    store.prune_deltas(_timestamp(now - DELTA_RETENTION))
    store.commit()

    out_dir.mkdir(parents=True, exist_ok=True)

    # Description packs first: rows refer to them by content hash.
    references = write_description_packs(out_dir, active)
    buckets = {ref["sha256"][:2]: ref["pack"] for ref in references.values()}
    details_index = _write_addressed(
        out_dir,
        "details",
        _encode({"format": FORMAT_VERSION, "packs": dict(sorted(buckets.items()))}),
        prefix="index-",
    )

    chunk_entries = []
    for chunk in _chunks(_newest_first(rows.values())):
        entry = _write_addressed(out_dir, "snapshot", _encode({"rows": chunk}))
        chunk_entries.append({**entry, "count": len(chunk)})

    delta_entries = []
    for delta_version, _created_at, body in store.deltas():
        content = json.loads(body)
        entry = _write_addressed(out_dir, "deltas", body)
        delta_entries.append(
            {
                "version": delta_version,
                "previous": content["previous"],
                **entry,
                "added": len(content["added"]),
                "updated": len(content["updated"]),
                "closed": len(content["closed"]),
            }
        )

    manifest: dict[str, Any] = {
        "format": FORMAT_VERSION,
        "epoch": store.epoch,
        "version": version,
        "version_at": store.get_meta("version_at") or now_str,
        "generated_at": now_str,
        "count": len(rows),
        "snapshot": {"version": version, "chunks": chunk_entries},
        "deltas": delta_entries,
        "details": details_index,
    }
    if companies is not None:
        meta = {c.slug: {"name": c.name, "typical_open": c.typical_open} for c in companies}
        manifest["companies"] = {
            **_write_addressed(out_dir, "companies", _encode(dict(sorted(meta.items())))),
            "count": len(meta),
        }
    if logo_root is not None and (logos := _write_logos(out_dir, logo_root)):
        manifest["logos"] = logos
    (out_dir / "manifest.json").write_bytes(_encode(manifest))

    if passthrough_dir is not None:
        for name in PASSTHROUGH_FILES:
            source = passthrough_dir / name
            if source.is_file():
                shutil.copyfile(source, out_dir / name)

    return PublishResult(
        version=version,
        changed=changed,
        added=len(added),
        updated=len(updated),
        closed=len(closed),
        count=len(rows),
        chunks=len(chunk_entries),
        deltas=len(delta_entries),
    )


def _read_verified(out_dir: Path, entry: Mapping[str, Any]) -> Any:
    payload = (out_dir / str(entry["path"])).read_bytes()
    if _sha256(payload) != entry["sha256"]:
        raise ValueError(f"checksum mismatch: {entry['path']}")
    return json.loads(payload)


def verify_site(out_dir: Path) -> dict[str, int]:
    """Check the site the way a client would before it is deployed."""
    manifest = json.loads((out_dir / "manifest.json").read_bytes())
    if manifest.get("format") != FORMAT_VERSION:
        raise ValueError("unsupported manifest format")
    version = manifest["version"]
    if manifest["snapshot"]["version"] != version:
        raise ValueError("snapshot does not match the manifest version")

    seen: set[str] = set()
    rows: list[dict[str, Any]] = []
    for entry in manifest["snapshot"]["chunks"]:
        chunk = _read_verified(out_dir, entry)["rows"]
        if len(chunk) != entry["count"]:
            raise ValueError("snapshot chunk count mismatch")
        for row in chunk:
            if row["id"] in seen:
                raise ValueError(f"duplicate listing {row['id']}")
            seen.add(row["id"])
        rows.extend(chunk)
    if len(rows) != manifest["count"]:
        raise ValueError("snapshot total differs from manifest count")

    expected = version
    for entry in reversed(manifest["deltas"]):
        if entry["version"] != expected or entry["previous"] != expected - 1:
            raise ValueError("delta chain is not contiguous up to the manifest version")
        delta = _read_verified(out_dir, entry)
        if delta["version"] != entry["version"]:
            raise ValueError("delta version differs from manifest")
        expected -= 1

    packs = _read_verified(out_dir, manifest["details"])["packs"]
    cache: dict[tuple[str, str], dict[str, Any]] = {}
    documents = 0
    for row in rows:
        digest = row.get("description_sha256")
        if not digest:
            continue
        pack = packs.get(digest[:2])
        if pack is None:
            raise ValueError(f"no description pack for {row['id']}")
        pack_sha = pack.rsplit("-", 1)[1].removesuffix(".json")
        ref = {"sha256": digest, "pack": pack, "pack_sha256": pack_sha}
        read_description_pack(out_dir, ref, cache=cache)
        documents += 1

    if "companies" in manifest:
        _read_verified(out_dir, manifest["companies"])
    if "logos" in manifest:
        for name in _read_verified(out_dir, manifest["logos"]).values():
            if not (out_dir / "logos" / f"{name}.webp").is_file():
                raise ValueError(f"missing logo {name}")

    return {
        "version": version,
        "listings": len(rows),
        "chunks": len(manifest["snapshot"]["chunks"]),
        "deltas": len(manifest["deltas"]),
        "documents": documents,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish the feed as manifest + snapshot + deltas")
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--registry", type=Path)
    args = parser.parse_args()

    from poller.boards import load_boards

    if args.out.exists() and any(args.out.iterdir()):
        raise SystemExit(f"{args.out} must be empty")
    postings = load_feed(args.data_dir / "feed.json")
    with CanonicalStore(args.db) as store:
        result = publish_site(
            postings,
            store,
            args.out,
            now=datetime.now(UTC),
            companies=load_boards(args.registry, args.data_dir),
            passthrough_dir=args.data_dir,
            logo_root=Path(__file__).resolve().parent.parent,
        )
    report = verify_site(args.out)
    print(json.dumps({"publish": result.__dict__, "verified": report}, sort_keys=True))


if __name__ == "__main__":
    main()
