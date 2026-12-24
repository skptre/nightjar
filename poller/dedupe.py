from __future__ import annotations

import dataclasses
import re
from collections import defaultdict
from datetime import datetime
from itertools import combinations
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

from rapidfuzz.fuzz import ratio, token_sort_ratio

from poller.filter import _US_STATE_NAMES, _US_STATES
from poller.position import position_key

if TYPE_CHECKING:
    from collections.abc import Mapping

    from poller.models import Posting

SOURCE_PRIORITY: dict[str, int] = {
    "eightfold": 3,
    "public_careers": 3,
    "oracle_careers": 3,
    "recruitpro": 3,
    "greenhouse": 0,
    "lever": 1,
    "ashby": 2,
    "google_careers": 2,
    "microsoft_careers": 2,
    "smartrecruiters": 3,
    "recruitee": 3,
    "bamboohr": 3,
    "workable": 3,
    "breezy": 3,
    "jazzhr": 3,
    "teamtailor": 3,
    "pinpoint": 3,
    "comeet": 3,
    "workday": 4,
    "usajobs": 3,
    "icims": 4,
    "generic": 5,
    "simplify": 99,
}

TITLE_THRESHOLD = 95.0
DATE_WINDOW_DAYS = 30

_UNIVERSAL_STRIP_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
    "source",
}

_PROVIDER_STRIP_PARAMS: dict[str, set[str]] = {
    "greenhouse": {"gh_src"},
    "lever": {"lever_origin", "lever_source"},
    "workday": {"source", "locale"},
}

_PROVIDER_CONDITIONAL_STRIP: dict[str, set[str]] = {
    "greenhouse": {"gh_jid"},
}


def canonicalize_url(
    url: str,
    *,
    provider: str = "",
    has_source_job_id: bool = False,
) -> str:
    if not url:
        return ""

    parsed = urlparse(url)
    scheme = parsed.scheme.lower()
    host = parsed.hostname or ""
    host = host.lower()
    port = parsed.port
    path = parsed.path.rstrip("/") or ""

    params_to_strip = set(_UNIVERSAL_STRIP_PARAMS)
    provider_key = provider.lower() if provider else ""
    if provider_key in _PROVIDER_STRIP_PARAMS:
        params_to_strip |= _PROVIDER_STRIP_PARAMS[provider_key]
    if (
        has_source_job_id
        and provider_key in _PROVIDER_CONDITIONAL_STRIP
        and re.search(r"/jobs/\d+(?:/|$)", path)
    ):
        params_to_strip |= _PROVIDER_CONDITIONAL_STRIP[provider_key]

    query_dict = parse_qs(parsed.query, keep_blank_values=True)
    filtered: dict[str, list[str]] = {}
    for key, values in query_dict.items():
        if key.lower() not in params_to_strip:
            filtered[key] = values

    query_string = urlencode(
        sorted(
            ((k, v) for k, vals in filtered.items() for v in vals),
            key=lambda pair: pair[0],
        ),
    )

    netloc = f"{host}:{port}" if port else host

    return urlunparse((scheme, netloc, path, "", query_string, ""))


def _get_req_id(posting: Posting) -> str | None:
    if posting.source_metadata and isinstance(posting.source_metadata, dict):
        req_id = posting.source_metadata.get("requisition_id")
        if req_id and isinstance(req_id, str):
            return req_id
    return None


