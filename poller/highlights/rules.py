"""Field-by-field highlight extraction from job text. Rules only, no AI.

Each field has its own extractor that hunts for the specific phrasing that
states it, instead of guessing which section a line belongs to. Every value
keeps the sentence it came from (evidence) so the app can show the source.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from poller.highlights.oneline import one_line

# ---------------------------------------------------------------- utilities
WS = re.compile(r"[ \t ​ㅤ‎]+")


def clean(text: str) -> str:
    text = text.replace("\r", "")
    # "U.S." and "e.g." must never end a sentence or hide a match.
    text = re.sub(r"\bU\.\s?S\.(?:\s?A\.)?", "US", text)
    text = re.sub(r"\b(e\.g|i\.e|etc|Inc|Jr|Sr|Dr|St|vs)\.", r"\1", text)
    text = WS.sub(" ", text)
    text = re.sub(r"\n\s*\n+", "\n", text)
    return text.strip()


def sentences(text: str) -> list[str]:
    """Lines, then sentences inside long lines. Bullets stay whole."""
    out: list[str] = []
    for line in text.split("\n"):
        line = line.strip(" -•*▪·◦‣>\t")
        if not line:
            continue
        if len(line) < 220:
            out.append(line)
            continue
        out.extend(p.strip() for p in re.split(r"(?<=[.!?])\s+(?=[A-Z(])", line) if p.strip())
    return out


@dataclass
class Fact:
    value: object
    evidence: str


@dataclass
class Highlights:
    pay: Fact | None = None
    season: Fact | None = None
    duration: Fact | None = None
    mode: Fact | None = None
    grad: Fact | None = None
    degree: Fact | None = None
    majors: Fact | None = None
    auth: Fact | None = None
    gpa: Fact | None = None
    skills: Fact | None = None
    duties: list[str] = field(default_factory=list)


# --------------------------------------------------------------------- pay
NUM = r"(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([kK])?"
MONEY = re.compile(
    r"(?:(?:US\s?\$|USD\s?\$?|\$)\s*" + NUM + r"(?:\s*(?:USD))?"
    r"(?:\s*(?:-|–|—|to|and)\s*(?:US\s?\$|USD\s?\$?|\$)?\s*" + NUM + r"(?:\s*USD)?)?"
    r"|(?<![\w$.])"
    + NUM.replace("(\\d", "(?P<a>\\d", 0)
    + r"\s*USD\s*(?:-|–|—|to)\s*"
    + NUM
    + r"\s*USD)"
)
UNIT_WORDS = [
    ("biweekly", r"\b(?:bi-?weekly|every (?:two|2) weeks|per (?:two|2) weeks)\b"),
    ("hour", r"\b(?:per\s+hour|an\s+hour|/\s*h(?:ou)?r|hourly|hr\b|hours?\b)"),
    (
        "year",
        r"\b(?:per\s+(?:year|annum)|annual(?:ly|ized)?|/\s*y(?:ea)?r|yearly|a\s+year|salary)\b",
    ),
    ("month", r"\b(?:per\s+month|monthly|/\s*mo(?:nth)?|a\s+month|month)\b"),
    ("week", r"\b(?:per\s+week|weekly|/\s*w(?:ee)?k|a\s+week)\b"),
]
PAY_CONTEXT = re.compile(
    r"\b(?:pays?|salary|salaries|compensation|wages?|rates?|stipend|range|base|earn\w*|hourly|USD)\b",
    re.I,
)
# Words right before an amount that make it an extra, not the base pay:
# "a 10% differential, up to an additional $20,000 annually".
EXTRA_BEFORE = re.compile(
    r"\b(?:differential|additional|premium|incentive|equity|stock)\b[^$]{0,25}$", re.I
)
NOT_PAY = re.compile(
    r"\b(?:sign[- ]?on|bonus|raised|funding|revenue|valuation|billion|million|"
    r"reimburse\w*|allowance|relocation|housing|gym|401|tuition|budget|grant|award|prize|"
    r"invest\w*|assets|transactions|customers|market cap)\b",
    re.I,
)


def _amount(num: str, k: str | None) -> float:
    value = float(num.replace(",", ""))
    return value * 1000 if k else value


def _unit_near(text: str) -> str | None:
    found = [(m.start(), unit) for unit, rx in UNIT_WORDS for m in re.finditer(rx, text, re.I)]
    return min(found)[1] if found else None


def _plausible(lo: float, hi: float, unit: str | None) -> bool:
    if hi < lo or lo <= 0:
        return False
    bounds = {
        "hour": (7, 250),
        "week": (200, 6000),
        "biweekly": (400, 12000),
        "month": (800, 25000),
        "year": (15000, 600000),
    }
    if unit is None:
        return 7 <= lo <= 600000
    a, b = bounds[unit]
    return a <= lo and hi <= b


def _infer_unit(lo: float) -> str | None:
    if 7 <= lo <= 250:
        return "hour"
    if lo >= 15000:
        return "year"
    return None


def extract_pay(lines: list[str], structured: dict[str, Any] | None = None) -> Fact | None:
    if structured:
        fact = _structured_pay(structured)
        if fact:
            return fact
    candidates: list[tuple[float, float, str | None, str, int]] = []
    for i, line in enumerate(lines):
        for m in MONEY.finditer(line):
            g = m.groups() if m.group(1) else m.groups()[4:]
            lo = _amount(g[0], g[1])
            hi = _amount(g[2], g[3]) if g[2] else lo
            # "$6-8k/month": the k on the upper value applies to both.
            if g[3] and not g[1] and lo < 1000 <= hi:
                lo *= 1000
            window = line[max(0, m.start() - 120) : m.end() + 60]
            prev = lines[i - 1] if i else ""
            context = window + " " + prev
            if NOT_PAY.search(line[max(0, m.start() - 60) : m.end() + 40]) and not re.search(
                r"\b(?:base pay|base salary|hourly (?:rate|wage)|pay (?:rate|range))\b",
                window,
                re.I,
            ):
                continue
            if EXTRA_BEFORE.search(line[max(0, m.start() - 45) : m.start()]):
                continue
            tier = bool(candidates) and candidates[-1][3] in ((lines[i - 1] if i else ""), line)
            if not PAY_CONTEXT.search(context) and not tier:
                continue
            unit = (
                _unit_near(line[m.end() : m.end() + 40]) or _unit_near(window) or _unit_near(prev)
            )
            if unit and not _plausible(lo, hi, unit):
                unit = None
            if not _plausible(lo, hi, unit):
                continue
            score = (
                2
                if re.search(
                    r"\b(?:pays?|paid|salary|wages?|compensation|rates?|hourly)\b", context, re.I
                )
                else 1
            )
            if tier:
                score = max(
                    score, candidates[-1][4]
                )  # a tier listed under the first keeps its rank
            candidates.append((lo, hi, unit, line, score))
    if not candidates:
        return None
    best_score = max(c[4] for c in candidates)
    pool = [c for c in candidates if c[4] == best_score]
    units = {c[2] for c in pool if c[2]}
    # The same pay is often given two ways ("$50/hour ($8,666 per month)"): the hourly
    # figure is how internships are compared, so it wins; otherwise the most common unit.
    if "hour" in units:
        unit = "hour"
    elif units:
        unit = max(units, key=lambda u: sum(1 for c in pool if c[2] == u))
    else:
        unit = None
    same = [c for c in pool if c[2] in (unit, None)]
    lo = min(c[0] for c in same)
    hi = max(c[1] for c in same)
    inferred = unit is None
    unit = unit or _infer_unit(lo)
    if unit == "biweekly":  # show as an hourly rate: 80 hours per two weeks
        lo, hi, unit, inferred = round(lo / 80, 2), round(hi / 80, 2), "hour", True
    if unit is None:
        return None  # an amount with no knowable period is not shown
    return Fact((lo, hi, unit, inferred), same[0][3])


def _structured_pay(data: dict[str, Any]) -> Fact | None:
    provider = data.get("provider")
    raw = data.get("data") or {}
    ranges = []
    if provider == "greenhouse":
        for r in raw.get("pay_input_ranges") or []:
            if isinstance(r.get("min_cents"), (int, float)) and isinstance(
                r.get("max_cents"), (int, float)
            ):
                label = f"{r.get('title') or ''} {r.get('blurb') or ''}"
                lo, hi = r["min_cents"] / 100, r["max_cents"] / 100
                unit = _unit_near(label) or _infer_unit(lo)
                ranges.append((lo, hi, unit))
    elif provider == "lever":
        r = raw.get("salaryRange") or {}
        if isinstance(r.get("min"), (int, float)):
            interval = str(r.get("interval", ""))
            unit = _unit_near(interval.replace("-", " ")) or _infer_unit(r["min"])
            ranges.append((float(r["min"]), float(r.get("max") or r["min"]), unit))
    elif provider == "ashby" and raw.get("shouldDisplayCompensationOnJobPostings") is not False:
        comp = raw.get("compensation") or {}
        for tier in comp.get("compensationTiers") or [
            {"components": comp.get("summaryComponents") or []}
        ]:
            for c in tier.get("components") or []:
                if c.get("compensationType") not in (None, "Salary", "Hourly", "Base"):
                    continue
                if isinstance(c.get("minValue"), (int, float)):
                    interval = str(c.get("interval", "")).replace("_", " ").replace("1 ", "per ")
                    unit = _unit_near(interval) or _infer_unit(c["minValue"])
                    ranges.append(
                        (float(c["minValue"]), float(c.get("maxValue") or c["minValue"]), unit)
                    )
    fixed: list[tuple[float, float, str, bool]] = []
    for lo, hi, unit in ranges:
        inferred = _infer_unit(lo)
        if unit and _plausible(lo, hi, unit):
            fixed.append((lo, hi, unit, False))
        elif inferred and _plausible(lo, hi, inferred):
            fixed.append((lo, hi, inferred, True))  # e.g. "$35-75 per year" is an hourly rate
    if not fixed:
        return None
    if len({r[2] for r in fixed}) > 1:
        return None
    unit = fixed[0][2]
    same = fixed
    return Fact(
        (min(r[0] for r in same), max(r[1] for r in same), unit, any(r[3] for r in same)),
        f"{provider} pay field",
    )


# ------------------------------------------------------------ season, time
SEASON = re.compile(
    r"\b(summer|fall|spring|winter|autumn)\b[\s,/-]*(?:of\s+)?(20\d\d)?|\b(20\d\d)\s+(summer|fall|spring|winter)\b",
    re.I,
)
SEASON_CONTEXT = re.compile(
    r"\b(?:during|weeks?|hours|intern\w*|program\w*|cohort|start|term|co-?op|available|for the|this|end[- ]of|team|join)\b",
    re.I,
)


def extract_season(title: str, lines: list[str]) -> Fact | None:
    title_year = re.search(r"\b(20\d\d)\b", title)
    for source in [title] + lines:
        is_title = source is title
        if is_title and re.search(r"\b(?:year[- ]round|full[- ]year|year[- ]long)\b", source, re.I):
            return Fact("Year-round", source)
        if is_title and re.search(r"\bco-?op\b", source, re.I) and not SEASON.search(source):
            return Fact("Co-op", source)
        if is_title:
            span = re.search(r"\b(20\d\d)\s*[-–/]\s*(20\d\d)\b", source)
            if span and int(span.group(2)) == int(span.group(1)) + 1:
                return Fact(f"{span.group(1)}–{span.group(2)}", source)
        for m in SEASON.finditer(source):
            season = (m.group(1) or m.group(4)).title()
            year = m.group(2) or m.group(3)
            ctx = source[max(0, m.start() - 60) : m.end() + 60]
            if not is_title and not SEASON_CONTEXT.search(ctx):
                continue
            if not is_title and re.search(
                r"\bgraduat", source[max(0, m.start() - 60) : m.start()], re.I
            ):
                continue  # "graduating Spring 2028" is not the internship's season
            if not year and title_year:
                year = title_year.group(1)
            season = "Fall" if season == "Autumn" else season
            return Fact(f"{season} {year}" if year else season, source)
    for line in lines:
        if re.search(r"\b(?:during|over|for|throughout) the summer\b", line, re.I):
            year_match: re.Match[str] | None = re.search(r"\b(20\d\d)\b", line) or title_year
            return Fact(f"Summer {year_match.group(1)}" if year_match else "Summer", line)
    for source in [title] + lines[:20]:
        year_only = re.search(
            r"\b(20\d\d)\s+(?:start|internships?(?: opportunit\w+)?|intern|program|cohort)\b",
            source,
            re.I,
        )
        if year_only:
            return Fact(year_only.group(1), source)
    return None


WORDNUM = {
    "six": 6,
    "eight": 8,
    "ten": 10,
    "twelve": 12,
    "three": 3,
    "four": 4,
    "five": 5,
    "nine": 9,
    "eleven": 11,
    "fourteen": 14,
    "sixteen": 16,
    "two": 2,
    "one": 1,
    "seven": 7,
}
DUR = re.compile(
    r"\b(\d{1,2}|six|eight|ten|twelve|three|four|five|nine|eleven|fourteen|sixteen|seven|two)"
    r"(?:\s*\(\d+\))?\s*(?:(?:-|–|to|and)\s*(\d{1,2}|twelve|ten|fourteen|sixteen|twenty[- ]four)(?:\s*\(\d+\))?)?"
    r"[\s-]*(?:(?:consecutive|full[- ]time|paid|long)\s+)?(weeks?|months?)\b",
    re.I,
)
DUR_CONTEXT = re.compile(
    r"\b(?:for \d+ (?:weeks|months)|for (?:three|six|ten|twelve) (?:weeks|months)|during|intern\w*|program|co-?op|assignment|minimum of|full[- ]time for|available|positions?|experience|consecutive)\b",
    re.I,
)
DUR_NOISE = re.compile(
    r"\b(?:parental|leave|vacation|sick|notice|PTO|holidays?|accrued|benefits?|until graduation|"
    r"after graduation|post[- ]internship|remaining|prior|experience (?:in|with)|\d\+? years?)\b",
    re.I,
)


def _n(word: str) -> int | None:
    word = word.lower().replace(" ", "-")
    if word.isdigit():
        return int(word)
    if word == "twenty-four":
        return 24
    return WORDNUM.get(word)


def extract_duration(lines: list[str]) -> Fact | None:
    for line in lines:
        if not DUR_CONTEXT.search(line) or DUR_NOISE.search(line):
            continue
        for m in DUR.finditer(line):
            lo = _n(m.group(1))
            hi = _n(m.group(2)) if m.group(2) else lo
            if lo is None or hi is None:
                continue
            per = 1 if m.group(3).lower().startswith("week") else 4.33
            low, high = round(lo * per), round(hi * per)
            if 4 <= high <= 60:
                return Fact((low, high) if low != high else high, line)
    for line in lines:
        if re.search(
            r"\b(?:at least a year long|year[- ]long|12[- ]month)\b", line, re.I
        ) and re.search(r"intern|co-?op", line, re.I):
            return Fact(52, line)
    return None


# -------------------------------------------------------------- work mode
ROLE = r"(?:this|the|our|these) (?:role|position|internship|job|opportunity|program)s?"
MODE_RX = [
    (
        "remote",
        re.compile(
            r"\b(?:fully remote|100% remote|remote (?:role|position|internship|opportunity)|"
            r"work(?:ing)? remotely|" + ROLE + r" (?:is|will be|can be) (?:fully |100% )?remote|"
            r"workplace: remote|location: remote|(?<=\()remote(?=\))|fully remote company|100% remotely|remote work from anywhere|work(?:s|ing)? (?:fully |100% )?remotely)\b",
            re.I,
        ),
    ),
    (
        "hybrid",
        re.compile(
            r"\b(?:hybrid (?:role|position|internship|schedule|work|model|environment|basis|arrangement|opportunity)|"
            + ROLE
            + r"[^.]{0,40}\bhybrid\b|designed as\W+hybrid|is hybrid|"
            r"(?:[1-4]|one|two|three|four) days?(?:/| per | a | each )?(?:week )?(?:in|from|at|on) (?:the |our )?(?:office|site)|"
            r"(?:(?:in|from|at) (?:the |our )?office|on[- ]?site)[^.]{0,30}\b(?:[1-4]|one|two|three|four)(?: \(\d\))? days?|hybrid on[- ]?site|"
            r"in (?:the )?office (?:\w+ ){0,3}\d days|workplace: hybrid|format: hybrid|location: hybrid|(?<=\()hybrid(?=\))|"
            r"(?:in|from) (?:the |our )?(?:office|[A-Z][a-z]+(?: [A-Z][a-z]+)?) on (?:Mondays|Tuesdays|Wednesdays|Thursdays|Fridays))\b",
            re.I,
        ),
    ),
    (
        "onsite",
        re.compile(
            r"\b(?:" + ROLE + r"[^.]{0,40}\b(?:on[- ]?site|in[- ]person|in[- ]office)\b|"
            r"(?:full[- ]time|fully|100%|five days)[^.]{0,20}\b(?:on[- ]?site|in[- ]person|in[- ]office)|"
            r"(?:in the office|on[- ]?site)[^.]{0,20}\b(?:5|five)(?: \(5\))? days|"
            r"on[- ]?site (?:presence|role|position|internship)|in[- ]person,? (?:\d+|\w+)[- ]week|"
            r"work(?:ing)? (?:on[- ]?site|in[- ]person|in the office)|designed as\W+on[- ]?site|"
            r"workplace: on_site|location: on[- ]?site|(?<=\()(?:on[- ]?site|in[- ]person)(?=\))|on[- ]?site at (?:our|the)|in[- ]person (?:work|hours|role)|not (?:a |an )?(?:fully )?remote(?![- ](?:only|first)))\b",
            re.I,
        ),
    ),
]
# "Remote" that says the opposite, or describes the company or a skill rather than this job.
NOT_REMOTE = re.compile(
    r"\bnot (?:be |offer(?:ed)? |eligible (?:for|to) )?(?:a |an |as a )?(?:fully |100% )?remote\b|"
    r"\b(?:ability|able) to work remotely|\b(?:employees|team(?:mates|s)?|people|colleagues|staff) work(?:ing)? remotely|"
    r"\bwhen working remotely|\bvariety of work arrangements|\b(?:local|distant) remote\b|\bremote distant\b|"
    r"\bwork remotely (?:and|in small teams)\b",
    re.I,
)
# "Work remotely up to two days per week" is a hybrid job.
SOME_REMOTE = re.compile(
    r"\b(?:work(?:ing)? remotely|remote work)\b[^.]{0,40}\b(?:[1-4]|one|two|three|four) days?\b|"
    r"\b(?:in|from) (?:the |our )?office[^.]{0,60}\b[1-4] ?(?:-|–|to) ?[1-4] (?:times|days)\b",
    re.I,
)
ALL_ONSITE = re.compile(
    r"\b(?:based )?(?:on[- ]?site|in[- ]person|in[- ]office)\b[^.]{0,40}\b(?:5|five)(?: \(5\))? days|"
    r"\b(?:100%|fully|full[- ]time,?) (?:on[- ]?site|in[- ]person)\b",
    re.I,
)
SOFT_ONSITE = re.compile(
    r"\bmay require\b|\bor hybrid\b|\bideally\b|\b[1-4] ?(?:-|–|to) ?5\b|\b[1-4]\+ days|^\d\.|\bflex\b", re.I
)
MODE_HEDGE = re.compile(
    r"\b(?:first (?:day|week|\w+ (?:days|weeks)) on[- ]?site|or in a hybrid|(?<!not )open to remote|remote[- ]first|remote or hybrid|hybrid or remote|may (?:offer|be)|many teams|options?|depending on|if (?:you|not|this|applicable)|listed as|who are not|"
    r"(?:office|on[- ]?site) or (?:hybrid|remote)|(?:hybrid|remote) or (?:office|on[- ]?site)|regardless of|"
    r"flexible work arrangements|sitting|monitor|dexterity|physical|culture|believe|values|thrives?)\b",
    re.I,
)


def extract_mode(lines: list[str]) -> Fact | None:
    found: dict[str, str] = {}
    for line in lines:
        # Asides such as "(remote or hybrid work will not be considered)" don't soften it.
        if ALL_ONSITE.search(line) and not SOFT_ONSITE.search(re.sub(r"\([^)]*\)", "", line)):
            return Fact("onsite", line)
    for line in lines:
        if line.startswith("#LI-") or MODE_HEDGE.search(line):
            continue
        if SOME_REMOTE.search(line):
            found.setdefault("hybrid", line)
            continue
        for mode, rx in MODE_RX:
            if mode == "remote" and NOT_REMOTE.search(line):
                continue
            if rx.search(line) and mode not in found:
                found[mode] = line
    # "not remote, 100% onsite" names both; a hybrid statement usually also names the office.
    if "onsite" in found and re.search(
        r"\bnot (?:a |an )?(?:fully )?remote", found["onsite"], re.I
    ):
        return Fact("onsite", found["onsite"])
    if (
        "onsite" in found
        and "hybrid" in found
        and re.search(r"\b(?:5|five)(?: \(5\))? days", found["onsite"], re.I)
    ):
        return Fact("onsite", found["onsite"])
    for wanted in ("hybrid", "remote", "onsite"):
        if wanted in found:
            return Fact(wanted, found[wanted])
    for prev, line in zip([""] + lines, lines, strict=False):
        field = re.match(
            r"(?:position |role |work(?:place)? |location )?(?:role type|work model|workplace type|work arrangement|workplace|location type)\s*:?\s*(on[- ]?site|hybrid|remote)?$",
            prev,
            re.I,
        )
        if field and re.fullmatch(r"(on[- ]?site|hybrid|remote)\.?", line, re.I):
            return Fact(re.sub(r"[- ]", "", line.lower().rstrip(".")), prev + " " + line)
    for line in lines:
        tag = re.search(r"#LI-(Onsite|Hybrid|Remote)\b", line, re.I)
        if tag:
            return Fact(tag.group(1).lower(), line)
    return None


# ----------------------------------------------------------- who can apply
MONTH = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|"
    r"Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Spring|Summer|Fall|Winter|Autumn)"
)
GRAD_RANGE = re.compile(
    r"(?:graduat\w*|graduation)[^.\n]{0,60}?(?:\b(before|by|after|no later than|no earlier than|prior to|on or before|on or after)\s+)?\b((?:"
    + MONTH
    + r"\.?,?\s+)?20\d\d)"
    r"(?:\s*(?:-|–|—|to|and|&|through|or)\s*((?:" + MONTH + r"\.?,?\s+)?20\d\d))?",
    re.I,
)
CLASS_OF = re.compile(r"\bclass of (20\d\d)(?:\s*(?:or|and|/|-)\s*(20\d\d))?", re.I)
STANDING = re.compile(
    r"\b(?:rising (?:sophomore|junior|senior)s?(?:,? (?:or|and) (?:junior|senior)s?)?|"
    r"(?:sophomore|junior|senior)s?(?:,? (?:or|and) (?:junior|senior)s?)*(?: standing| year| or (?:higher|later|above))?|"
    r"final year|last year of|"
    r"(?:at least |minimum of )?(?:one|1) (?:additional )?(?:semester|quarter|term)s?(?:/\w+)? (?:of (?:school|study) )?remaining|"
    r"(?:\d+|six) months until graduation|near completion of (?:their |your )?\w+(?:'s)? degree)\b",
    re.I,
)


def extract_grad(lines: list[str]) -> Fact | None:
    for line in lines:
        if re.search(r"\b(?:benefit|tuition|reimburse|program(?:s)? range)\b", line, re.I):
            continue
        m = GRAD_RANGE.search(line)
        if m and not re.search(r"\bdeadline|apply by", line, re.I):
            rel, a, b = m.group(1), m.group(2), m.group(3)
            if b and not rel:
                return Fact(f"Graduating {a} – {b}", line)
            if rel:
                word = {
                    "no later than": "by",
                    "prior to": "before",
                    "on or before": "by",
                    "no earlier than": "after",
                    "on or after": "after",
                }.get(rel.lower(), rel.lower())
                return Fact(f"Graduating {word} {a}", line)
            later = re.match(
                r"\s*(?:or|and) (later|after|earlier|before|beyond)",
                line[m.end() : m.end() + 20],
                re.I,
            )
            return Fact(
                f"Graduating {a}" + (f" or {later.group(1).lower()}" if later else ""), line
            )
        m = CLASS_OF.search(line)
        if m:
            return Fact(f"Class of {m.group(1)}" + (f"/{m.group(2)}" if m.group(2) else ""), line)
    for line in lines:
        if not re.search(
            r"\b(?:student|enrolled|pursuing|must|currently|standing|school|graduat|education|year|semester|quarter|remaining|completion)",
            line,
            re.I,
        ):
            continue
        if re.search(
            r"\b(?:high school|benefit|tuition|anniversary|preferred|preference|a plus|ideally)\b",
            line,
            re.I,
        ):
            continue
        m = STANDING.search(line)
        if m:
            return Fact(m.group(0)[0].upper() + m.group(0)[1:], line)
    return None


APOS = "['’]"
DEGREES = [
    ("PhD", re.compile(r"\b(?:ph\.?\s?d\.?s?|doctora\w*)\b", re.I), None),
    ("MBA", re.compile(r"\bmaster of business administration\b", re.I), re.compile(r"\bMBAs?\b")),
    (
        "MS",
        re.compile(
            r"\b(?:master"
            + APOS
            + r"?s|graduate (?:degree|students?|program)s?|advanced degree)\b",
            re.I,
        ),
        re.compile(r"\b(?:M\.S\.|MS|M\.Eng|MEng|M\.A\.|MSc)\b"),
    ),
    (
        "BS",
        re.compile(
            r"\b(?:bachelor"
            + APOS
            + r"?s?|undergrad\w*|four[- ]year (?:college|university|degree|undergrad\w*)|"
            r"4[- ]year (?:college|university|degree|undergrad\w*))\b",
            re.I,
        ),
        re.compile(r"\b(?:B\.S\.|BS|B\.A\.|BA|B\.Eng|BEng|BSc)\b"),
    ),
    (
        "PharmD",
        re.compile(
            r"\b(?:pharm\.?d|pharmacy school|school of pharmacy|college of pharmacy)\b", re.I
        ),
        None,
    ),
]
EDU_CONTEXT = re.compile(
    r"\b(?:pursu\w+|enrolled|enrollment|working towards|candidates?|students?|currently|degree|programs?|"
    r"studying|majoring|education|graduat\w*|levels?)\b",
    re.I,
)
EDU_NOISE = re.compile(
    r"\b(?:benefit|tuition|reimburs|live better|programs range|high school completion|our team|founders?|"
    r"team from|diverse backgrounds|backgrounds spanning|compensation|salary|pay|hourly|rate)\b",
    re.I,
)
NEGATED_DEGREE = re.compile(
    r"\b(?:no|not open to|not for|excluding)\s+((?:masters?|master" + APOS + r"s|ph\.?d|mba)"
    r"(?:\s*(?:/|or|and|,)\s*(?:masters?|master" + APOS + r"s|ph\.?d|mba))*)",
    re.I,
)
# "Must have a bachelor's degree ... and be pursuing a PhD": the finished degree is not the level.
HAS_DEGREE = re.compile(
    r"\b(?:have|hold|completed|earned|possess)\w*\s+(?:a |an |their )?(?:bachelor|master)"
    + APOS
    + r"?s?(?: degree)?",
    re.I,
)
DEGREE_ORDER = ["BS", "MS", "MBA", "PhD", "PharmD"]


def _degrees_in(text: str) -> list[str]:
    hits = [
        name for name, word, abbr in DEGREES if word.search(text) or (abbr and abbr.search(text))
    ]
    for m in NEGATED_DEGREE.finditer(text):
        for name, word, abbr in DEGREES:
            if (word.search(m.group(1)) or (abbr and abbr.search(m.group(1)))) and name in hits:
                hits.remove(name)
    return hits


def extract_degree(lines: list[str], title: str = "") -> Fact | None:
    in_title = _degrees_in(title)
    if in_title:
        return Fact(sorted(in_title, key=DEGREE_ORDER.index), title)
    found: list[str] = []
    evidence = []
    for line in lines:
        if not EDU_CONTEXT.search(line) or EDU_NOISE.search(line):
            continue
        if re.search(r"\b(?:preferred|nice to have|bonus|a plus)\b", line, re.I):
            continue
        hits = _degrees_in(line)
        # "Bachelor's or equivalent, currently pursuing a PhD or MS": the level is what they pursue.
        pursuing = re.search(
            r"\b(?:pursu\w*|enrolled|working towards|intend to pursue|in the process of obtaining)\b",
            line,
            re.I,
        )
        if pursuing:
            after = _degrees_in(line[pursuing.start() :])
            if after:
                hits = after
        if hits:
            for h in hits:
                if h not in found:
                    found.append(h)
            evidence.append(line)
        if len(evidence) >= 2:
            break
    if not found:
        for line in lines:
            if (
                re.search(r"\b(?:sophomore|junior|senior|rising|undergrad\w*)\b", line, re.I)
                and EDU_CONTEXT.search(line)
                and not EDU_NOISE.search(line)
            ):
                return Fact(["BS"], line)
        return None
    if (
        "MBA" in found
        and "MS" in found
        and not re.search(r"\bmaster" + APOS + r"?s\b(?! of business)", " ".join(evidence), re.I)
    ):
        found.remove("MS")
    return Fact(sorted(found, key=DEGREE_ORDER.index), " / ".join(evidence))


MAJORS = {
    "computer science": r"computer science|\bCS\b|comp sci",
    "computer engineering": r"computer engineering",
    "electrical engineering": r"electrical(?: and computer)? engineering|\belectrical\b|\bEE\b",
    "mechanical engineering": r"mechanical(?: engineering)?",
    "naval architecture": r"naval architecture|ocean engineering|marine engineering",
    "manufacturing engineering": r"manufacturing(?: engineering)?(?= |,|$)",
    "aerospace engineering": r"aerospace|aeronautic\w*|astronautic\w*",
    "software engineering": r"software engineering",
    "industrial engineering": r"industrial engineering|industrial and systems",
    "chemical engineering": r"chemical engineering",
    "civil engineering": r"civil engineering",
    "systems engineering": r"systems engineering",
    "biomedical engineering": r"biomedical engineering|bioengineering",
    "materials science": r"materials? science|materials engineering",
    "engineering": r"\bengineering\b",
    "mathematics": r"\bmath(?:ematics)?\b|applied math",
    "statistics": r"\bstatistic\w*",
    "physics": r"\bphysics\b",
    "chemistry": r"\bchemistry\b",
    "biology": r"\bbiolog\w*",
    "data science": r"data science",
    "data analytics": r"data analytics|business analytics|\banalytics\b",
    "machine learning": r"machine learning|\bML\b",
    "artificial intelligence": r"artificial intelligence|\bAI/ML\b|\bAI degree",
    "computer vision": r"computer vision",
    "robotics": r"\brobotics\b",
    "mechatronics": r"mechatronics",
    "finance": r"\bfinanc\w*",
    "economics": r"\beconomic\w*|econometrics",
    "accounting": r"\baccounting\b",
    "business": r"\bbusiness\b",
    "marketing": r"\bmarketing\b",
    "supply chain": r"supply chain|logistics",
    "information systems": r"information systems|\bMIS\b|information technology|information sciences?",
    "operations research": r"operations research",
    "design": r"\b(?:product|industrial|interaction|graphic|ux|ui) design|user experience|human[- ]computer interaction|\bHCI\b",
    "pharmacy": r"\bpharmac\w*",
    "nursing": r"\bnursing\b",
    "psychology": r"\bpsycholog\w*",
    "communications": r"\bjournalism\b",
    "earth science": r"earth science|planetary science|geolog\w*|remote sensing|environmental (?:science|engineering)",
    "astronomy": r"\bastronom\w*|astrophysics",
    "neuroscience": r"neuroscience",
    "signal processing": r"signal processing",
    "liberal arts": r"liberal arts",
    "law": r"\blaw (?:school|degree)",
}
DEGREE_FIELD = re.compile(
    r"\b(?:degree|major\w*|pursuing|enrolled|discipline|bachelor|master|ph\.?d|studying|"
    r"in (?:a|the) (?:related|relevant|technical)|program in|students? in)\b",
    re.I,
)


def extract_majors(lines: list[str]) -> Fact | None:
    found: list[str] = []
    ev = []
    for line in lines:
        field_match = DEGREE_FIELD.search(line)
        if not field_match or EDU_NOISE.search(line):
            continue
        # Only the part that names fields of study: from the degree word on.
        part = line[field_match.start() :]
        hits = [name for name, rx in MAJORS.items() if re.search(rx, part, re.I)]
        if hits:
            ev.append(line)
            for h in hits:
                if h not in found:
                    found.append(h)
        if len(ev) >= 2:
            break
    specific = [m for m in found if m != "engineering"]
    if "engineering" in found and not any(m.endswith("engineering") for m in specific):
        specific.append("engineering")
    return Fact(specific, " / ".join(ev)) if specific else None


# -------------------------------------------------------- authorization
US = r"(?:US|United States)"
CITIZEN = re.compile(
    r"\b(?:" + US + r" citizenship (?:status )?(?:is )?(?:required|mandatory)|"
    r"must (?:be|have) (?:a |an )?"
    + US
    + r" citizen|"
    + US
    + r" citizens? only|only (?:open|available) to "
    + US
    + r" citizens|"
    r"" + US + r" citizenship (?:with|and) (?:the )?ability to obtain|"
    r"(?:requires?\b|must (?:be able to )?(?:obtain|hold|possess|maintain)|ability to obtain(?: and maintain)?|active|"
    r"eligib\w+ (?:to|for) (?:obtain|a))[^.]{0,40}\b(?:secret|top secret|TS/SCI|security|government|DoD|US)"
    r"(?:\s+(?:US|security|government))*\s+clearances?(?! (?:is )?(?:not|none)))",
    re.I,
)
CITIZEN_HEDGE = re.compile(
    r"\b(?:certain positions|some positions|may (?:be required|require|need)|if required|preferred|a plus|"
    r"none required|not required|is not required)\b",
    re.I,
)
RESTRICTED = re.compile(
    r"\b(?:ITAR|export[- ]control\w*|export regulations|US persons?|NDAA|section 3112|"
    r"lawful(?:ly)? permanent residen\w*[^.]{0,80}(?:refugee|asylee))|(?<![a-z])EAR\b(?! (?:protection|plugs?))",
    re.I,
)
NO_SPONSOR = re.compile(
    r"\b(?:without (?:the need for |requiring |requirement (?:for|of) |a requirement for )?(?:current or future |future |any )?"
    r"(?:visa |employment |employer |work |immigration )?sponsorship|"
    r"(?:will|do|does|can|cannot|can't|is unable to|are unable to|unable to) not? ?(?:currently )?(?:offer|provide|sponsor|support)[^.]{0,40}?(?:sponsor\w*|visas?)|"
    r"not (?:able|eligible) to (?:offer|provide) (?:visa )?sponsorship|not eligible for (?:visa )?sponsorship|"
    r"sponsorship (?:is |will )?(?:not (?:be )?(?:available|offered|provided)|unavailable)|no (?:visa )?sponsorship|"
    r"(?:will not|won't|does not|do not|unable to) sponsor|(?:does not|doesn't|that does not) require (?:\w+ )?sponsorship|"
    r"indefinite US work authori[sz]\w*|authori[sz]ed to work (?:in the US )?(?:on a )?permanent(?:ly)?|"
    r"work permanently in the United States|permanent basis, without)",
    re.I,
)
SPONSOR_OK = re.compile(
    r"\b(?:visa sponsorship (?:is )?available|(?:will|can|may) (?:provide|offer) (?:visa |immigration )?sponsorship|"
    r"we sponsor|sponsorship (?:is )?available|CPT/OPT (?:students )?(?:are )?welcome)\b",
    re.I,
)


def extract_auth(lines: list[str]) -> Fact | None:
    citizen = restricted = no_sponsor = sponsor = None
    for line in lines:
        person_rule = re.search(r"refugee|asylee|asylum|protected individual|8 USC", line, re.I)
        if CITIZEN.search(line) and not CITIZEN_HEDGE.search(line) and not person_rule:
            citizen = citizen or line
        if (
            re.search(
                r"\b(?:must be|only)\b[^.]{0,40}\bcitizens?\b[^.]{0,20}\bor (?:a )?(?:US )?(?:lawful )?permanent residents?",
                line,
                re.I,
            )
            and not CITIZEN_HEDGE.search(line)
            and not person_rule
            and not re.search(r"export|ITAR", line, re.I)
        ):
            citizen = citizen or line
        if (
            RESTRICTED.search(line)
            and re.search(
                r"\b(?:must|required?|contingent|conform|applicant|candidates?|eligible|restrict|qualified|access)\b",
                line,
                re.I,
            )
            and not re.search(
                r"\b(?:certain positions|may need to|may require|may be required|protection)\b",
                line,
                re.I,
            )
        ):
            restricted = restricted or line
        if NO_SPONSOR.search(line):
            no_sponsor = no_sponsor or line
        if SPONSOR_OK.search(line) and not re.search(r"\bnot\b", line, re.I):
            sponsor = sponsor or line
    if citizen:
        return Fact("citizen", citizen)
    if restricted:
        return Fact("restricted", restricted)
    if no_sponsor:
        return Fact("no_sponsorship", no_sponsor)
    if sponsor:
        return Fact("sponsorship", sponsor)
    return None


# Whether F-1 students may take the job, kept apart from sponsorship: most employers that
# don't sponsor still take CPT and OPT, and some say outright that they don't.
F1_STATUS = re.compile(r"\bF-?1\b(?![- ]?scores?)(?!\s*[,)]\s*(?:precision|recall|to assess))")
CPT = re.compile(r"\bCPT\b|\bcurricular practical\b", re.I)
OPT = re.compile(r"\b(?:OPT|O\.P\.T\.)(?![- ]?(?:in|out)\b)\b|(?i:\b(?:optional|occupational) practical\b)")
STEM_OPT = re.compile(r"\bSTEM[- ](?:OPT\b|optional practical training)(?: training plans?)?", re.I)
STUDENT_CONTEXT = re.compile(
    r"\b(?:visas?|sponsor\w*|immigration|practical training|work authori[sz]\w*|authori[sz]ed|international|"
    r"students?|candidates|eligible|accepted|welcome|H-?1B|(?:CPT|OPT) support|(?:support|offer|use) (?:CPT|OPT))\b",
    re.I,
)
STUDENT_NO = re.compile(
    r"\b(?:not|cannot|can't|won't|doesn't|don't|unable|unavailable|without|no)\b|\bnow or in the future\b",
    re.I,
)
STUDENT_YES = re.compile(
    r"\b(?:accepted|welcome|invited to apply|may be considered|(?:are|is|be) eligible (?:if|to work)|"
    r"eligible to work|(?:we|can|and|happy to) (?:accept|support|offer|sponsor|welcome)|including (?:through|F-?1)|"
    r"authori[sz]ed to work (?:\w+ )?(?:under|through)|ability to use|must have approved|including approved)\b",
    re.I,
)
# Says something about later sponsorship, or about one degree only: not a rule for every student.
STUDENT_UNCLEAR = re.compile(
    r"\bregardless of\b|\btransitions? from\b|\bonly for master|holders? who (?:require|need)", re.I
)
F1_REFUSED = re.compile(
    r"\bnot eligible (?:for hire|to apply)\b|\bnot eligible for (?:hire )?F-?1\b|"
    r"\b(?:not|cannot|unable to) (?:interview or )?(?:hire|accept|consider|employ)\b",
    re.I,
)


def extract_student(text: str) -> dict[str, bool]:
    """{"cpt": bool, "opt": bool}: only what the posting states, each left out when it doesn't."""
    if not (CPT.search(text) or OPT.search(text) or F1_STATUS.search(text)):
        return {}
    flat = re.sub(r"\b(e\.g|i\.e|etc|ex|U\.S)\.(?=[\s,)]|$)", lambda m: m[1].replace(".", ""), text)
    flat = flat.replace("U.S.", "US").replace("e.g.", "eg").replace("i.e.", "ie")
    parts = [p.strip() for p in re.split(r"(?<=[.!?;])\s+|\n+|, or (?=who (?:will|may|can)\b)", flat) if p.strip()]
    found: dict[str, set[bool]] = {"cpt": set(), "opt": set()}
    for i, part in enumerate(parts):
        sentence = STEM_OPT.sub("STEM", part)
        cpt, opt = bool(CPT.search(sentence)), bool(OPT.search(sentence))
        f1 = bool(F1_STATUS.search(sentence))
        if not (cpt or opt or f1) or STUDENT_UNCLEAR.search(sentence):
            continue
        if not STUDENT_CONTEXT.search(sentence):
            continue
        # "Sponsorship is not available. This includes CPT and OPT."
        if i and re.match(r"(?:this|which) (?:also )?includes\b", sentence, re.I):
            sentence = f"{parts[i - 1]} {sentence}"
        named = re.search(
            r"(?:CPT|OPT|training \((?:CPT|OPT)\))\)?(?: \w+){0,2} (?:is|are) (?:accepted|welcome)", sentence, re.I
        )
        if named:
            answer = True
        elif STUDENT_NO.search(sentence):
            answer = False
        elif STUDENT_YES.search(sentence):
            answer = True
        else:
            continue
        if not (cpt or opt):
            # A bare "F-1" among sponsorship examples isn't a refusal; "not eligible for hire" is.
            if answer or not F1_REFUSED.search(sentence):
                continue
            cpt = opt = True
        if cpt:
            found["cpt"].add(answer)
        if opt:
            found["opt"].add(answer)
    # A posting that says both is one we can't read, so it stays unstated.
    return {name: next(iter(answers)) for name, answers in found.items() if len(answers) == 1}


