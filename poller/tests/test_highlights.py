"""Highlights: every field has a fallback, and accuracy on hand-labeled postings holds."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from poller.highlights import HIGHLIGHTS_VERSION, attach_highlights, build_highlights
from poller.highlights.oneline import LIMIT, one_line
from poller.highlights.requirements import extract_requirements
from poller.highlights.rules import clean, extract_duties, extract_pay, sentences
from poller.models import Posting

FIXTURES = Path(__file__).parent / "fixtures" / "highlights"


def posting(text: str, **changes: Any) -> Posting:
    base: dict[str, Any] = dict(
        id="p1",
        company="Acme",
        company_slug="acme",
        title="Software Engineering Intern",
        location="Austin, TX",
        locations=["Austin, TX"],
        url="https://example.com/1",
        source="greenhouse",
        source_job_id="1",
        ats="greenhouse",
        posted_at=None,
        first_seen_at="2026-12-01T00:00:00Z",
        last_seen_at="2026-12-01T00:00:00Z",
        description_text=text,
    )
    base.update(changes)
    return Posting(**base)


DESCRIPTION = """About the role
What you'll do
- Design and build backend services in Python
- Write tests and review code for production releases
Qualifications
- Currently pursuing a BS or MS in Computer Science, graduating between December 2027 and June 2028
- Experience with SQL and Python
- Familiarity with AWS or another cloud platform
- Strong communication skills
This is a hybrid role, 3 days per week in our Austin office.
We are unable to sponsor visas for this position.
The pay range for this internship is $40 - $48 per hour.
"""


class TestFields:
    def test_a_full_posting(self) -> None:
        h = build_highlights(posting(DESCRIPTION))
        assert h is not None
        assert h["v"] == HIGHLIGHTS_VERSION
        assert h["responsibilities"] == [
            "Design and build backend services in Python",
            "Write tests and review code for production releases",
        ]
        assert h["looks_for"][0].startswith("Experience with SQL and Python")
        assert all("communication" not in line for line in h["looks_for"])  # filler is left out
        assert h["grad"] == "Graduating December 2027 – June 2028"
        assert h["degrees"] == ["BS", "MS"]
        assert h["majors"] == ["computer science"]
        assert h["auth"] == "no_sponsorship"
        assert h["mode"] == "hybrid"
        assert h["pay"] == {"min": 40.0, "max": 48.0, "unit": "hour", "estimated": False}

    def test_nothing_stated_means_every_field_is_left_out(self) -> None:
        h = build_highlights(posting("We are a fast-growing company. Join us!"))
        assert h is not None
        assert set(h) == {"v", "src"}

    def test_no_description_means_no_highlights(self) -> None:
        assert build_highlights(posting("")) is None
        assert attach_highlights(posting("   ")).highlights is None

    def test_the_job_boards_own_work_mode_wins(self) -> None:
        h = build_highlights(posting(DESCRIPTION, workplace_type="Remote"))
        assert h is not None and h["mode"] == "remote"


class TestWorkMode:
    """Real sentences that used to be read the wrong way round."""

    def _mode(self, text: str, **kwargs: Any) -> Any:
        h = build_highlights(posting(text, **kwargs))
        assert h is not None
        return h.get("mode")

    def test_remote_that_means_something_else(self) -> None:
        for text, mode in {
            "This is not a remote opportunity; it is 100% onsite.": "onsite",
            "The location of this role is based onsite in Waltham, MA 5 days per week. "
            "Your manager may grant you approval to work remotely "
            "up to 2 days per week.": "onsite",
            "This position permits interns to work remotely "
            "a maximum of one day per week.": "hybrid",
            "This is an onsite position in Milpitas and is not open to "
            "remote work at this time.": "onsite",
            "Location Requirement: Ability to work 100% onsite in Torrance, CA "
            "(remote or hybrid work will not be considered)": "onsite",
            "Demonstrated ability to work remotely via smartphone or laptop computer.": None,
            "Planet is a global company with employees working remotely world wide.": None,
            "This position can be remote or hybrid.": None,
            "This is a remote internship opportunity, open to students in Ohio.": "remote",
        }.items():
            assert self._mode(text) == mode, text

    def test_a_board_that_says_not_remote_overrules_the_text(self) -> None:
        assert self._mode("You will work remotely.", workplace_type="not_remote") is None
        assert self._mode("This is a hybrid role.", workplace_type="not_remote") == "hybrid"


class TestPay:
    def _pay(self, text: str) -> Any:
        fact = extract_pay(sentences(clean(text)))
        return tuple(fact.value)[:3] if fact and isinstance(fact.value, tuple) else None

    def test_the_same_pay_in_two_units_shows_the_hourly_figure(self) -> None:
        assert self._pay("This internship pays $50.00 per hour ($8,666 per month).") == (
            50.0,
            50.0,
            "hour",
        )

    def test_tiers_in_one_unit_show_as_a_range(self) -> None:
        text = "Pay rates:\n$40/hour for undergraduates\n$50/hour for master's students"
        assert self._pay(text) == (40.0, 50.0, "hour")

    def test_an_amount_with_no_period_is_not_shown(self) -> None:
        assert self._pay("Compensation: $4,000 depending on experience") is None

    def test_implausible_amounts_are_not_shown(self) -> None:
        assert self._pay("Salary Range $0.00 - $1,00,00,000.00") is None

    def test_a_sign_on_bonus_is_not_pay(self) -> None:
        assert self._pay("Eligible for a $25,000 sign-on bonus.") is None


class TestReuse:
    def test_unchanged_descriptions_are_not_read_again(self) -> None:
        first = attach_highlights(posting(DESCRIPTION))
        assert first.highlights is not None
        marked = dict(first.highlights, marker=True)
        again = attach_highlights(
            posting(DESCRIPTION), previous=posting(DESCRIPTION, highlights=marked)
        )
        assert again.highlights == marked

    def test_an_edited_description_is_read_again(self) -> None:
        old = attach_highlights(posting(DESCRIPTION))
        new = attach_highlights(posting(DESCRIPTION + "\nGPA 3.0 required."), previous=old)
        assert new.highlights is not None and old.highlights is not None
        assert new.highlights["src"] != old.highlights["src"]

    def test_a_new_extraction_version_reads_again(self) -> None:
        stale = {"v": HIGHLIGHTS_VERSION - 1, "src": "whatever"}
        fresh = attach_highlights(posting(DESCRIPTION, highlights=stale))
        assert fresh.highlights is not None and fresh.highlights["v"] == HIGHLIGHTS_VERSION


class TestAccuracyOnHandLabeledPostings:
    """13 postings from companies never in the feed, each read in full and labeled by
    hand before the rules ran (.claude/research/highlights). A rule change that makes
    things worse fails here."""

    def test_accuracy_holds(self) -> None:
        postings = json.loads((FIXTURES / "labeled_postings.json").read_text(encoding="utf-8"))
        labels = json.loads((FIXTURES / "labels.json").read_text(encoding="utf-8"))
        shown = right = picks = good_picks = 0
        for key, lab in labels.items():
            raw = postings[int(key)]
            h = build_highlights(posting(raw["description_text"], title=raw["title"])) or {}
            got: dict[str, Any] = {
                "auth": {"us_person": "restricted"}.get(h.get("auth", ""), h.get("auth")),
                "mode": h.get("mode"),
                "degree": sorted(h.get("degrees", [])),
            }
            for field in ("auth", "mode"):
                if got[field] is not None:
                    shown += 1
                    right += got[field] in lab[field]
            if got["degree"]:
                shown += 1
                right += got["degree"] in lab["degree"]
            pay = h.get("pay")
            if pay:
                shown += 1
                want = lab["pay"]
                right += bool(want) and abs(pay["min"] - want[0]) < 0.5 and pay["unit"] == want[2]
            for line in extract_requirements(raw["description_text"]):
                picks += 1
                good_picks += any(
                    a.lower() in line.lower() or line.lower().startswith(a.lower()[:22])
                    for a in lab["req"]
                )
        assert shown >= 20
        assert right / shown >= 0.9, f"facts right when shown: {right}/{shown}"
        assert good_picks / picks >= 0.85, f"requirement picks wanted: {good_picks}/{picks}"


class TestOneLine:
    """Real feed lines that used to be chopped with an ellipsis."""

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            (
                "Partner with engineering, policy, and business development teams to distill "
                "complex nuclear and national security topics into clear messaging",
                "Partner with engineering, policy, and business development teams",
            ),
            (
                "Track employee certifications and training completion records to identify "
                "upcoming renewals, expired certifications, and outstanding requirements",
                "Track employee certifications and training completion records",
            ),
            (
                "Experience coding in programming languages, such as Java, C++, Python, "
                "TypeScript, JavaScript, Go, Rust, Kotlin and other similar languages",
                "Experience coding in programming languages, such as Java, C++, Python, "
                "TypeScript, JavaScript and Go",
            ),
            (
                "As a Pharmacy Grad Intern, you will help support our team's goals and contribute "
                "to the success of our pharmacy operations across the region",
                "Help support our team's goals",
            ),
            ("You will build data pipelines in Python.", "Build data pipelines in Python"),
        ],
    )
    def test_keeps_the_point_in_the_companys_words(self, text: str, expected: str) -> None:
        line = one_line(text)
        assert line is not None and len(line) <= LIMIT
        assert line == expected or (len(expected) < 32 and line.startswith(expected))

    def test_refuses_to_drop_a_word_that_changes_the_meaning(self) -> None:
        text = (
            "Experience with embedded firmware development on ARM microcontrollers and real-time "
            "operating systems, which is not required for this position"
        )
        assert one_line(text) is None


class TestAnyHeading:
    """A description with bullets has highlights whatever its headings are called."""

    def test_duties_under_an_unknown_heading(self) -> None:
        text = (
            "Your Summer\n\n- Build dashboards for the operations team\n"
            "- Analyze supplier data and report findings\n\nPerks\n\n- Enjoy free lunch every day\n"
        )
        assert extract_duties(text, 2) == [
            "Build dashboards for the operations team",
            "Analyze supplier data and report findings",
        ]

    def test_duties_written_as_a_paragraph(self) -> None:
        text = (
            "Responsibilities: Support the team in preparing datasets for analysis. "
            "Contribute to the testing of predictive models."
        )
        assert extract_duties(text, 2) == [
            "Support the team in preparing datasets for analysis",
            "Contribute to the testing of predictive models",
        ]

    def test_requirements_under_an_unknown_heading_but_never_from_perks(self) -> None:
        text = (
            "The Person\n\n- Experience with Python and SQL\n- Knowledge of circuit design\n\n"
            "What you'll gain\n\n- Knowledge of our products and markets\n"
        )
        assert extract_requirements(text) == [
            "Experience with Python and SQL",
            "Knowledge of circuit design",
        ]


# Real wording, one line per company. CPT, OPT: True accepted, False refused, None not said.
@pytest.mark.parametrize(
    ("text", "cpt", "opt"),
    [
        (
            "This is not a position for which sponsorship will be provided. Individuals "
            "with temporary visas such as E, F-1(including those with OPT or CPT) , H-1, "
            "H-2, L-1, B, "
            "J or TN, or who need sponsorship for work authorization now or in the future, are not "
            "eligible for hire.",
            False,
            False,
        ),
        (
            "- This role is not eligible for CPT, OPT or sponsorship now or in the future",
            False,
            False,
        ),
        ("This position is not eligible for F-1 or J-1 students.", False, False),
        (
            "Work visa sponsorship is not available for this role. This includes participation in "
            "Curricular Practical Training (CPT), Optional Practical Training (OPT).",
            False,
            False,
        ),
        (
            "Illumio does not provide immigration sponsorship; however, candidates "
            "including eligible "
            "F-1 students who obtain appropriate CPT or OPT authorization, may be considered.",
            True,
            True,
        ),
        (
            "Work authorization in the United States is required (CPT/OPT is accepted) - visa "
            "sponsorship is unavailable",
            True,
            True,
        ),
        ("We accept students eligible for CPT/OPT and we sponsor work visas.", True, True),
        (
            "Open to candidates authorized to work without sponsorship, or who will be "
            "authorized to "
            "work through F-1 Curricular Practical Training (CPT). We are unable to support F-1 "
            "Optional Practical Training (OPT) for this internship.",
            True,
            False,
        ),
        ("Not eligible for immigration sponsorship (e.g., H-1B, TN, F-1 OPT).", None, False),
        ("We offer competitive pay and support CPT.", True, None),
        # Not a rule for every student, or not about visas at all.
        ("We will not provide sponsorship or participate in STEM OPT.", None, None),
        ("Not sponsoring visas (including transitions from F-1 CPT/OPT status).", None, None),
        ("F1 Visa on CPT accepted only for masters-level students.", None, None),
        ("Run post-training (CPT, SFT, RL) and report the F1 score.", None, None),
        ("We are unable to sponsor visas for this position.", None, None),
    ],
)
def test_student_visas_are_read_apart_from_sponsorship(
    text: str, cpt: bool | None, opt: bool | None
) -> None:
    h = build_highlights(posting(text))
    assert h is not None
    assert (h.get("cpt"), h.get("opt")) == (cpt, opt)
