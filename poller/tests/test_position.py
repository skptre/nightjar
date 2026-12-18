"""Two links to one position share a key; two positions never do. URLs are from the live feed."""

from __future__ import annotations

import dataclasses

import pytest

from poller.dedupe import dedupe_postings
from poller.models import Posting, compute_posting_id
from poller.position import position_key

ASHBY = "https://jobs.ashbyhq.com/skydio/f1a72f5b-6157-47c1-8de9-379a32c7419f"
LEVER = "https://jobs.lever.co/zoox/88f6cb68-1534-44af-80db-10e43c203520"
GENERAC = "myworkdayjobs.com/external/job/Waukesha-WI---USA/Intern-AI-Engineering_JR17511"
UKG = "https://recruiting2.ultipro.com/AUD1001AUDV/JobBoard/b1e2129f-5d09-48e8-b7ff-4e900458d8a9"


@pytest.mark.parametrize(
    ("one", "other"),
    [
        (ASHBY, f"{ASHBY}/application?embed=true"),
        (LEVER, f"{LEVER}/apply?lever-source=Simplify"),
        (f"https://generac.wd5.{GENERAC}", f"https://generac.wd5.{GENERAC}-1/apply"),
        (
            "https://www.coinbase.com/careers/positions/8175441?gh_jid=8175441",
            "https://boards.greenhouse.io/embed/job_app?token=8175441",
        ),
        (
            "https://www.amazon.jobs/en/jobs/10535282/hardware-intern",
            "https://amazon.jobs/jobs/10535282/hardware-development-intern",
        ),
        (
            "https://acme.example.com/en-us/jobs/77/apply?utm_source=Simplify",
            "https://acme.example.com/jobs/77/",
        ),
    ],
)
def test_links_to_one_position_share_a_key(one: str, other: str) -> None:
    assert position_key(one) is not None
    assert position_key(one) == position_key(other)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        # The long ID in a UKG path is the employer's whole board.
        (
            f"{UKG}/OpportunityDetail?opportunityId=aaaaaaaa-1111-4111-8111-111111111111",
            f"{UKG}/OpportunityDetail?opportunityId=bbbbbbbb-2222-4222-8222-222222222222",
        ),
        # Oracle numbers can hold dashes and underscores; cut short, two jobs look like one.
        (
            "https://emit.fa.ca3.oraclecloud.com/hcmUI/CandidateExperience/en/job/TRCR_2026-101",
            "https://emit.fa.ca3.oraclecloud.com/hcmUI/CandidateExperience/en/job/TRCR_2026-102",
        ),
        ("https://lifeattiktok.com/search/7500000000001", "https://lifeattiktok.com/search/75002"),
        (
            "https://crowe.wd12.myworkdayjobs.com/c/job/Chicago/ML-Intern_R-71005",
            "https://crowe.wd12.myworkdayjobs.com/c/job/Chicago/ML-Intern_R-71006",
        ),
    ],
)
def test_different_positions_never_share_a_key(one: str, other: str) -> None:
    assert position_key(one) != position_key(other)


def test_a_careers_page_is_not_a_position() -> None:
    assert position_key("https://acme.example.com/careers") is None
    assert position_key(f"{UKG}/") is None


def _job(source: str, slug: str, job_id: str, title: str, url: str, place: str) -> Posting:
    return Posting(
        id=compute_posting_id(source, slug, job_id),
        company="Skydio",
        company_slug=slug,
        title=title,
        location=place,
        locations=[place],
        url=url,
        source=source,
        source_job_id=job_id,
        ats=source,
        posted_at=None,
        first_seen_at="2026-12-18T00:00:00Z",
        last_seen_at="2026-12-18T00:00:00Z",
    )


def test_a_reworded_copy_merges_and_the_companys_own_title_wins() -> None:
    own = _job("ashby", "skydio", "f1a7", "PhD Autonomy Intern - Vision", ASHBY, "San Mateo, CA")
    copy = _job(
        "simplify", "sky", "s1", "Autonomy Engineer Intern", f"{ASHBY}/application", "SF, CA"
    )
    for order in ([own, copy], [copy, own]):
        (row,) = dedupe_postings(order)
        assert (row.id, row.title) == (own.id, own.title)
        assert row.merged_from == [copy.id]


def test_one_requisition_listed_per_city_keeps_every_city() -> None:
    url = "https://crowe.wd12.myworkdayjobs.com/c/job/Chicago/ML-Intern_R-71005"
    chicago = _job("workday", "crowe", "R-71005", "ML Intern", url, "Chicago, IL")
    lexington = _job("simplify", "crowe", "s2", "Machine Learning Intern", url, "Lexington, KY")
    (row,) = dedupe_postings([chicago, dataclasses.replace(lexington, url=f"{url}/apply")])
    assert row.locations == ["Chicago, IL", "Lexington, KY"]