GPA = re.compile(
    r"\b(?:GPA|grade point average)\b[^.\n]{0,50}?\b([234]\.\d{1,2})\b|"
    r"\b([234]\.\d{1,2})\s*(?:/\s*4\.0\s*)?(?:cumulative\s+)?(?:GPA|grade point|or (?:higher|above|better))",
    re.I,
)


def extract_gpa(lines: list[str]) -> Fact | None:
    best = None
    for line in lines:
        m = GPA.search(line)
        if not m:
            continue
        value = float(m.group(1) or m.group(2))
        preferred = bool(
            re.search(r"\b(?:preferred|nice to have|a plus|ideally|desired)\b", line, re.I)
        )
        if (
            best is None
            or (best[2] and not preferred)
            or (preferred == best[2] and value < best[0])
        ):
            best = (value, line, preferred)
    if not best:
        return None
    return Fact(best[0], best[1]) if not best[2] else Fact(best[0], "PREFERRED: " + best[1])


SKILLS = [
    "python",
    "java",
    "c++",
    "c#",
    "javascript",
    "typescript",
    "go",
    "rust",
    "kotlin",
    "swift",
    "scala",
    "r",
    "sql",
    "matlab",
    "c",
    "verilog",
    "systemverilog",
    "vhdl",
    "uvm",
    "perl",
    "bash",
    "linux",
    "git",
    "react",
    "node.js",
    "aws",
    "gcp",
    "azure",
    "docker",
    "kubernetes",
    "pytorch",
    "tensorflow",
    "pandas",
    "numpy",
    "scipy",
    "spark",
    "excel",
    "power bi",
    "tableau",
    "solidworks",
    "catia",
    "creo",
    "siemens nx",
    "ansys",
    "autocad",
    "cad",
    "altium",
    "labview",
    "simulink",
    "ros",
    "spice",
    "sap",
    "salesforce",
    "figma",
    "html",
    "css",
    "qt",
]
SKILL_RX = {s: re.compile(r"(?<![\w+#])" + re.escape(s) + r"(?![\w+#])", re.I) for s in SKILLS}
SKILL_RX["c"] = re.compile(r"(?<![\w+#/-])C(?![\w+#])(?!\s*-?\s*(?:suite|level|code))")
SKILL_RX["r"] = re.compile(r"(?<![\w+#])R(?![\w+#&])(?=\s*(?:,|/|and|or|\)|$))")
SKILL_RX["go"] = re.compile(
    r"(?<![\w+#])(?:Go|GoLang|Golang)(?![\w+#])(?=\s*(?:,|/|and|or|\)|\.|$))"
)
SKILL_RX["ros"] = re.compile(r"\bROS2?\b")
SKILL_RX["cad"] = re.compile(r"\bCAD\b")


