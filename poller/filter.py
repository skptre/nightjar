"""Filter postings to internship/student roles and US locations.

Product-level filters — not user-specific. Nightjar is a US-focused
internship/student feed; non-student and non-US postings are noise.
"""

from __future__ import annotations

import logging
import re
from dataclasses import replace
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from poller.models import Posting

logger = logging.getLogger(__name__)

_STUDENT_ROLE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(pattern, re.IGNORECASE)
    for pattern in [
        # Internships and co-ops
        r"\bintern(?:ship)?s?\b",
        r"\bco[\s-]?op\b",
        r"\bcooperative\s+education\b",
        r"\bstudent\s+trainee\b",
        r"\bstudent\s+worker\b",
        r"\b(?:undergraduate|graduate|student)\s+research\s+assistant\b",
        r"\b(?:undergraduate|graduate)\s+student\b",
        r"\bapprentice\b",
        # Seasonal program terms
        r"\bsummer\s+analyst\b",
        r"\bwinter\s+analyst\b",
        r"\bsummer\s+associate\b",
        r"\bspring\s+week\b",
        r"\binsight\s+program(?:me)?\b",
        # Academic/research terms
        r"\bresearch\s+experience\b",
        r"\b(?:REU)\b",
        r"\bstudent\s+researcher\b",
        r"\bresearch\s+intern\b",
        r"\bundergraduate\s+researcher\b",
        r"\blab\s+(?:assistant|intern)\b",
        # UK/international terms
        r"\bindustrial\s+placement\b",
        r"\byear\s+in\s+industry\b",
        r"\bsandwich\s+year\b",
        r"\bwork\s+placement\b",
        # Early career terms
        r"\bapprenticeship\b",
        r"\bexternship\b",
        r"\bgraduate\s+internship\b",
        r"\bpracticum\b",
        # Explicit new-graduate programs. Generic "entry level" and
        # "early career" are deliberately excluded because they routinely
        # include experienced full-time roles.
        r"\bnew\s+grad(?:uate)?s?\b",
        r"\brecent\s+grad(?:uate)?s?\b",
        r"\bgraduate\s+(?:program(?:me)?|trainee)\b",
        # Not "recruit": that also matches "Campus Recruiter", a full-time staff job.
        r"\buniversity\s+(?:grad(?:uate)?s?|hires?)\b",
        r"\bcampus\s+(?:grad(?:uate)?s?|hires?)\b",
        r"\bfreshers?\b",
    ]
]


# Employers sometimes leave a test or placeholder requisition live.
_PLACEHOLDER_TITLE = re.compile(
    r"\btest\s+(?:job|posting|requisition|req)\b|\bdo\s+not\s+(?:apply|use)\b"
    r"|\bdummy\b|\bplaceholder\b",
    re.IGNORECASE,
)


# Jobs that run an internship program rather than being one. "Program Manager Intern" and
# "Project Manager, Internship" stay in: there the intern is the one doing the job.
_STAFF_TITLE = re.compile(
    r"\binternship\s+(?:programs?\s+)?(?:manager|coordinator|director)\b"
    r"|\bintern\s+programs?\s+(?:manager|coordinator|director|lead|specialist)\b"
    r"|\b(?:manager|specialist|coordinator|director|lead|partner)\b[\s,:–-]+(?:\w+\s+)?intern(?:ship)?s?\s+"
    r"(?:experience|skilling|success|&\s*keep\s+warm|to\s+employment)\b"
    r"|\bintern(?:s|ship)?\s+(?:and|&)\s+volunteer\s+(?:supervisor|manager|coordinator|director)\b"
    # Full-time offers for a company's own past interns: nobody else can apply.
    r"|\bintern\s+conversion\b",
    re.IGNORECASE,
)


def is_student_role(title: str) -> bool:
    if _STAFF_TITLE.search(title):
        return False
    return any(p.search(title) for p in _STUDENT_ROLE_PATTERNS)


def _is_student_posting(posting: Posting) -> bool:
    if _PLACEHOLDER_TITLE.search(posting.title) or _STAFF_TITLE.search(posting.title):
        return False
    if is_student_role(posting.title):
        return True
    employment_type = posting.employment_type
    return isinstance(employment_type, str) and bool(
        re.fullmatch(r"intern(?:ship)?|co[ -]?op|apprenticeship", employment_type, re.I)
    )


def filter_student_roles(postings: list[Posting]) -> list[Posting]:
    kept = [p for p in postings if _is_student_posting(p)]
    dropped = len(postings) - len(kept)
    logger.info(
        "filter: %d student/new-grad roles kept, %d non-student dropped",
        len(kept),
        dropped,
    )
    return kept


