"""Tidy description text before it is stored and published.

Two jobs, both conservative:

* Clean-up: invisible characters, "Read more"/"Apply now" leftovers, markdown
  emphasis marks, repeated paragraphs, and bullets written inline ("… • a • b").
* Reflow: some sources (Workday's page summary, some career sites) send the
  whole description as one unbroken line. Put known section headings and
  "Label: value" fields on their own lines and split the rest into short
  paragraphs, so the app shows sections instead of a wall of text.

Guarantees, checked by the tests over real descriptions:
* No wording is lost or changed: only whitespace, line breaks, list markers,
  emphasis marks, invisible characters, exact repeats and "Read more"-style
  lines are added or removed.
* Idempotent: tidying tidy text changes nothing.
"""

from __future__ import annotations

import re

INVISIBLE = re.compile(r"[​‌‍‎‏⁠﻿ㅤᅟᅠ­]")
NBSP = re.compile(r"[   ]")
JUNK_LINE = re.compile(
    r"^\s*(?:read (?:more|less)|show (?:more|less)|see (?:more|less)|apply now|apply here|"
    r"click here(?: to apply)?|learn more|back to (?:search|jobs|results)|share this job|"
    r"save job|print)\s*[.!]?\s*$",
    re.I,
)
# Runs of 2+ asterisks are always markdown emphasis, balanced or not ("***Note**").
# A single "*" is kept: sites use it for footnotes ("*The actual rate…").
BOLD_MARKS = re.compile(r"\*{2,}")
UNDERLINE = re.compile(r"(?<!_)_{2,3}(?=[^\s_])(.+?)(?<=[^\s_])_{2,3}(?!_)")
DIVIDER_LINE = re.compile(r"^\s*[-_=*~•·]{3,}\s*$")
HEADING_MARK = re.compile(r"(?m)^#{1,6}[ \t]+")
TRAILING_HEADING = re.compile(r"(?<=[.!?])\s+([A-Z][\w'’ &/-]{2,40}:)$")
INLINE_BULLET = re.compile(r"\s+[•●▪◦■►➢·]\s+")