def extract_skills(lines: list[str]) -> Fact | None:
    found: list[str] = []
    for line in lines:
        if not re.search(
            r"\b(?:experience|proficien\w*|familiar\w*|knowledge|skills?|languages?|tools?|using|with|in)\b",
            line,
            re.I,
        ):
            continue
        for s, rx in SKILL_RX.items():
            if rx.search(line) and s not in found:
                found.append(s)
    return Fact(found[:8], "") if found else None


# ---------------------------------------------------------------- duties
RESP_H = re.compile(
    r"^(?:[\w/ ]{0,25}responsibilit\w*|(?:key |primary |core |job |your |role |essential |example )?(?:duties(?: and responsibilities)?|"
    r"essential (?:functions|duties)|key (?:activities|tasks)|job functions|in this (?:internship|role|position),? you will|"
    r"what you(?:'|’)?ll (?:own|get to work on|be working on)|a day in the life|scope of work|how you(?:'|’)?ll (?:make an impact|contribute|help)|"
    r"as an intern[\w ,]{0,30}you will|the role|role overview|"
    r"what you(?:'|’)?ll (?:do|be doing|work on|get to do)|what you will (?:do|work on)|you will:?|"
    r"impact you(?:'|’)?ll own|your impact|in this role,? you will|the work|day[- ]to[- ]day|"
    r"you(?:'|’)?re excited about this opportunity because|what will you do|projects?|accountabilit\w*|the job$|role$|what the role entails|"
    r"(?:here are )?some of the (?:exciting )?things you(?:'|’)?ll|essential job duties|job (?:description|summary|duties)$|impact ?/? ?scope|"
    r"what (?:you(?:'|’)?ll|you will) (?:own|deliver|tackle)|position (?:summary|overview)$|what you can expect to do|what (?:interns|you) do))\b",
    re.I,
)
STOP_H = re.compile(
    r"\b(?:qualificat\w*|requirements?|what you(?:'|’)?ll (?:bring|need|gain|learn)|what we(?:'|’)?re looking for|"
    r"who you are|you(?:'|’)?ll (?:have|bring)|skills|education|about|benefits|compensation|pay|"
    r"we(?:'|’)?re excited about you|nice to have|preferred|values?|culture|technologies|perks|why)\b",
    re.I,
)
VERBS = set(
    [
        "analyze",
        "analyse",
        "apply",
        "architect",
        "assemble",
        "assist",
        "automate",
        "build",
        "calibrate",
        "check",
        "clean",
        "coach",
        "code",
        "collaborate",
        "collect",
        "communicate",
        "compile",
        "conduct",
        "configure",
        "contribute",
        "coordinate",
        "create",
        "curate",
        "debug",
        "define",
        "deliver",
        "deploy",
        "design",
        "develop",
        "diagnose",
        "document",
        "draft",
        "drive",
        "engage",
        "enhance",
        "ensure",
        "evaluate",
        "execute",
        "experiment",
        "explore",
        "extend",
        "extract",
        "fabricate",
        "facilitate",
        "gather",
        "generate",
        "guide",
        "handle",
        "help",
        "identify",
        "implement",
        "improve",
        "integrate",
        "interface",
        "investigate",
        "iterate",
        "launch",
        "lead",
        "learn",
        "maintain",
        "manage",
        "map",
        "measure",
        "migrate",
        "model",
        "monitor",
        "operate",
        "optimize",
        "optimise",
        "organize",
        "own",
        "participate",
        "partner",
        "perform",
        "plan",
        "prepare",
        "present",
        "process",
        "produce",
        "program",
        "prototype",
        "provide",
        "publish",
        "recommend",
        "refine",
        "report",
        "research",
        "resolve",
        "review",
        "run",
        "scale",
        "script",
        "ship",
        "shadow",
        "simulate",
        "solve",
        "source",
        "spearhead",
        "streamline",
        "study",
        "summarize",
        "support",
        "synthesize",
        "take",
        "test",
        "track",
        "train",
        "transform",
        "translate",
        "troubleshoot",
        "tune",
        "update",
        "use",
        "utilize",
        "validate",
        "verify",
        "visualize",
        "work",
        "write",
    ]
)


