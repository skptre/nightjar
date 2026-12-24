"""One-line highlights: keep the point of a sentence, drop its trailing detail.

"Conduct research on emerging data center technologies, including AC power, air and
liquid cooling..." -> "Conduct research on emerging data center technologies"

A line is only ever shortened where what remains is a complete phrase in the
employer's own words. Nothing is reworded and nothing ends in "...". When no such
place exists the line is refused, and the caller moves on to another one.
"""

from __future__ import annotations

import re

LIMIT = 100
MIN_KEPT = 32

_LEAD_IN = re.compile(
    r"^(?:(?:as an?|at|in this|during|over|throughout|this summer|under|working (?:closely )?with|on any given day)\b[^,.]{0,90},\s*)?"
    r"(?:you(?:'|’)?ll|you will|you(?:'|’)?d|you would|(?:the |our )?interns? will|(?:the )?(?:selected |successful )?candidates? will|"
    r"this (?:role|position|intern(?:ship)?) will|will)\s+"
    r"(?:also\s+)?(?:(?:be responsible for|have the (?:opportunity|chance) to|get (?:the chance )?to|be able to|be expected to|be)\s+)?",
    re.I,
)
_HAVE = re.compile(
    r"^(?:you(?:'|’)?ve|you (?:have|are|bring|possess)|have|are|possess|demonstrated|proven|must have|must be)\s+",
    re.I,
)
_ASIDE = re.compile(r"\s*[(\[][^()\[\]]*[)\]]")
_SENTENCE_END = re.compile(
    r"(?<!\b[A-Z])(?<!e\.g)(?<!E\.g)(?<!i\.e)(?<!etc)(?<!vs)(?<!\beg)(?<!\bex)(?<!\bEx)[.!?](?=\s+[A-Z(])|"
    # Two requirements run together: "...data structures Ability to write..."
    r"(?<=[a-z0-9)])\s+(?=(?:Ability to|Experience (?:with|in|using|running)|Knowledge of|Coursework|Proficien\w+ (?:in|with)|Familiarity with|"
    r"Understanding of|Strong |Excellent |Demonstrated |Comfortable ))"
)
_LABEL = re.compile(r"^[A-Z][\w /&,-]{2,40}:\s+(?=[A-Z])")
_EXAMPLES = re.compile(
    r",?\s+(?:including(?: but not limited to)?|such as|like|e\.?g\.?,?|for example,?)\s", re.I
)
# "both A | and B": the first half alone is broken.
_PAIRED = re.compile(r"\b(?:both|between|either|neither|not only)\b(?!.*\b(?:and|or|nor)\b)", re.I)
# Words a finished phrase can't end on.
_DANGLING = re.compile(
    r"(?:^|\s)(?:an?|the|and|or|nor|but|of|in|to|for|with|by|on|at|from|as|that|which|who|your|our|their|its|his|her|is|are|was|be|been|has|have|"
    r"both|either|various|such|including|between|into|using|via|any|all|other|more|most|least|one|through|within|across|about|under|over|"
    r"e\.?g|i\.?e|not|can|will|may|should|must|than|if|when|while|where|how|what|these|those|this|up|per|like|ability|able|responsible|"
    r"strong|new|multiple|several|key|well|related|relevant|highly|very|also|then|gained|obtained|acquired|based|demonstrated|focused|used|located|"
    r"fields?|libraries|areas?|topics|following|ways?|order|addition|personally|applicable|appropriate)$",
    re.I,
)
# "communication and organizational" | "skills": an adjective waiting for its noun.
_HALF_PAIR = re.compile(
    r"\b(?!(?:material|journal|proposal|goal|capital|approval|initiative|manual|potential|professional|individual|signal|portal|deal|appeal|"
    r"traffic|topic|logic|plastic|music|metric|clinic|fabric|archive|drive|objective|executive|narrative|library|summary|inventory|data|dictionary)\b)"
    r"\w+(?:al|ive|ous|ic|ary|ful|able|ible)$|\ban?\s+[\w-]+$",
    re.I,
)
_ENABLES = re.compile(
    r"\b(?:enabling|allowing|helping|empowering|enables|allows|helps)\s+[\w’' ]{0,30}$", re.I
)

# Dropping any of these would change what the line says.
_MEANING = re.compile(r"\b(?:not|no|without|unless|except|optional|never|instead)\b", re.I)
_INTRO = re.compile(
    r"^(?:as|in|during|under|with|when|while|through|by|for|at|from|if|once|throughout|whether|on|after|before|since)\b",
    re.I,
)
_PURPOSE_OWNER = re.compile(
    r"\b(?:ability|able|how|opportunit\w+|willing\w*|desire|need\w*|required|responsible|learn\w*|work\w*|help\w*|used|approach\w*|ways?|eager\w*|"
    r"want\w*|prepared|comfortable|chance|seek\w*|aim\w*|designed|expected|capacity|aptitude|skills?|is|are|proven|next|according|due|related|"
    r"contribut\w+|access|exposure|adher\w+|respon\w+|relat\w+|apply|applied|similar|close|commit\w*|up|introduc\w+|refer\w*|attention|assigned)$",
    re.I,
)