# Section headings worth starting a new block at when a description arrives flat.
HEADINGS = [
    "Position Summary", "Job Summary", "Job Description", "Role Description", "Description",
    "About the Role", "About This Role", "About the Position", "About the Team", "About Us",
    "The Role", "The Opportunity", "Overview", "Role Overview",
    "What you'll do", "What You'll Do", "What You Will Do", "Your Role", "Your Impact",
    "Key Responsibilities", "Primary Responsibilities", "Job Responsibilities",
    "Responsibilities", "Duties and Responsibilities", "Essential Functions", "Essential Duties",
    "What you'll bring", "What You'll Bring", "What You Bring", "Who You Are",
    "What We're Looking For", "What we're looking for", "What We Are Looking For",
    "Minimum Qualifications", "Basic Qualifications", "Required Qualifications",
    "Preferred Qualifications", "Desired Qualifications", "Additional Qualifications",
    "Qualifications", "Requirements", "Required Skills", "Preferred Skills", "Skills",
    "Nice to Have", "Nice to have", "Bonus Points",
    "Education", "Education and Experience", "Experience",
    "Benefits", "What We Offer", "What we offer", "Perks", "Compensation", "Pay Range",
    "Additional Information",
    "Equal Opportunity Employer", "EEO Statement", "Why Join Us", "Who We Are",
]
_HEADING_RX = "|".join(sorted((re.escape(h) for h in HEADINGS), key=len, reverse=True))
# A heading in flat text: at the start or after a sentence end, then "..." or ":"
# or straight into a capitalised word.
FLAT_HEADING = re.compile(
    r"(?:(?<=^)|(?<=[.!?…:)\]])\s+|\s+(?=(?:" + _HEADING_RX + r")(?:\s*\.{3}|:)))"
    r"((?:" + _HEADING_RX + r")(?:\s*\.{3}|:)?)(?=\s+[A-Z(\"'“]|\s*$)"
)
# "Label: value" fields that sites print in a row: start a new line at each label
# (longest label first, and the label is consumed so "Job Schedule" never splits).
_FIELDS = [
    "Profession (Job Category)", "Job Category", "Requisition ID", "Req ID", "Job ID", "Job Id",
    "Date Posted", "Posted Date", "Company Name", "Job Schedule", "Job Type", "Employment Type",
    "Work Location", "Primary Location", "Locations", "Location", "Remote", "Department", "Travel",
    "Shift", "Pay Range", "Salary Range", "Hourly Rate", "Job Description", "Position Summary",
]
FIELD_LABEL = re.compile(
    r"\s+((?:" + "|".join(re.escape(f) for f in sorted(_FIELDS, key=len, reverse=True)) + r"):\s)"
)
# Bullets that lost their markers: a lowercase word runs straight into a capitalised
# item starter ("…Federal guidelines Provides Pharmacy products…"). Used only on
# flat text, and only when it happens several times in one block.
ITEM_STARTERS = (
    "Ensures|Provides|Operates|Receives|Maintains|Assists|Performs|Supports|Develops|Manages|"
    "Coordinates|Completes|Communicates|Identifies|Monitors|Prepares|Reviews|Conducts|Leads|"
    "Creates|Builds|Designs|Analyzes|Tracks|Trains|Processes|Promotes|Responds|Demonstrates|"
    "Collaborates|Participates|Follows|Uses|Utilizes|Delivers|Drives|Implements|Evaluates|Assesses|"
    "Researches|Writes|Tests|Documents|Organizes|Schedules|Handles|Resolves|Partners|Works|"
    "Currently|Must|Experience|Ability|Knowledge|Proficiency|Familiarity|Understanding|Strong|"
    "Excellent|Bachelor's|Master's|Minimum|Preferred|Demonstrated|Proven"
)
# The previous word must be wholly lowercase ("guidelines Provides"), so a title like
# "Customer Experience" is never split.
RUN_ON_ITEM = re.compile(
    r"(?:(?<=\s)|^)([a-z][a-z0-9-]*|\d+[a-z]*|[a-z]+\))\s+(?=(?:" + ITEM_STARTERS + r")\b)"
)
# Wider set for lines with almost no full stops, where a lost list is certain.
# Taken from the words that start real bullets across ~6,000 postings, keeping
# only words that are rarely capitalised mid-sentence (so not "The" or "Python").
LOOSE_STARTERS = "|".join(
    [
        "Ability", "Able", "Ample", "Analyze", "Analyzing", "Assess", "Assist", "Assisting",
        "Assists", "Attend", "Authorized", "Basic", "Build", "Builds", "Capability",
        "Capable", "Challenging", "Characterize", "Clear", "Collaborate", "Collaborates",
        "Collaborating", "Collect", "Comfort", "Comfortable", "Communicate", "Communicates",
        "Complete", "Completed", "Completes", "Completion", "Conducting", "Conducts",
        "Contribute", "Contributing", "Coordinate", "Coursework", "Create", "Creates",
        "Creating", "Cumulative", "Curiosity", "Current", "Currently", "Debug", "Dedicated",
        "Define", "Demonstrate", "Demonstrated", "Demonstrates", "Deploy", "Designing",
        "Develop", "Developing", "Develops", "Eager", "Eagerness", "Effective", "Engage",
        "Engaging", "Enhance", "Enrolled", "Ensure", "Ensures", "Ensuring", "Enthusiasm",
        "Establish", "Evaluate", "Excellent", "Excited", "Execute", "Expected", "Exposure",
        "Familiar", "Familiarity", "Fluent", "Follow", "Foundational", "Gather", "Generate",
        "Graduating", "Help", "Helpful", "Identify", "Implement", "Improve", "Integrate",
        "Intellectual", "Interact", "Interest", "Interested", "Intermediate",
        "Introductory", "Investigate", "Legally", "Leverage", "Maintain", "Manage",
        "Motivated", "Ongoing", "Operate", "Optimize", "Organize", "Outstanding",
        "Participate", "Participates", "Participating", "Partnering", "Passion", "Perform",
        "Performing", "Performs", "Possession", "Prepare", "Previous", "Prior", "Produce",
        "Proficiency", "Proficient", "Provide", "Provides", "Providing", "Publications",
        "Pursuing", "Receive", "Researching", "Reviewing", "Shadow", "Skilled", "Solid",
        "Solve", "Strengthen", "Strong", "Supporting", "Supports", "Thoughtful",
        "Translate", "Troubleshoot", "Understand", "Understanding", "Update", "Utilize",
        "Validate", "Willing", "Willingness", "Works", "Write",
    ]
)
RUN_ON_LOOSE = re.compile(
    r"(?:(?<=\s)|^)([a-z][a-z0-9-]*|\d+[a-z]*|[a-z]+\))\s+(?=(?:"
    + ITEM_STARTERS + "|" + LOOSE_STARTERS + r")\b)"
)
SENTENCE_END = re.compile(r"(?<=[a-z0-9)\]%][.!?])\s+(?=[A-Z“\"(])")