def _verb_led(text: str) -> bool:
    text = re.sub(
        r"^(?:you(?:'|’)?ll|you will|will|we(?:'|’)?ll have you|the intern will|interns will)\s+(?:also\s+)?(?:be\s+)?",
        "",
        text,
        flags=re.I,
    )
    words = text.split()
    first = re.sub(r"[^a-z]", "", words[0].lower()) if words else ""
    forms = {first, first[:-1], first[:-2], first[:-3]}
    if first.endswith("ing"):
        forms.add(first[:-3] + "e")
    return bool(forms & VERBS)


NOT_A_DUTY = re.compile(
    r"\b(?:other duties|as assigned|mentor(?:ship|ed)?|network(?:ing)?|social events|1:1|attend|training courses|take advantage|perks?|benefits?|"
    r"career (?:growth|development)|résumé|resume|cover letter|transcript|apply (?:now|online|by|for this)|eligib\w+|GPA|enrolled|pursuing|"
    r"company culture|immerse yourself|exclusive access|paid time|401|equal opportunity|discriminat\w+|accommodat\w+|wage|salary|per hour|"
    r"background (?:check|investigation|screen\w*)|offers? of employment|compensation (?:is|will|practices?)|learn more|professional development|your (?:growth|career|resume)|travel may|thank you|please|click|apply for|hours (?:per|a) week|"
    r"health (?:insurance|care plan)|privacy|personal (?:data|information)|lift(?:ing)? (?:up )?to|\d+ ?(?:lbs|pounds))\b",
    re.I,
)
# Headings whose lists are never the job itself, however verb-led they read.
OTHER_LIST_H = re.compile(
    r"\b(?:qualificat\w*|requirements?|requires?|need|bring|looking for|look for|who you are|about you|skills|education|eligib\w*|prefer\w*|nice to have|"
    r"plus|bonus|benefits?|perks?|offer|compensation|pay|wage|salary|gain|learn|leave with|values?|principles|culture|why|privacy|apply|application|"
    r"submit|interview|process|equal|accommodat\w*|terms|key features|program|expect|the candidate|you have|right (?:job|fit)|good fit|toolkit|"
    r"physical|working conditions|about (?:us|the (?:company|team)))\b",
    re.I,
)
BULLET_LINE = re.compile(r"^(?:[-•*▪·◦‣●○■□➢►]|\d{1,2}[.)])\s*(.+)$")
MAX_SOURCE = 420


