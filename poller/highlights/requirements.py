"""What employers look for: required vs preferred qualifications, minus eligibility lines and filler."""

from __future__ import annotations

import re

from poller.highlights.rules import (
    SKILL_RX,
    _verb_led,
    clean,
)

REQ_H = re.compile(
    r"\b(?:requirements?|qualifications?|what you(?:'|’)?ll (?:need|bring)|what (?:we(?:'|’)?re|we are) looking for|"
    r"who you are|you(?:'|’)?ll (?:have|bring)|what you bring|must[- ]haves?|skills(?: and| &)? (?:experience|qualifications)|"
    r"about you|your (?:background|skills|experience)|ideal candidate|you (?:have|are|might be)|we(?:'|’)?re excited about you|"
    r"what it takes|knowledge,? skills|education and experience|^experience$|(?:required|relevant|prior) experience|minimum|basic|required|you should have|what we look for|"
    r"the candidate|candidate profile|who we(?:'|’)?re looking for)\b",
    re.I,
)
PREF_H = re.compile(
    r"\b(?:preferred|nice[- ]to[- ]haves?|bonus(?: points)?|plus(?:es)?|desired|ideally|stand out|"
    r"strong candidates may have|highly qualified|it(?:'|’)?s a plus|good to have|additional(?: qualifications)?|"
    r"would be great|extra credit|even better)\b",
    re.I,
)
END_H = re.compile(
    r"\b(?:responsibilit\w*|what you(?:'|’)?ll (?:do|gain|learn|get)|benefits?|compensation|pay|salary|about (?:us|the)|"
    r"why (?:join|work|us)|perks|what we offer|our (?:values|culture|mission)|equal|eeo|how to apply|application|"
    r"interview|in it for you|you(?:'|’)?ll gain|we offer|locations?|based at|logistics|additional information|working conditions|physical|during (?:your|the) internship|you will|the process|program)\b",
    re.I,
)
PREF_INLINE = re.compile(
    r"\b(?:preferred|a plus|is a plus|nice to have|bonus|ideally|desired|advantage(?:ous)?|"
    r"not required|helpful|beneficial|strongly preferred)\b",
    re.I,
)
FILLER = re.compile(
    r"^(?:strong|excellent|good|great|outstanding|exceptional|effective|clear)?\s*(?:verbal|written|oral|interpersonal|"
    r"communication|organi[sz]ational|time[- ]management|problem[- ]solving|analytical|collaboration|teamwork|"
    r"attention to detail|detail[- ]oriented|work ethic|self[- ]starter|team player|leadership)|"
    r"\b(?:passion(?:ate)? (?:for|about)|eager(?:ness)? to learn|willing(?:ness)? to learn|curious|curiosity|"
    r"self[- ]motivated|growth mindset|positive attitude|fast[- ]paced|ambiguity|ownership|integrity|"
    r"team player|work (?:independently|collaboratively)|multi[- ]?task|sense of humor|can[- ]do|hungry|grit|"
    r"ability to learn|learn quickly|comfortable (?:working|in)|thrive|enthusiasm|interest in|problem solver|sense of urgency|"
    r"can-do|motivated|tenacious|driven)\b",
    re.I,
)
ELIGIBILITY = re.compile(
    r"\b(?:currently (?:enrolled|pursuing)|pursuing (?:a|an|your)|enrolled (?:in|as)|degree in|major(?:ing)? in|"
    r"graduat\w+|class of|GPA|grade point|citizen|clearance|sponsor\w*|authori[sz]\w+ to work|work authori|"
    r"intent to return|return to (?:school|your degree)|export|ITAR|years? of (?:age|old)|18 years|relocat\w+|available to work|availability|full[- ]time (?:for|during)|"
    r"must be able to (?:work|commit|start)|commit to|start date|weeks?\b|semester|transcripts?|driver|current college student|\(18\+\))",
    re.I,
)
BULLET = re.compile(r"^[-•*▪·◦‣o]\s+(.+)$")


