"""Description tidy-up: readable layout, same wording, safe to repeat."""

from __future__ import annotations

import json
import re
from pathlib import Path

from poller.description_tidy import is_flat, tidy_description

FIXTURES = Path(__file__).parent / "fixtures" / "highlights" / "labeled_postings.json"


class TestCleanUp:
    def test_invisible_characters_and_nbsp(self) -> None:
        assert tidy_description("Python​ and SQL﻿\nㅤ") == "Python and SQL"

    def test_leftover_buttons_and_dividers_are_dropped(self) -> None:
        text = "Build things.\nRead more\nApply Now\n_______\nKeep this line."
        assert tidy_description(text) == "Build things.\nKeep this line."

    def test_markdown_marks_go_but_words_stay_apart(self) -> None:
        assert tidy_description("***Important**: apply early") == "Important : apply early"
        assert tidy_description("Careers Privacy Statement***Keysight is great") == (
            "Careers Privacy Statement Keysight is great"
        )

    def test_a_single_asterisk_footnote_is_kept(self) -> None:
        assert tidy_description("Pay is $20.00*") == "Pay is $20.00*"

    def test_inline_bullets_become_a_list_and_headings_stay_separate(self) -> None:
        text = (
            "What you'll do: • Build APIs • Test code. "
            "What you'll bring: • Python skills • Curiosity"
        )
        assert tidy_description(text) == (
            "What you'll do:\n- Build APIs\n- Test code.\n"
            "What you'll bring:\n- Python skills\n- Curiosity"
        )

    def test_a_long_paragraph_repeated_word_for_word_appears_once(self) -> None:
        para = (
            "We are an equal opportunity employer and value every applicant equally, "
            "always and everywhere."
        )
        assert tidy_description(f"{para}\n\nRole details.\n\n{para}") == f"{para}\n\nRole details."


FLAT_FIELDS = (
    "Location: Bland, Virginia, United States of America Job ID: R0143634 Date Posted: 2026-09-01 "
    "Job Schedule: Full time Remote: No Job Description: "
    + " ".join(f"Sentence {i} explains part of this internship in some detail." for i in range(30))
)
FLAT_LIST = (
    "Position Summary... What you'll do... "
    "Ensures confidentiality of records per company guidelines "
    "Provides pharmacy products to customers in a timely way "
    "Operates registers and related tools daily "
    "Receives and stocks supplies from distribution centers Maintains the pharmacy area properly "
    + "and keeps it clean " * 60
)


class TestReflow:
    def test_fields_keep_their_value_on_the_same_line(self) -> None:
        out = tidy_description(FLAT_FIELDS)
        lines = out.split("\n")
        assert "Location: Bland, Virginia, United States of America" in lines
        assert "Job Schedule: Full time" in lines  # never split into "Job" / "Schedule:"
        assert "Remote: No" in lines
        assert max(len(line) for line in lines) < 700

    def test_a_list_that_lost_its_bullets_gets_them_back(self) -> None:
        out = tidy_description(FLAT_LIST)
        assert "Position Summary..." in out.split("\n")
        assert "- Provides pharmacy products to customers in a timely way" in out.split("\n")

    def test_titles_are_never_split(self) -> None:
        text = ("We support the Customer Experience team and our Customer Experience Works program "
                "across many teams. " * 30)
        assert "\n- " not in tidy_description(text)

    def test_flat_detection(self) -> None:
        assert is_flat(FLAT_FIELDS)
        assert not is_flat("Short.\n\nAnother paragraph.")


GLUED_DUTIES = (
    "What you'll do...\n"
    "Ensures compliance with Company policies and procedures for assigned areas by "
    "analyzing reports and developing action plans for the store team\n"
    "Provides pharmaceutical care to Customers by processing and dispensing "
    "prescription orders under the direction of a Pharmacist\n"
    "Ensures the accuracy of the chemical composition of substances and evaluates "
    "potential chemical interactions and side effects\n"
    "Provides customer service by acknowledging the customer and identifying needs "
    "and assisting with purchasing decisions\n"
    "Maintains confidentiality of documentation and assigned records as required by "
    "Company policies and procedures and applicable laws"
)
GLUED_PROSE = (
    "Northwestern Mutual has been helping families achieve financial security for "
    "nearly 160 years through a distinctive planning approach.\n"
    "With more than $217 billion in assets and more than $1.5 trillion worth of life "
    "insurance protection\n"
    "in force, the company delivers financial security to more than 4.2 million "
    "clients across the country and has been recognized as a top workplace.\n"
    "We do so by attracting and enhancing the engagement of those who bring diverse "
    "perspectives to the work we do every day across our offices and our field.\n"
    "Our people are our greatest strength, and we invest in their growth through "
    "mentorship, training and meaningful work from their very first day with us."
)
NO_STOPS_LIST = (
    "What you'll be doing: "
    + " ".join(
        f"Develop tooling for team {i} across the platform and its services Collaborate "
        f"with partner group {i} on reviews and planning for the coming release cycle"
        for i in range(8)
    )
)


class TestGluedLines:
    def test_glued_duty_lines_become_a_list(self) -> None:
        out = tidy_description(GLUED_DUTIES)
        assert out.count("\n- ") == 5  # every duty line is a bullet
        assert "- Provides pharmaceutical care" in out

    def test_glued_sentences_become_paragraphs_but_wraps_are_joined(self) -> None:
        out = tidy_description(GLUED_PROSE)
        assert "insurance protection in force, the company" in out  # a wrap, joined
        assert out.count("\n\n") == 3  # four paragraphs
        assert "- " not in out  # sentences, not a list

    def test_short_line_groups_are_left_alone(self) -> None:
        text = "Location: Austin\nTeam: Platform\nWe build tools."
        assert tidy_description(text) == text

    def test_hard_wrapped_prose_is_left_alone(self) -> None:
        text = "\n".join(
            ["We are looking for an intern who enjoys building tools and working with"]
            + ["people across the company to solve hard problems for our customers and"] * 8
            + ["partners."]
        )
        assert tidy_description(text) == text

    def test_a_long_line_with_no_full_stops_splits_on_the_wider_word_list(self) -> None:
        out = tidy_description(NO_STOPS_LIST)
        assert out.count("\n- ") >= 14
        assert "- Collaborate with partner group 3" in out


class TestGuarantees:
    def _texts(self) -> list[str]:
        postings = json.loads(FIXTURES.read_text(encoding="utf-8"))
        return [p["description_text"] for p in postings] + [
            FLAT_FIELDS,
            FLAT_LIST,
            GLUED_DUTIES,
            GLUED_PROSE,
            NO_STOPS_LIST,
        ]

    def test_wording_is_never_lost(self) -> None:
        for text in self._texts():
            out = tidy_description(text)
            # Every word of the output comes from the input, in the same order...
            words_in = re.findall(r"[a-z0-9]+", text.lower())
            words_out = re.findall(r"[a-z0-9]+", out.lower())
            it = iter(words_in)
            assert all(word in it for word in words_out), "output has words not in the input order"
            # ...and only junk lines and exact repeats are dropped (a few percent at most).
            assert len(words_out) >= 0.95 * len(words_in)

    def test_tidying_twice_changes_nothing(self) -> None:
        for text in self._texts():
            once = tidy_description(text)
            assert tidy_description(once) == once

    def test_empty_text_is_left_alone(self) -> None:
        assert tidy_description("") == ""
        assert tidy_description("   ") == "   "
