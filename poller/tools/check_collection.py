"""Check that a handed-over collection file is readable and holds only one family."""

from __future__ import annotations

import sys
from pathlib import Path

from poller.collection import Collection, family_of


def check(path: Path, family: str) -> str | None:
    """What is wrong with the file, or None."""
    try:
        collection = Collection.load(path)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        return f"unreadable ({type(exc).__name__})"
    if collection.families != [family] or collection.simplify is not None:
        return f"not a {family} collection"
    if any(family_of(r.key.partition(":")[0]) != family for r in collection.results):
        return f"holds boards that are not {family}"
    return None


if __name__ == "__main__":
    problem = check(Path(sys.argv[1]), sys.argv[2])
    if problem:
        print(problem)
        raise SystemExit(1)