def filter_feed_mapping(postings: dict[str, Posting]) -> dict[str, Posting]:
    """Return only postings inside Nightjar's public feed scope.

    This is also used on historical feed data when the product scope changes.
    Out-of-scope history must not pass through normal closure retention, which
    is intended for upstream disappearances rather than policy migrations.
    """
    kept = {
        posting_id: posting
        for posting_id, posting in postings.items()
        if _is_student_posting(posting) and is_us_location(posting.location, posting.locations)
    }
    dropped = len(postings) - len(kept)
    if dropped:
        logger.info(
            "scope migration: %d historical postings kept, %d out-of-scope pruned",
            len(kept),
            dropped,
        )
    return kept


# ── US location filter ──────────────────────────────────────────────

_US_STATES = {
    "AL",
    "AK",
    "AZ",
    "AR",
    "CA",
    "CO",
    "CT",
    "DE",
    "FL",
    "GA",
    "HI",
    "ID",
    "IL",
    "IN",
    "IA",
    "KS",
    "KY",
    "LA",
    "ME",
    "MD",
    "MA",
    "MI",
    "MN",
    "MS",
    "MO",
    "MT",
    "NE",
    "NV",
    "NH",
    "NJ",
    "NM",
    "NY",
    "NC",
    "ND",
    "OH",
    "OK",
    "OR",
    "PA",
    "RI",
    "SC",
    "SD",
    "TN",
    "TX",
    "UT",
    "VT",
    "VA",
    "WA",
    "WV",
    "WI",
    "WY",
    "DC",
}

_US_STATE_NAMES = {
    "alabama",
    "alaska",
    "arizona",
    "arkansas",
    "california",
    "colorado",
    "connecticut",
    "delaware",
    "florida",
    "georgia",
    "hawaii",
    "idaho",
    "illinois",
    "indiana",
    "iowa",
    "kansas",
    "kentucky",
    "louisiana",
    "maine",
    "maryland",
    "massachusetts",
    "michigan",
    "minnesota",
    "mississippi",
    "missouri",
    "montana",
    "nebraska",
    "nevada",
    "new hampshire",
    "new jersey",
    "new mexico",
    "new york",
    "north carolina",
    "north dakota",
    "ohio",
    "oklahoma",
    "oregon",
    "pennsylvania",
    "rhode island",
    "south carolina",
    "south dakota",
    "tennessee",
    "texas",
    "utah",
    "vermont",
    "virginia",
    "washington",
    "west virginia",
    "wisconsin",
    "wyoming",
    "district of columbia",
}

_US_COUNTRY_PATTERNS = re.compile(
    r"\bunited\s+states(?:\s+of\s+america)?\b"
    r"|\bu\.?s\.?a?\.?\b",
    re.IGNORECASE,
)

_STATE_ABBREV_RE = re.compile(r"(?:,\s*|\s+)(" + "|".join(sorted(_US_STATES)) + r")\b")

_STATE_NAME_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(name) for name in sorted(_US_STATE_NAMES)) + r")\b",
    re.IGNORECASE,
)


def is_us_location(location: str, locations: list[str]) -> bool:
    """True when at least one of the posting's locations is in the United States.

    Each location is judged on its own: pooling them let "IN" from
    "IN-KA-Bengaluru" or "MD" from "Madrid, MD, es" pass as US states.
    """
    all_locs = [loc for loc in [*locations, location] if loc and loc.strip()]
    return any(_location_is_us(loc) for loc in all_locs)


def _location_is_us(location: str) -> bool:
    parts = [part.strip() for part in re.split(r"[,;|]", location) if part.strip()]
    last = parts[-1] if parts else ""
    # "…, United States" / "(USA) WA Vancouver" / SmartRecruiters "…, DC, us"
    if _US_COUNTRY_PATTERNS.search(location):
        return True
    # SmartRecruiters ends with a lowercase country code: "Madrid, MD, es".
    if re.fullmatch(r"[a-z]{2}", last):
        return False
    # Workday "IN-KA-BENGALURU-NORTHGATE" starts with a country code.
    prefix = _ISO_PREFIX.match(location)
    if prefix:
        return prefix.group(1) == "US"
    if _FOREIGN_CITIES.search(location):
        return False
    # "Tijuana, Baja California, Mexico": the country comes last. A US town named
    # after a country keeps its state last ("Brazil, IN", "Peru, IN").
    if _NON_US_COUNTRIES.fullmatch(last) or _NON_US_ABBREVS.fullmatch(last):
        return False
    return bool(
        _LEADING_STATE_RE.match(location)
        or _STATE_ABBREV_RE.search(location)
        or _STATE_NAME_RE.search(location)
    )


