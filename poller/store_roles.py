"""One row for a job that a chain lists once per store.

Walmart opens a separate requisition for "Pharmacy Pre-Grad Intern" at every
store: hundreds of rows that say the same thing. They stay separate in the
poller's own records, so nothing about finding or closing them changes. Only
the published feed shows one row, with every place, that opens the employer's
own list. Ordinary repeats (one title at a few offices) are left alone.
"""

from __future__ import annotations

import dataclasses
import hashlib
import re
from collections import defaultdict
from typing import TYPE_CHECKING
from urllib.parse import quote, urlparse

if TYPE_CHECKING:
    from collections.abc import Mapping

    from poller.models import Posting

# Far above any employer hiring several people for one title (the most is 30).
MIN_STORES = 40

_BONUS = re.compile(r"\s*-?\s*\$[\d,]+ sign[- ]on bonus.*$", re.I)
_STORE_WORDS = re.compile(r"\s*-\s*WM(?:[\s#-]*\d{1,5})?$|\s*\(Hrly\)$", re.I)
# "(USA) OK HUGO 00049 WM SUPERCENTER"
_STORE_PLACE = re.compile(r"^\(USA\)\s+([A-Z]{2})\s+(.+?)\s+\d{3,5}\b.*$")


def _title(title: str) -> str:
    text = _BONUS.sub("", re.sub(r"^\(USA\)\s*", "", title.strip()))
    return _STORE_WORDS.sub("", text).strip()


def _place(location: str) -> str:
    match = _STORE_PLACE.match(location.strip())
    return f"{match.group(2).title()}, {match.group(1)}" if match else location.strip()


def _list_url(posting: Posting, title: str) -> str | None:
    """The employer's own search page for this title."""
    parsed = urlparse(posting.url)
    site = re.match(r"^((?:/[a-z]{2}-[A-Z]{2})?/[^/]+)/job/", parsed.path)
    if not (parsed.hostname or "").endswith("myworkdayjobs.com") or site is None:
        return None
    return f"https://{parsed.hostname}{site.group(1)}?q={quote(title)}"


def fold_store_roles(postings: Mapping[str, Posting]) -> dict[str, Posting]:
    groups: dict[tuple[str, str, str], list[Posting]] = defaultdict(list)
    for posting in postings.values():
        groups[(posting.source, posting.company_slug, _title(posting.title).lower())].append(
            posting
        )
    result = dict(postings)
    for (source, slug, title_key), group in groups.items():
        if len(group) < MIN_STORES:
            continue
        # The same store speaks for all of them until it closes.
        group.sort(key=lambda p: (not p.description_text, p.first_seen_at, p.id))
        shown = group[0]
        title = _title(shown.title)
        url = _list_url(shown, title)
        if url is None:
            continue
        places = sorted({_place(x) for p in group for x in (p.locations or [p.location]) if x})
        pays = {repr((p.highlights or {}).get("pay")) for p in group if p.highlights}
        highlights = shown.highlights
        if highlights and len(pays) > 1:
            highlights = {k: v for k, v in highlights.items() if k != "pay"}
        # Not tied to any one store, so the row outlives all of them.
        key = f"stores:{source}:{slug}:{title_key}"
        row = dataclasses.replace(
            shown,
            id=hashlib.sha256(key.encode()).hexdigest()[:16],
            title=title,
            url=url,
            location=places[0] if places else shown.location,
            locations=places,
            first_seen_at=min(p.first_seen_at for p in group),
            posted_at=None,
            compensation=shown.compensation if len(pays) <= 1 else None,
            merged_from=[],
            highlights=highlights,
            openings=len(group),
        )
        for posting in group:
            del result[posting.id]
        result[row.id] = row
    return result