def _short(text: str, limit: int = 110) -> str:
    text = re.sub(r"\s+", " ", text).strip().rstrip(".;")
    text = re.sub(
        r"^(?:you (?:have|are|bring)|have|be|are|possess|demonstrated|proven)\s+",
        "",
        text,
        flags=re.I,
    )
    text = text[:1].upper() + text[1:]
    if len(text) <= limit:
        return text
    cut = text[:limit]
    cut = cut[: max(cut.rfind(","), cut.rfind(";"), cut.rfind(" ("), cut.rfind(" "))].rstrip(" ,;(")
    return cut + "…"


def skills_in(text: str) -> list[str]:
    return [s for s, rx in SKILL_RX.items() if rx.search(text)]


CONCRETE = re.compile(
    r"\b(?:experience|knowledge|proficien\w*|familiar\w*|understanding|coursework|background|"
    r"skills? (?:in|with)|ability to (?:use|read|write|design|program|build|analy)|certifi\w+|license|portfolio|"
    r"hands[- ]on|projects?)\b",
    re.I,
)
JUNK = re.compile(
    r":$|^[A-Z][\w .&-]{0,40},\s*[A-Z]{2}$|\b(?:pay zone|bonus|salary|wage|benefits?|PTO|401|relocation)\b|"
    r"\b(?:roadmaps?|afraid|hustle|rockstar|ninja|vibe)\b",
    re.I,
)


def _score(text: str, preferred: bool) -> float:
    score = 0.0
    score += 3 * min(len(skills_in(text)), 2)
    score += 2 if CONCRETE.search(text) else 0
    score += (
        1
        if re.search(
            r"\b(?:\d+\+? (?:years?|months?)|python|sql|cad|excel|lab|research|publications?)\b",
            text,
            re.I,
        )
        else 0
    )
    score -= 1 if preferred else 0
    score -= 3 if FILLER.search(text) else 0
    return score


def extract_requirements(raw: str, limit: int = 3) -> list[str]:
    """Up to `limit` short lines: what the employer looks for, most concrete first, in posting order."""
    lines: list[str] = []
    for part in clean(raw).split("\n"):
        line = part.strip()
        # Run-on qualification paragraphs ("...STEM field 3+ years experience with Python..."): split at each new ask.
        if len(line) > 220 and not BULLET.match(line):
            parts = re.split(
                r"(?<=[a-z0-9)])\.?\s+(?=(?:Currently|Experience|Proven|Demonstrated|Must|Intent|Knowledge|Familiarity|"
                r"Ability|Proficien\w*|Understanding|Background|Strong|Hands-on|\d\+? years?)\b)",
                line,
            )
            if len(parts) > 2:
                lines.extend("- " + x for x in parts)
            else:
                lines.append(line)
        elif line:
            lines.append(re.sub(r"^([-•*▪·◦‣])(?=\S)", r"\1 ", line))
    section = None  # None, "req", "pref"
    found: list[tuple[int, str, bool]] = []
    for line in lines:
        m = BULLET.match(line)
        text = (m.group(1) if m else line).strip()
        is_heading = not m and len(text) < 70 and not re.search(r"[.!?]$", text)
        if is_heading:
            if PREF_H.search(text) and not re.search(r"\b(?:responsibilit|benefit)", text, re.I):
                section = "pref"
            elif REQ_H.search(text) and not END_H.search(text.replace("Experience", "")):
                section = "req"
            elif END_H.search(text):
                section = None
            continue
        if section is None or (not m and len(text) > 220):
            continue
        if re.match(r"(?:you(?:'|’)?ll|you will|we|our|this (?:role|internship))\b", text, re.I):
            continue  # program description, not a requirement
        if len(text) < 15 or JUNK.search(text) or ELIGIBILITY.search(text):
            continue
        if _verb_led(text) and not CONCRETE.search(text):
            continue  # a duty that slipped into the section
        preferred = section == "pref" or bool(PREF_INLINE.search(text))
        found.append((len(found), text, preferred))
    ranked = sorted(found, key=lambda item: -_score(item[1], item[2]))
    keep = sorted([item for item in ranked if _score(item[1], item[2]) > 0][:limit])
    return [
        _short(re.sub(r"\s*\((?:preferred|a plus|nice to have|bonus)\)\s*", " ", t, flags=re.I))
        for _, t, _ in keep
    ]