def _squash(text: str) -> str:
    """Comparable form: wording only, no spacing, markers or emphasis."""
    return re.sub(r"[\s*_#•●▪◦■►➢\-]+", "", text).casefold()


def _clean_lines(text: str) -> str:
    text = INVISIBLE.sub("", NBSP.sub(" ", text)).replace("\r\n", "\n").replace("\r", "\n")
    text = HEADING_MARK.sub("", text)
    text = UNDERLINE.sub(r"\1", BOLD_MARKS.sub(" ", text))
    lines: list[str] = []
    for line in text.split("\n"):
        line = re.sub(r"[ \t]+", " ", line).strip()
        if JUNK_LINE.match(line) or DIVIDER_LINE.match(line):
            continue
        # "Responsibilities: • Design … • Build …" -> a lead line and real bullets.
        padded = " " + line
        parts = INLINE_BULLET.split(padded) if len(INLINE_BULLET.findall(padded)) >= 2 else None
        if parts:
            lead = parts[0].strip()
            if lead:
                lines.append(lead)
            for part in parts[1:]:
                part = part.strip()
                if not part:
                    continue
                # "…from suppliers. What you'll bring:" -> the heading gets its own line.
                tail = TRAILING_HEADING.search(part)
                if tail:
                    lines.append(f"- {part[: tail.start()].strip()}")
                    lines.append(tail.group(1))
                else:
                    lines.append(f"- {part}")
            continue
        lines.append(line)
    return "\n".join(lines)


def _is_flat(text: str) -> bool:
    lines = [line for line in text.split("\n") if line.strip()]
    longest = max((len(line) for line in lines), default=0)
    return longest > 1200 and len(lines) <= 3


def _paragraphs(body: str, target: int = 420) -> list[str]:
    """Split a long run of sentences into paragraphs of a few sentences each."""
    if len(body) <= target * 1.5:
        return [body]
    sentences = SENTENCE_END.split(body)
    out: list[str] = []
    current = ""
    for sentence in sentences:
        if current and len(current) + len(sentence) > target:
            out.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        out.append(current)
    return out


def _heading(match: re.Match[str]) -> str:
    heading = match.group(1)
    # "Qualifications: Bachelor's in…" keeps its text on the same line;
    # "Position Summary..." and bare headings stand alone.
    return "\n" + heading + (" " if heading.endswith(":") else "\n")


def _reflow(text: str) -> str:
    text = FIELD_LABEL.sub(lambda m: "\n" + m.group(1), text)
    text = FLAT_HEADING.sub(_heading, text)
    blocks: list[str] = []
    for raw in text.split("\n"):
        line = raw.strip()
        if line:
            blocks.extend(_split_long(line))
    return _join(blocks)


def _items(line: str, pattern: re.Pattern[str]) -> list[str]:
    items: list[str] = []
    start = 0
    for match in pattern.finditer(line):
        items.append(line[start : match.end(1)])
        start = match.end()
    items.append(line[start:])
    return items


def _split_long(line: str) -> list[str]:
    """One long line as blocks: bullets if it is a list that lost its markers, else paragraphs."""
    starters = ITEM_STARTERS
    items = _items(line, RUN_ON_ITEM)
    # Barely any full stops in 1,200+ characters: it is a list, so use the wider set.
    loose = _items(line, RUN_ON_LOOSE)
    if len(loose) > len(items) and len(SENTENCE_END.findall(line)) <= len(loose) // 3:
        items, starters = loose, ITEM_STARTERS + "|" + LOOSE_STARTERS
    if len(items) >= 4:
        lead, rest = items[0], items[1:]
        blocks: list[str] = []
        if re.match(r"(?:" + starters + r")\b", lead):
            rest = items
        else:
            blocks.extend(_prose(lead))
        return blocks + [f"- {item.strip()}" for item in rest]
    return _prose(line)


def _prose(text: str) -> list[str]:
    """Paragraphs at sentence ends; a part still over 1,200 characters may be a lost list."""
    out: list[str] = []
    for part in _paragraphs(text):
        out.extend(_split_long(part) if 1200 < len(part) < len(text) else [part])
    return out


