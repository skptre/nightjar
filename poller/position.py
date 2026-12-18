"""Which position a job link leads to, however the link is written.

Sources link to one job in different ways: the job page, its application form
(".../application?embed=true", ".../apply"), another language, a second career
site of the same employer. `position_key` names the position itself, so two
listings with the same key are one job whatever their titles say.
"""

from __future__ import annotations

import re
from urllib.parse import parse_qsl, urlencode, urlparse

_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
# Query fields that never say which job it is.
_NOISE = re.compile(
    r"^(?:utm_\w+|gh_src|lever[-_]\w+|fbclid|gclid|mc_\w+|ref|refid|referrer|source|src|embed|locale|lang|language|iis|iisn|mode|"
    r"mobile|needsredirect|jan\w*offset|jun\w*offset|jobboardsource|applicationsource|sourcetype|rx_\w+|trk|codes?)$",
    re.I,
)


def _workday_requisition(path: str) -> str | None:
    """ "/en-US/site/job/Place/Title_JR17511-1/apply" -> "jr17511"."""
    match = re.search(r"/job/(?:[^/]+/)*[^/]*_([^/_]+)", path)
    if match is None:
        return None
    requisition = match.group(1).lower()
    # "-1" marks a second posting of one requisition; "R-71005" is the number itself.
    base = re.sub(r"-\d{1,2}$", "", requisition)
    return base if sum(c.isdigit() for c in base) >= 5 else requisition


def position_key(url: str, source: str = "", source_job_id: str = "") -> str | None:
    """A stable name for the position behind `url`, or None when the link has no job in it."""
    if source in {"greenhouse", "smartrecruiters"} and source_job_id:
        return f"{source}:{source_job_id}"
    if not url:
        return None
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = re.sub(r"/{2,}", "/", parsed.path)
    query = {k.lower(): v for k, v in parse_qsl(parsed.query) if v}

    # Greenhouse job numbers are unique across every company.
    greenhouse = query.get("gh_jid")
    if host.endswith("greenhouse.io"):
        number = re.search(r"/jobs/(\d+)", path)
        greenhouse = greenhouse or (number.group(1) if number else query.get("token"))
    if greenhouse and greenhouse.isdigit():
        return f"greenhouse:{greenhouse}"

    if host.endswith(("ashbyhq.com", "lever.co")):
        job = re.search(_UUID, path.lower())
        return f"{host.split('.')[-2]}:{job.group()}" if job else None
    if host.endswith(("myworkdayjobs.com", "myworkdaysite.com")):
        requisition = _workday_requisition(path)
        site = re.search(r"/recruiting/([^/]+)/", path)
        tenant = site.group(1).lower() if site else host.split(".")[0]
        return f"workday:{tenant}:{requisition}" if requisition else None
    if host.endswith("smartrecruiters.com"):
        number = re.search(r"/(\d{9,})", path)
        return f"smartrecruiters:{number.group(1)}" if number else None
    if host.endswith("ultipro.com") or host.endswith("ukg.net"):
        # The ID in the path is the whole job board; the position is in the query.
        job_id = query.get("opportunityid")
        return f"ukg:{job_id.lower()}" if job_id else None
    if host.endswith(("amazon.jobs", "icims.com")):
        number = re.search(r"/jobs/(\d+)", path)
        return f"{host}:{number.group(1)}" if number else None
    if host.endswith("oraclecloud.com"):
        number = re.search(r"/job/([^/]+)", path)
        return f"{host}:{number.group(1).lower()}" if number else None

    # Anywhere else: the address itself, without its language, form and tracking parts.
    path = re.sub(r"^/[a-z]{2}(?:[-_][a-z]{2})?(?=/)", "", path.lower().rstrip("/"))
    path = re.sub(r"/(?:apply|application|apply-now|login|job_app)$", "", path)
    kept = sorted((k, v) for k, v in query.items() if not _NOISE.match(k))
    if not re.search(r"\d", path + urlencode(kept)):
        return None  # a careers page, not a job
    return f"{host}{path}?{urlencode(kept)}"