# Where a sentence turns from its point to its detail, best places first.
_TIERS = [
    re.compile(
        r"\s*;\s|\s+[-–—]\s+|:\s|,?\s+(?:including|such as|e\.?g\b|i\.?e\b|in order to|ensuring|enabling|allowing|while|whereas|so that|so we|so you|"
        r"as well as|which|where|resulting in|leading to|helping|supporting|providing|with (?:a |an |the )?(?:focus|emphasis|goal|aim|intent))\b",
        re.I,
    ),
    re.compile(
        r",?\s+(?:to (?=[a-z]{3,})|using|through|via|by (?=\w+ing\b)|that|based on|in support of|in alignment with|in accordance with|on behalf of)\b",
        re.I,
    ),
    re.compile(r",\s+|\s+and\s+|\s+or\s+", re.I),
    re.compile(
        r"\s+(?:for|across|within|from|with|in|on|at|throughout|under|between|into|during)\s", re.I
    ),
]


# A whole line that still trails off: "Support new suppliers, including".
_TRAILS = re.compile(
    r"[\s,;:(]+(?:including|such as|like|e\.?g|i\.?e|ex|via|with|to|of|the|an?|and(?:/or)?|or|for|in|by|as|that|which)\.?$",
    re.I,
)


def _whole(text: str) -> str | None:
    """A line short enough to keep as it is, minus an ending that leads nowhere."""
    line = _finish(text)
    while True:
        # "ECAD tools (eg" lost the rest of its aside, so the aside goes too.
        opened = line.rfind("(")
        cut = line[:opened] if opened > line.rfind(")") else _TRAILS.sub("", line)
        cut = cut.rstrip(" ,;:(-–—")
        if cut == line:
            break
        line = cut
    if line.count(")") > line.count("("):
        return None
    if line != _finish(text) and (len(line) < MIN_KEPT or _DANGLING.search(line)):
        return None
    return line or None


def _finish(text: str) -> str:
    text = re.sub(
        r",?\s+(?:and|or|with|to|for|of|in|the|an?)$", "", text.strip().rstrip(" ,;:.-–—")
    ).rstrip(" ,;:")
    return text[:1].upper() + text[1:]


def _complete(text: str) -> bool:
    return (
        len(text) >= MIN_KEPT
        and not _DANGLING.search(text)
        and not _PAIRED.search(text)
        and "following" not in text.lower()
        and text.count("(") == text.count(")")
        and text.count("“") == text.count("”")
        and text.count('"') % 2 == 0
    )


def one_line(text: str, limit: int = LIMIT) -> str | None:
    """`text` as one short line in the employer's words, or None when it can't be shortened cleanly."""
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"(?:…|\.{3})$", "", text).strip()
    text = _HAVE.sub("", _LEAD_IN.sub("", _LABEL.sub("", text)))
    end = _SENTENCE_END.search(text)
    if end and end.start() >= MIN_KEPT:
        text = text[: end.start()]
    if len(_finish(text)) <= limit:
        return _whole(text)
    # "...languages (Python, MATLAB, C++) for analytical modeling": the examples say more than the tail.
    closing = text.rfind(")", 0, limit)
    if closing > 0 and _complete(text[: closing + 1]) and not _MEANING.search(text[closing:]):
        return _finish(text[: closing + 1])
    text = re.sub(r"\s+([,;.])", r"\1", _ASIDE.sub("", text))
    if len(_finish(text)) <= limit:
        return _whole(text)
    # "...tools such as Excel, Tableau, Looker and...": keep the examples that fit.
    examples = _EXAMPLES.search(text)
    if examples and examples.end() < limit:
        for comma in reversed(
            [m.start() for m in re.finditer(r",\s", text) if examples.end() < m.start() <= limit]
        ):
            items = text[examples.end() : comma].split(", ")
            if any(len(item) > 34 or _INTRO.search(item) for item in items) or _MEANING.search(
                text[comma:]
            ):
                continue
            listed = (
                " and ".join([", ".join(items[:-1]), items[-1]]) if len(items) > 1 else items[0]
            )
            listed = (
                items[0]
                if len(items) == 1
                else (", ".join(items) if re.search(r"\b(?:and|or)\b", items[-1]) else listed)
            )
            kept = _finish(text[: examples.end()] + listed)
            if len(kept) <= limit and _complete(kept):
                return kept
    for tier, rx in enumerate(_TIERS):
        for match in reversed([m for m in rx.finditer(text) if m.start() <= limit]):
            kept, dropped = text[: match.start()], text[match.start() :]
            if (
                tier == 1
                and dropped.lower().lstrip(" ,").startswith("to ")
                and _PURPOSE_OWNER.search(kept)
            ):
                continue
            if tier == 1 and (
                _ENABLES.search(kept)
                or (re.match(r"\s*(?:through|to)\b", dropped, re.I) and " from " in kept[-40:])
            ):
                continue
            if tier == 2 and _HALF_PAIR.search(kept):
                continue
            if tier >= 2 and "," in match.group() and _INTRO.search(kept) and "," not in kept:
                continue  # "As a Pharmacy Intern" is an opening, not a point
            if _MEANING.search(dropped):
                return None
            # A list cut short still needs its "and": "testing, layout" -> "testing and layout".
            if tier == 2:
                last = kept.rfind(", ")
                if (
                    last > 0
                    and not re.search(r"\b(?:and|or)\b", kept[last:], re.I)
                    and len(kept) - last < 45
                ):
                    kept = f"{kept[:last]} and {kept[last + 2 :]}"
            kept = _finish(re.sub(r",?\s+(?:including|such as|like)\s+[^,]{0,40}$", "", kept))
            if len(kept) <= limit and _complete(kept):
                return kept
    return None