def _join(blocks: list[str]) -> str:
    # Paragraphs are separated by a blank line; list items stay together.
    out = ""
    for previous, block in zip([None, *blocks], blocks, strict=False):
        if previous is not None:
            out += "\n" if previous.startswith("- ") and block.startswith("- ") else "\n\n"
        out += re.sub(r" {2,}", " ", block)
    return out


def _drop_repeats(text: str) -> str:
    seen: set[str] = set()
    out: list[str] = []
    for line in text.split("\n"):
        key = " ".join(line.split()).casefold()
        if len(key) > 80 and key in seen:
            continue  # the same long paragraph again, word for word
        if len(key) > 80:
            seen.add(key)
        out.append(line)
    return "\n".join(out)


# A line break inside a sentence: the line before ends on a comma or a joining word.
WRAP_END = re.compile(
    r"(?:[,(&/–-]|\b(?:and|or|the|of|to|in|for|with|a|an|on|at|by|from|as|our|your|"
    r"including|such|that|which|who|is|are|will|be))$",
    re.IGNORECASE,
)
NEW_START = re.compile(r"^[A-Z0-9“\"(]")
LIST_LINE = re.compile(r"^\s*(?:[-*•●▪◦■►➢·–—]|\d{1,2}[.)])")
LABEL_LINE = re.compile(r"^[A-Z][^:]{1,44}:\s")


def _is_item(segment: str, after_colon: bool) -> bool:
    words = len(segment.split())
    return (
        3 <= len(segment) <= 400
        and (words >= 3 or after_colon)
        and not re.search(r"[.!?:;]$", segment)
        and not LABEL_LINE.match(segment)
    )


def _split_group(group: list[str]) -> list[str]:
    """Lines the app would glue into one long paragraph, as separate blocks."""
    lengths = sorted(len(line) for line in group[:-1])
    if lengths[len(lengths) // 2] < 110 and any(line[:1].islower() for line in group[1:]):
        return group  # hard-wrapped prose: the breaks are only line wrapping
    segments = [group[0]]
    for line in group[1:]:
        if NEW_START.match(line) and not WRAP_END.search(segments[-1]):
            segments.append(line)
        else:
            segments[-1] = f"{segments[-1]} {line}"
    # Three or more unpunctuated lines in a row are a list that lost its markers.
    flags = [
        _is_item(seg, index > 0 and segments[index - 1].endswith(":"))
        for index, seg in enumerate(segments)
    ]
    items = [False] * len(segments)
    start = 0
    while start < len(segments):
        end = start
        while end < len(segments) and flags[end]:
            end += 1
        if end - start >= 3:
            items[start:end] = [True] * (end - start)
        start = max(end, start + 1)
    marked = [f"- {seg}" if item else seg for seg, item in zip(segments, items, strict=True)]
    return _join(marked).split("\n")


def _separate_lines(text: str) -> str:
    """Give glued lines real breaks, but only where they would make a long paragraph."""
    out: list[str] = []
    group: list[str] = []

    def flush() -> None:
        if len(group) > 1 and len(" ".join(group)) > 600:
            out.extend(_split_group(group))
        else:
            out.extend(group)
        group.clear()

    for line in text.split("\n"):
        if not line.strip() or LIST_LINE.match(line):
            flush()
            out.append(line)
        else:
            group.append(line)
    flush()
    return "\n".join(out)


def tidy_description(text: str) -> str:
    """Cleaned, readable text with the same wording. Safe to run on tidy text."""
    if not text or not text.strip():
        return text
    # A split can expose a smaller lost list inside a piece, so repeat until the
    # text stops changing. Every pass keeps the wording; two is almost always enough.
    out = _tidy_once(text)
    for _ in range(3):
        again = _tidy_once(out)
        if again == out:
            break
        out = again
    return out


def _tidy_once(text: str) -> str:
    cleaned = _clean_lines(text)
    if _is_flat(cleaned):
        cleaned = _reflow(cleaned)
    else:
        cleaned = _separate_lines(cleaned)
        # Structured text can still hold one enormous paragraph: split it at sentences.
        cleaned = "\n".join(
            _join(_split_long(line)) if len(line) > 1200 and not line.startswith("- ") else line
            for line in cleaned.split("\n")
        )
    cleaned = _drop_repeats(cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned


def is_flat(text: str) -> bool:
    """A description that arrived as one unbroken block (before any reflow)."""
    return _is_flat(_clean_lines(text))