def _duty(text: str) -> str | None:
    """A list item or sentence as a duty line, or None when it isn't one."""
    text = re.sub(
        r"^[A-Z][\w&/, -]{2,48}:\s+(?=[A-Z])", "", text
    )  # "System Sizing: Contribute to..."
    if not 25 <= len(text) <= MAX_SOURCE or not _verb_led(text) or NOT_A_DUTY.search(text):
        return None
    return text


def extract_duties(raw: str, limit: int = 3) -> list[str]:
    """Up to `limit` one-line duties.

    Best source first: the list under a responsibilities heading, then whichever
    list on the page reads like duties (most headings are the employer's own
    wording), then sentences that say what the intern will do.
    """
    lines = [part.strip() for part in clean(raw).split("\n") if part.strip()]
    headed: list[str] = []
    groups: list[tuple[str, list[str]]] = [("", [])]
    prose: list[str] = []
    inside = False
    heading = ""
    for line in lines:
        bullet = BULLET_LINE.match(line)
        text = (bullet.group(1) if bullet else line).strip()
        if not bullet and len(text) < 80 and not re.search(r"[.!?]$", text):
            if RESP_H.search(text.rstrip(":")):
                inside = True
            elif STOP_H.search(text) or OTHER_LIST_H.search(text):
                inside = False
            heading = text
            groups.append((heading, []))
            continue
        if bullet:
            groups[-1][1].append(text)
            if inside and (duty := _duty(text)):
                headed.append(duty)
            continue
        # "Responsibilities: Support the team... Prepare datasets..." in one paragraph.
        inline = re.match(r"^([A-Z][\w &/’']{3,40}):\s+(.+)$", text)
        if inline and RESP_H.search(inline.group(1)):
            headed.extend(d for x in SENTENCE.split(inline.group(2)) if (d := _duty(x.strip())))
        elif inside:
            headed.extend(d for x in SENTENCE.split(text) if (d := _duty(x.strip())))
        elif not OTHER_LIST_H.search(heading):
            prose.extend(x.strip() for x in SENTENCE.split(text))
    picked = _one_liners(headed, limit)
    if picked:
        return picked
    best: list[str] = []
    for title, items in groups:
        duties = [d for item in items if (d := _duty(item))]
        if (
            len(duties) >= 2
            and len(duties) >= 0.6 * len(items)
            and not OTHER_LIST_H.search(title)
            and len(duties) > len(best)
        ):
            best = duties
    picked = _one_liners(best, limit)
    if picked:
        return picked
    described = _one_liners(
        [
            x
            for x in prose
            if len(x) <= MAX_SOURCE
            and WILL_DO.search(x)
            and not x.startswith(("What ", "How ", "If "))
            and not NOT_A_DUTY.search(x)
            and not GAINS.search(x)
        ],
        6,
    )
    return [x for x in described if _verb_led(x)][: min(limit, 2)]


SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z(])")
WILL_DO = re.compile(
    r"\b(?:you(?:'|’)?ll|you will|(?:the |our )?interns? will|this (?:role|position|internship) will|as an? [\w /&-]{0,40}intern,? you)\b[^.]{0,40}\b"
    r"(?:work (?:on|with|alongside|closely)|build|develop|design|support|help|contribute|analy[sz]e|research|assist|create|collaborate|own|lead|test|write|"
    r"conduct|perform|manage|prepare|implement|execute|partner|responsible for)",
    re.I,
)
GAINS = re.compile(
    r"\b(?:gain|learn|benefit|enjoy|network|mentor\w*|culture|perks?|encouraged|expected to|exposure)\b",
    re.I,
)


def _one_liners(texts: list[str], limit: int) -> list[str]:
    """The first `limit` texts that read well on one line, without repeats."""
    out: list[str] = []
    for text in texts:
        line = one_line(text)
        if line and line.lower() not in {x.lower() for x in out}:
            out.append(line)
        if len(out) >= limit:
            break
    return out
