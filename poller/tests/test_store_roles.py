from __future__ import annotations

from poller.models import Posting
from poller.publish import listing_row
from poller.store_roles import MIN_STORES, fold_store_roles

SITE = "https://walmart.wd504.myworkdayjobs.com/WalmartExternal"


def _store(number: int, title: str = "Pharmacy Pre-Grad Intern - WM", **extra: object) -> Posting:
    row = {
        "id": f"{number:016x}",
        "company": "Walmart",
        "company_slug": "walmart",
        "title": title,
        "location": f"(USA) OK TOWN{chr(65 + number % 26)}{chr(65 + number // 26)} 00049 WM STORE",
        "url": f"{SITE}/job/Place/Pharmacy-Intern_R-24{number:05d}",
        "source": "workday",
        "source_job_id": f"R-24{number:05d}",
        "ats": "workday",
        "posted_at": None,
        "first_seen_at": f"2026-12-{10 + number % 9}T00:00:00Z",
        "last_seen_at": "2026-12-23T00:00:00Z",
        **extra,
    }
    return Posting.from_dict({**row, "locations": [row["location"]]})


def _feed(*postings: Posting) -> dict[str, Posting]:
    return {p.id: p for p in postings}


def test_a_job_at_every_store_is_one_row_that_opens_the_employers_list() -> None:
    titles = ["Pharmacy Pre-Grad Intern - WM", "(USA) Pharmacy Pre-Grad Intern - WM #4387"]
    titles.append("Pharmacy Pre-Grad Intern - WM - $25,000 Sign On Bonus (2027 Grad)")
    stores = [_store(i, titles[i % 3]) for i in range(60)]
    [row] = fold_store_roles(_feed(*stores)).values()
    assert row.title == "Pharmacy Pre-Grad Intern"
    assert row.url == f"{SITE}?q=Pharmacy%20Pre-Grad%20Intern"
    assert row.openings == 60 and len(row.locations) == 60
    assert all(place.endswith(", OK") for place in row.locations)
    assert row.first_seen_at == "2026-12-10T00:00:00Z"
    assert listing_row(row)["openings"] == 60


def test_the_row_keeps_its_id_as_stores_open_and_close() -> None:
    before = fold_store_roles(_feed(*(_store(i) for i in range(60))))
    after = fold_store_roles(_feed(*(_store(i) for i in range(15, 80))))
    assert before.keys() == after.keys()


def test_ordinary_repeats_stay_separate() -> None:
    few = _feed(*(_store(i) for i in range(MIN_STORES - 1)))
    assert fold_store_roles(few) == few
    assert "openings" not in listing_row(next(iter(few.values())))
    # Without a list page to open, one row would hide the rest.
    elsewhere = _feed(*(_store(i, url=f"https://jobs.example.com/{i}") for i in range(60)))
    assert fold_store_roles(elsewhere) == elsewhere
