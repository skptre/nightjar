"""Highlights: the short, fixed-format summary shown for each listing.

Extracted from the description by rules (poller/highlights/rules.py and
requirements.py), never by AI, and published with the listing so every user
sees the same thing. Every field is optional: a fact the posting doesn't state
clearly is left out, and the app shows its fallback instead of a guess.

    {
      "v": 4,                          # extraction version (re-extract when it changes)
      "src": "<16 hex>",               # hash of the description it came from
      "responsibilities": [str, ...],  # up to 2 one-line duties, in the company's words
      "looks_for": [str, ...],         # up to 3, most concrete requirements first
      "grad": "Graduating Dec 2027 – Jun 2028",
      "degrees": ["BS", "MS"],
      "majors": ["computer science", ...],
      "auth": "citizen" | "us_person" | "no_sponsorship" | "sponsorship",
      "cpt": bool, "opt": bool,        # whether F-1 students on each are accepted, when stated
      "mode": "onsite" | "hybrid" | "remote",
      "pay": {"min": 45, "max": 55, "unit": "hour", "estimated": false}
    }

Validated against hand-labeled postings in .claude/research/highlights (about
90-96% right when a value is shown; misses are left blank, not guessed).
"""

from __future__ import annotations

import hashlib
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from poller.highlights.requirements import extract_requirements
from poller.highlights.rules import (
    clean,
    extract_auth,
    extract_degree,
    extract_duties,
    extract_grad,
    extract_majors,
    extract_mode,
    extract_pay,
    extract_student,
    sentences,
)

if TYPE_CHECKING:
    from poller.models import Posting

HIGHLIGHTS_VERSION = 4
AUTH_NAMES = {
    "citizen": "citizen",
    "restricted": "us_person",
    "no_sponsorship": "no_sponsorship",
    "sponsorship": "sponsorship",
}
NOT_REMOTE = "not_remote"
ATS_MODES = {
    "onsite": "onsite",
    "on-site": "onsite",
    "on_site": "onsite",
    "in office": "onsite",
    "hybrid": "hybrid",
    "remote": "remote",
}


def published(highlights: dict[str, Any] | None) -> dict[str, Any] | None:
    """What clients receive: the version and source hash are the poller's bookkeeping."""
    if not highlights:
        return None
    shown = {k: v for k, v in highlights.items() if k not in {"v", "src"}}
    return shown or None


def description_key(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def build_highlights(posting: Posting) -> dict[str, Any] | None:
    """The highlights for one posting, or None when it has no description yet."""
    text = posting.description_text or ""
    if not text.strip():
        return None
    lines = sentences(clean(text))
    meta = posting.source_metadata or {}
    out: dict[str, Any] = {"v": HIGHLIGHTS_VERSION, "src": description_key(text)}

    responsibilities = extract_duties(text, limit=2)
    if responsibilities:
        out["responsibilities"] = responsibilities
    looks_for = extract_requirements(text, limit=3)
    if looks_for:
        out["looks_for"] = looks_for

    grad = extract_grad(lines)
    if grad:
        out["grad"] = str(grad.value)
    degree = extract_degree(lines, posting.title)
    if degree and isinstance(degree.value, list):
        out["degrees"] = degree.value
    majors = extract_majors(lines)
    if majors and isinstance(majors.value, list):
        out["majors"] = majors.value[:6]

    auth = extract_auth(lines)
    if auth and str(auth.value) in AUTH_NAMES:
        out["auth"] = AUTH_NAMES[str(auth.value)]
    out.update(extract_student(text))

    # The job board's own field beats reading the text.
    ats_mode = ATS_MODES.get(str(posting.workplace_type or "").strip().lower())
    mode = ats_mode or (str(found.value) if (found := extract_mode(lines)) else None)
    # A board that marks a job "not remote" overrules a stray "work remotely" in the text.
    if mode == "remote" and posting.workplace_type == NOT_REMOTE:
        mode = None
    if mode in {"onsite", "hybrid", "remote"}:
        out["mode"] = mode

    pay = extract_pay(lines, meta.get("source_compensation"))
    if pay and isinstance(pay.value, tuple):
        low, high, unit, estimated = pay.value
        if unit in {"hour", "week", "month", "year"}:
            out["pay"] = {"min": low, "max": high, "unit": unit, "estimated": bool(estimated)}
    return out


def attach_highlights(posting: Posting, previous: Posting | None = None) -> Posting:
    """Reuse earlier highlights while the description is unchanged; otherwise extract."""
    text = posting.description_text or ""
    if not text.strip():
        return replace(posting, highlights=None)
    key = description_key(text)
    for candidate in (posting.highlights, previous.highlights if previous else None):
        if candidate and candidate.get("src") == key and candidate.get("v") == HIGHLIGHTS_VERSION:
            return replace(posting, highlights=candidate)
    return replace(posting, highlights=build_highlights(posting))
