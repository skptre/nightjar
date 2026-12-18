"""nightjar.db: the collector's canonical store, kept outside git between runs.

One SQLite file holds everything a run must remember:

- ``files``: the poller's working files (``feed.json``, ``state.json``, and
  discovery's ``discovered_boards.json`` and ``company_identities.json``). The
  pipeline still reads and writes these as files; ``restore`` puts them in the
  data directory before a run and ``capture`` takes them back afterwards.
- ``published``: a hash of every listing row clients currently have, so the
  publisher can tell what was added, updated or closed.
- ``deltas``: the recent change sets, so clients a few versions behind can catch
  up without downloading the whole snapshot.
- ``meta``: the published version, the store's epoch and similar scalars.

Between workflow runs the file lives as a GitHub Release asset, not in git.
"""

from __future__ import annotations

import argparse
import sqlite3
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Self

if TYPE_CHECKING:
    from types import TracebackType

SCHEMA_VERSION = 1
# Discovery's board catalog and company identities live here too, not in git.
WORK_FILES = (
    "feed.json",
    "state.json",
    "discovered_boards.json",
    "company_identities.json",
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS published (id TEXT PRIMARY KEY, row_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS deltas (
    version INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    body BLOB NOT NULL
);
"""


class CanonicalStore:
    """A thin, transactional wrapper around nightjar.db."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path)
        self._conn.executescript(_SCHEMA)
        schema = self.get_meta("schema_version")
        if schema is None:
            self.set_meta("schema_version", str(SCHEMA_VERSION))
        elif int(schema) != SCHEMA_VERSION:
            raise ValueError(f"unsupported nightjar.db schema version {schema}")
        if self.get_meta("epoch") is None:
            # A fresh store restarts version numbering; clients compare epochs
            # so they never mistake a new version 1 for the one they already have.
            self.set_meta("epoch", uuid.uuid4().hex)
        self._conn.commit()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if exc_type is None:
            self._conn.commit()
        else:
            self._conn.rollback()
        self._conn.close()

    def commit(self) -> None:
        self._conn.commit()

    # -- meta -------------------------------------------------------------

    def get_meta(self, key: str) -> str | None:
        row = self._conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return None if row is None else str(row[0])

    def set_meta(self, key: str, value: str) -> None:
        self._conn.execute(
            "INSERT INTO meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    @property
    def epoch(self) -> str:
        epoch = self.get_meta("epoch")
        if epoch is None:
            raise ValueError("nightjar.db has no epoch")
        return epoch

    @property
    def version(self) -> int:
        return int(self.get_meta("version") or 0)

    # -- working files ----------------------------------------------------

    def read_file(self, name: str) -> bytes | None:
        row = self._conn.execute("SELECT content FROM files WHERE name = ?", (name,)).fetchone()
        return None if row is None else bytes(row[0])

    def write_file(self, name: str, content: bytes) -> None:
        self._conn.execute(
            "INSERT INTO files (name, content) VALUES (?, ?) "
            "ON CONFLICT(name) DO UPDATE SET content = excluded.content",
            (name, content),
        )

    # -- published listings -----------------------------------------------

    def published_hashes(self) -> dict[str, str]:
        return dict(self._conn.execute("SELECT id, row_hash FROM published").fetchall())

    def replace_published(self, hashes: dict[str, str]) -> None:
        self._conn.execute("DELETE FROM published")
        self._conn.executemany(
            "INSERT INTO published (id, row_hash) VALUES (?, ?)", sorted(hashes.items())
        )

    # -- deltas -----------------------------------------------------------

    def add_delta(self, version: int, created_at: str, body: bytes) -> None:
        self._conn.execute(
            "INSERT INTO deltas (version, created_at, body) VALUES (?, ?, ?)",
            (version, created_at, body),
        )

    def deltas(self) -> list[tuple[int, str, bytes]]:
        rows = self._conn.execute(
            "SELECT version, created_at, body FROM deltas ORDER BY version"
        ).fetchall()
        return [(int(v), str(at), bytes(body)) for v, at, body in rows]

    def prune_deltas(self, created_before: str) -> int:
        cursor = self._conn.execute("DELETE FROM deltas WHERE created_at < ?", (created_before,))
        return cursor.rowcount


def restore(db_path: Path, data_dir: Path) -> list[str]:
    """Write the stored working files into ``data_dir``; a missing store is a no-op.

    On the very first run there is no store yet, so the pipeline starts from
    whatever ``data_dir`` already holds (the last files committed to git).
    """
    if not db_path.exists():
        return []
    restored: list[str] = []
    with CanonicalStore(db_path) as store:
        for name in WORK_FILES:
            content = store.read_file(name)
            if content is None:
                continue
            data_dir.mkdir(parents=True, exist_ok=True)
            (data_dir / name).write_bytes(content)
            restored.append(name)
    return restored


def capture(db_path: Path, data_dir: Path) -> list[str]:
    """Copy the working files from ``data_dir`` into the store."""
    captured: list[str] = []
    with CanonicalStore(db_path) as store:
        for name in WORK_FILES:
            path = data_dir / name
            if path.exists():
                store.write_file(name, path.read_bytes())
                captured.append(name)
    return captured


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Move poller working files in and out of nightjar.db"
    )
    parser.add_argument("action", choices=["restore", "capture"])
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    if args.action == "restore":
        names = restore(args.db, args.data_dir)
        print(f"restored: {', '.join(names) or 'nothing (no store yet)'}")
    else:
        names = capture(args.db, args.data_dir)
        print(f"captured: {', '.join(names) or 'nothing'}")


if __name__ == "__main__":
    main()