_NON_US_COUNTRIES = re.compile(
    r"\b(?:"
    r"canada|mexico|brazil|argentina|chile|colombia|peru"
    r"|united\s+kingdom|england|scotland|wales|ireland"
    r"|france|germany|netherlands|belgium|switzerland|austria|spain|portugal|italy"
    r"|sweden|norway|denmark|finland|iceland|poland|czech|romania|hungary|greece"
    r"|india|china|japan|south\s+korea|singapore|hong\s+kong|taiwan|philippines"
    r"|australia|new\s+zealand"
    r"|israel|united\s+arab\s+emirates|saudi\s+arabia|qatar|egypt|nigeria|kenya"
    r"|south\s+africa|turkey|t[üu]rkiye|russia|ukraine"
    r"|malaysia|thailand|viet\s?nam|indonesia|korea|pakistan|bangladesh|sri\s+lanka|macau"
    r"|bulgaria|serbia|croatia|slovakia|slovenia|lithuania|latvia|estonia|luxembourg|malta"
    r"|cyprus|costa\s+rica|guatemala|el\s+salvador|honduras|ecuador|uruguay|paraguay|bolivia"
    r"|dominican\s+republic|morocco|tunisia|ghana|ethiopia|bahrain|kuwait|oman|jordan"
    r"|kazakhstan|azerbaijan|armenia"
    r")\b",
    re.IGNORECASE,
)

_NON_US_ABBREVS = re.compile(r"\b(?:UK|MX|AU|NZ|FR|CN|JP|SG|IE|NL|SE|NO|DK|FI|PL|BR|KR)\b")

# Workday writes a country code with no spaces around the dash ("IN-KA-BENGALURU",
# "DE-Berlin-Trion", "US-CA-Irvine"); a US state comes spaced ("CA - Irvine").
_ISO_PREFIX = re.compile(r"^\s*([A-Z]{2})-(?=[A-Za-z0-9])")
_LEADING_STATE_RE = re.compile(r"^\s*(" + "|".join(sorted(_US_STATES)) + r")\s+-\s")

# Large cities outside the US whose names no well-known US place shares
# (so not London, Paris, Dublin or Vancouver).
_FOREIGN_CITIES = re.compile(
    r"\b(?:bangalore|bengaluru|hyderabad|pune|chennai|mumbai|gurgaon|gurugram|noida|kolkata"
    r"|ahmedabad|madrid|barcelona|amsterdam|munich|tijuana|guadalajara|monterrey|shanghai"
    r"|beijing|shenzhen|tokyo|seoul|taipei|toronto|montreal|montréal|ottawa|tel\s+aviv|zurich"
    r"|zürich|warsaw|krakow|kraków|bucharest|prague|s[ãa]o\s+paulo|bogot[áa]|mexico\s+city)\b",
    re.IGNORECASE,
)


def is_explicitly_non_us(location: str, locations: list[str]) -> bool:
    """True only when location data contains a known non-US country/region
    AND no US signal. Empty, opaque, and bare-Remote return False (kept)."""
    all_locs = locations + ([location] if location else [])
    if not all_locs or all(not loc.strip() for loc in all_locs):
        return False
    combined = " ; ".join(all_locs)
    has_us = (
        _US_COUNTRY_PATTERNS.search(combined)
        or _STATE_ABBREV_RE.search(combined)
        or _STATE_NAME_RE.search(combined)
    )
    if has_us:
        return False
    return bool(_NON_US_COUNTRIES.search(combined) or _NON_US_ABBREVS.search(combined))


def keep_known_places(postings: list[Posting], previous: dict[str, Posting]) -> list[Posting]:
    """A job still listed keeps its last known place when this time it can't be read.

    Otherwise one failed detail page would make a listed US job look gone.
    """
    kept: list[Posting] = []
    for posting in postings:
        old = previous.get(posting.id)
        if (
            old is not None
            and old.closed_at is None
            and not is_us_location(posting.location, posting.locations)
            and not is_explicitly_non_us(posting.location, posting.locations)
        ):
            posting = replace(posting, location=old.location, locations=list(old.locations))
        kept.append(posting)
    return kept


def filter_us_locations(postings: list[Posting]) -> list[Posting]:
    """Keep only postings with an explicit United States location signal.

    Bare cities, opaque IDs, and unrestricted "Remote" locations are excluded.
    This intentionally favors a trustworthy US-only feed over speculative recall.
    """
    kept = [p for p in postings if is_us_location(p.location, p.locations)]
    dropped = len(postings) - len(kept)
    logger.info(
        "filter: %d explicitly US roles kept, %d non-US/ambiguous dropped",
        len(kept),
        dropped,
    )
    return kept