def _dates_within_window(a: Posting, b: Posting) -> bool:
    if a.posted_at is None or b.posted_at is None:
        return True
    try:
        dt_a = datetime.fromisoformat(a.posted_at.replace("Z", "+00:00"))
        dt_b = datetime.fromisoformat(b.posted_at.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return True
    delta = abs((dt_a - dt_b).days)
    return delta <= DATE_WINDOW_DAYS


def _locations_overlap(a: Posting, b: Posting) -> bool:
    if not a.location and not b.location:
        return True
    a_set = set(a.locations) if a.locations else {a.location} if a.location else set()
    b_set = set(b.locations) if b.locations else {b.location} if b.location else set()
    if not a_set and not b_set:
        return True
    return bool(a_set & b_set)


def _pick_canonical(a: Posting, b: Posting) -> tuple[Posting, Posting]:
    pri_a = SOURCE_PRIORITY.get(a.source, 99)
    pri_b = SOURCE_PRIORITY.get(b.source, 99)
    if pri_a <= pri_b:
        return a, b
    return b, a


def _make_provenance_entry(posting: Posting) -> dict[str, Any]:
    return {
        "source": posting.source,
        "source_job_id": posting.source_job_id,
        "url": posting.url,
        "discovered_at": posting.first_seen_at,
    }


def _get_existing_provenance(posting: Posting) -> list[dict[str, Any]]:
    if posting.source_metadata and isinstance(posting.source_metadata, dict):
        prov = posting.source_metadata.get("provenance", [])
        if isinstance(prov, list):
            return list(prov)
    return []


def _merge(canonical: Posting, discarded: Posting) -> Posting:
    earliest = min(canonical.first_seen_at, discarded.first_seen_at)
    merged_ids = sorted(
        (set(canonical.merged_from) | set(discarded.merged_from) | {discarded.id}) - {canonical.id}
    )

    existing_prov = _get_existing_provenance(canonical)
    discard_prov = _get_existing_provenance(discarded)
    new_entry = _make_provenance_entry(discarded)

    combined_prov = existing_prov + discard_prov + [new_entry]

    seen_keys: set[tuple[str, str]] = set()
    deduped_prov: list[dict[str, Any]] = []
    for entry in combined_prov:
        key = (entry.get("source", ""), entry.get("source_job_id", ""))
        if key not in seen_keys:
            seen_keys.add(key)
            deduped_prov.append(entry)

    merged_metadata: dict[str, Any] = {}
    if canonical.source_metadata and isinstance(canonical.source_metadata, dict):
        merged_metadata.update(canonical.source_metadata)
    if discarded.source_metadata and isinstance(discarded.source_metadata, dict):
        for metadata_key, value in discarded.source_metadata.items():
            if metadata_key != "provenance":
                merged_metadata.setdefault(metadata_key, value)
    merged_metadata["provenance"] = deduped_prov

    return dataclasses.replace(
        canonical,
        first_seen_at=earliest,
        merged_from=merged_ids,
        source_metadata=merged_metadata,
        description_text=canonical.description_text or discarded.description_text,
        description_status=(
            canonical.description_status
            if canonical.description_text
            else discarded.description_status
        ),
        description_version=(
            canonical.description_version
            if canonical.description_text
            else discarded.description_version
        ),
        department=canonical.department or discarded.department,
        compensation=canonical.compensation or discarded.compensation,
    )


def _distinct_on_same_board(a: Posting, b: Posting) -> bool:
    return (
        a.source == b.source
        and a.company_slug == b.company_slug
        and bool(a.source_job_id)
        and bool(b.source_job_id)
        and a.source_job_id != b.source_job_id
    )


def _is_match(a: Posting, b: Posting) -> bool:
    if a.source == b.source:
        return False

    a_canon = canonicalize_url(a.url, provider=a.source, has_source_job_id=True)
    b_canon = canonicalize_url(b.url, provider=b.source, has_source_job_id=True)
    if a_canon and b_canon and a_canon == b_canon:
        return True

    req_a = _get_req_id(a)
    req_b = _get_req_id(b)
    if req_a and req_b:
        return req_a == req_b

    score = token_sort_ratio(a.title, b.title)
    if score < TITLE_THRESHOLD:
        return False

    if not _locations_overlap(a, b):
        return False

    return _dates_within_window(a, b)


SAME_TEXT = 95.0
# Two boards of one company are mirrors when they share this much of the smaller one.
MIRROR_SHARE = 0.6
MIRROR_MIN_JOBS = 3

Board = tuple[str, str]


def _plain(text: str | None) -> str:
    return re.sub(r"[\W_]+", " ", (text or "").lower()).strip()


# Paragraphs that say nothing about the job: two copies of one posting often differ only here.
_BOILERPLATE = re.compile(
    r"fair chance|conviction records?|criminal histor|equal (?:employment )?opportunity|"
    r"protected veteran|reasonable accommodation|"
    r"(?:pay|salary|compensation) range|base (?:pay|salary)",
    re.I,
)


def _job_words(text: str | None) -> str:
    """The description's words, without legal and pay boilerplate."""
    return _plain("\n".join(x for x in (text or "").split("\n") if not _BOILERPLATE.search(x)))


# A second board for students: "BGE Inc. Campus Recruiting", "ATOMS Careers page".
_STUDENT_BOARD = re.compile(
    r"(?: (?:summer|fall|spring) \d{4})?(?: (?:campus|student|university|early))?"
    r" (?:recruiting|internships?|careers(?: page)?)$"
)


def _company_key(posting: Posting) -> str:
    name = _STUDENT_BOARD.sub("", _plain(posting.company))
    return re.sub(r" (?:inc|llc|ltd|co|corp|corporation)$", "", name) or posting.company_slug


def _board(posting: Posting) -> Board:
    return posting.source, posting.company_slug


def _places(posting: Posting) -> set[str]:
    return _places_of(posting.locations or [posting.location])


def _places_of(locations: list[str]) -> set[str]:
    """Cities, whatever the format: "Fort Worth, TX" and "777 Main St, Fort Worth, Texas 76102"."""
    cities: set[str] = set()
    for location in locations:
        parts = [re.sub(r"\s+\d{5}(?:-\d{4})?$", "", x.strip()) for x in location.split(",")]
        named = [
            x.lower()
            for x in parts
            if x
            and not re.search(r"\d", x)
            and x.upper() not in _US_STATES
            and x.lower() not in _US_STATE_NAMES
            and not re.fullmatch(r"(?:united states(?: of america)?|usa?)", x, re.I)
        ]
        cities.add(named[-1] if named else parts[0].lower())
    return cities - {""}


def _mirror_boards(postings: list[Posting]) -> set[frozenset[Board]]:
    """Pairs of boards on which one company lists the same jobs (BGE's main and campus boards)."""
    jobs: dict[str, dict[Board, set[tuple[str, str]]]] = defaultdict(lambda: defaultdict(set))
    for posting in postings:
        key = (_plain(posting.title), _plain(posting.location))
        jobs[_company_key(posting)][_board(posting)].add(key)
    mirrors: set[frozenset[Board]] = set()
    for boards in jobs.values():
        for (a, jobs_a), (b, jobs_b) in combinations(boards.items(), 2):
            shared = len(jobs_a & jobs_b)
            if (
                a[0] == b[0]
                and a[0] != "simplify"
                and shared >= MIRROR_MIN_JOBS
                and shared >= MIRROR_SHARE * min(len(jobs_a), len(jobs_b))
            ):
                mirrors.add(frozenset((a, b)))
    return mirrors


def _keeper_order(posting: Posting) -> tuple[int, int, str, str]:
    """The company's own board first, then a fixed order, so a job keeps its row on every run."""
    return (
        SOURCE_PRIORITY.get(posting.source, 99),
        len(posting.company_slug),
        posting.company_slug,
        posting.source_job_id,
    )


def _merge_same_position(postings: list[Posting]) -> list[Posting]:
    """One row per position, however each source words its title or writes its link."""
    merged: dict[str, Posting] = {p.id: p for p in postings}
    keepers: dict[str, str] = {}
    for posting in sorted(postings, key=_keeper_order):
        key = position_key(posting.url, posting.source, posting.source_job_id)
        if key is None:
            continue
        keeper_id = keepers.setdefault(key, posting.id)
        if keeper_id == posting.id:
            continue
        keeper = merged[keeper_id]
        places = _places(keeper)
        # One requisition listed once per city: the single row shows them all.
        extra = [x for x in posting.locations if _places_of([x]) - places]
        if extra and places:
            keeper = dataclasses.replace(keeper, locations=[*keeper.locations, *extra])
        merged[keeper_id] = _merge(keeper, merged.pop(posting.id))
    return list(merged.values())


def _merge_relisted(postings: list[Posting], texts: Mapping[str, str]) -> list[Posting]:
    """One row per job when a company lists it again under another board, slug or ID.

    The same title is not enough: TikTok hires several teams of "Software Engineer
    Intern" in one city. Beyond title and place, a relisting needs the same
    description, or boards known to mirror each other.
    """
    mirrors = _mirror_boards(postings)
    words = {p.id: _job_words(p.description_text or texts.get(p.id)) for p in postings}
    groups: dict[tuple[str, str], list[Posting]] = defaultdict(list)
    for posting in postings:
        groups[(_company_key(posting), _plain(posting.title))].append(posting)

    merged: dict[str, Posting] = {p.id: p for p in postings}
    for group in groups.values():
        if len(group) < 2:
            continue
        # A fixed order, so the same listing keeps the row on every run.
        group.sort(key=_keeper_order)
        kept: list[Posting] = []
        paired: dict[str, set[Board]] = defaultdict(set)
        for posting in group:
            for keeper in kept:
                same_spot = _plain(keeper.location) == _plain(posting.location)
                a, b = words[keeper.id], words[posting.id]
                if _board(keeper) == _board(posting):
                    relisted = same_spot and bool(a) and a == b
                elif frozenset((_board(keeper), _board(posting))) in mirrors:
                    # Two openings on each board pair off one to one.
                    relisted = same_spot and _board(posting) not in paired[keeper.id]
                else:
                    relisted = (
                        bool(a and b)
                        and bool(_places(keeper) & _places(posting))
                        and ratio(a, b, score_cutoff=SAME_TEXT) > 0
                    )
                if relisted:
                    paired[keeper.id].add(_board(posting))
                    merged[keeper.id] = _merge(merged[keeper.id], merged.pop(posting.id))
                    break
            else:
                kept.append(posting)
    return list(merged.values())


def dedupe_postings(
    postings: list[Posting], texts: Mapping[str, str] | None = None
) -> list[Posting]:
    """Merge listings of the same job. `texts` holds descriptions known from earlier runs."""
    # Exact application URLs are authoritative even when registry aliases use
    # different company slugs or an aggregator labels the underlying ATS as its
    # own source. Merge these globally before the conservative fuzzy pass.
    exact_by_url: dict[str, Posting] = {}
    without_exact_duplicates: list[Posting] = []
    for posting in postings:
        canonical_url = canonicalize_url(
            posting.url,
            provider=posting.ats,
            has_source_job_id=bool(posting.source_job_id),
        )
        if not canonical_url:
            without_exact_duplicates.append(posting)
            continue
        existing = exact_by_url.get(canonical_url)
        if existing is not None and _distinct_on_same_board(existing, posting):
            # Same board, different job IDs: two jobs that share a landing URL.
            without_exact_duplicates.append(posting)
            continue
        if existing is None:
            exact_by_url[canonical_url] = posting
            without_exact_duplicates.append(posting)
            continue

        canonical, discarded = _pick_canonical(existing, posting)
        merged_posting = _merge(canonical, discarded)
        exact_by_url[canonical_url] = merged_posting
        existing_index = without_exact_duplicates.index(existing)
        without_exact_duplicates[existing_index] = merged_posting

    groups: dict[str, list[Posting]] = defaultdict(list)
    for p in without_exact_duplicates:
        groups[p.company_slug].append(p)

    result: list[Posting] = []

    for _slug, group in groups.items():
        if len(group) <= 1:
            result.extend(group)
            continue

        discarded_ids: set[str] = set()
        merged_by_id: dict[str, Posting] = {p.id: p for p in group}

        for i in range(len(group)):
            if group[i].id in discarded_ids:
                continue
            for j in range(i + 1, len(group)):
                if group[j].id in discarded_ids:
                    continue

                a = merged_by_id[group[i].id]
                b = merged_by_id[group[j].id]

                if not _is_match(a, b):
                    continue

                canonical, discard = _pick_canonical(a, b)
                merged_by_id[canonical.id] = _merge(canonical, discard)
                discarded_ids.add(discard.id)

        for posting_id, posting in merged_by_id.items():
            if posting_id not in discarded_ids:
                result.append(posting)

    return _merge_relisted(_merge_same_position(result), texts or {})
