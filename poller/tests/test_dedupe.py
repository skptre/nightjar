from __future__ import annotations

import dataclasses

from poller.dedupe import _company_key, dedupe_postings
from poller.models import Posting, compute_posting_id

NOW = "2026-08-11T12:00:00Z"
EARLIER = "2026-08-10T08:00:00Z"


def _posting(
    source: str = "greenhouse",
    company_slug: str = "acme",
    source_job_id: str = "100",
    title: str = "Software Engineering Intern",
    location: str = "New York, NY",
    locations: list[str] | None = None,
    first_seen_at: str = NOW,
    last_seen_at: str = NOW,
    url: str | None = None,
) -> Posting:
    posting_id = compute_posting_id(source, company_slug, source_job_id)
    return Posting(
        id=posting_id,
        company="Acme Corp",
        company_slug=company_slug,
        title=title,
        location=location,
        locations=locations if locations is not None else [location] if location else [],
        url=url or f"https://example.com/jobs/{source_job_id}",
        source=source,
        source_job_id=source_job_id,
        ats=source,
        posted_at=None,
        first_seen_at=first_seen_at,
        last_seen_at=last_seen_at,
    )


class TestTrueDuplicate:
    def test_same_title_different_source_merged(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1")
        lever = _posting(source="lever", source_job_id="2")
        result = dedupe_postings([gh, lever])
        assert len(result) == 1

    def test_canonical_is_greenhouse(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1")
        lever = _posting(source="lever", source_job_id="2")
        result = dedupe_postings([gh, lever])
        assert result[0].source == "greenhouse"

    def test_merged_from_populated(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1")
        lever = _posting(source="lever", source_job_id="2")
        result = dedupe_postings([gh, lever])
        assert lever.id in result[0].merged_from

    def test_first_seen_at_is_earliest(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1", first_seen_at=NOW)
        lever = _posting(source="lever", source_job_id="2", first_seen_at=EARLIER)
        result = dedupe_postings([gh, lever])
        assert result[0].first_seen_at == EARLIER

    def test_first_seen_at_earliest_regardless_of_order(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1", first_seen_at=EARLIER)
        lever = _posting(source="lever", source_job_id="2", first_seen_at=NOW)
        result = dedupe_postings([gh, lever])
        assert result[0].first_seen_at == EARLIER


class TestNearMiss:
    def test_different_titles_not_merged(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1", title="Backend Engineer")
        b = _posting(source="lever", source_job_id="2", title="Frontend Engineer")
        result = dedupe_postings([a, b])
        assert len(result) == 2

    def test_similar_but_below_threshold(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1", title="Software Engineer Intern")
        b = _posting(source="lever", source_job_id="2", title="Software Engineer Full-Time")
        result = dedupe_postings([a, b])
        assert len(result) == 2


class TestDifferentCompany:
    def test_same_title_different_company_not_merged(self) -> None:
        a = _posting(source="greenhouse", company_slug="acme", source_job_id="1")
        b = _posting(source="lever", company_slug="globex", source_job_id="2")
        result = dedupe_postings([a, b])
        assert len(result) == 2

    def test_exact_application_url_merges_registry_aliases(self) -> None:
        direct = _posting(
            source="greenhouse",
            company_slug="imc-trading",
            source_job_id="123",
            url="https://boards.greenhouse.io/imc/jobs/123?gh_src=direct",
        )
        aggregate = _posting(
            source="simplify",
            company_slug="imc",
            source_job_id="other-id",
            url="https://boards.greenhouse.io/imc/jobs/123?utm_source=simplify",
        )
        aggregate = dataclasses.replace(aggregate, ats="greenhouse")

        result = dedupe_postings([aggregate, direct])

        assert len(result) == 1
        assert result[0].source == "greenhouse"

    def test_exact_url_keeps_aggregator_eligibility_metadata(self) -> None:
        direct = _posting(
            source="greenhouse",
            company_slug="acme",
            source_job_id="123",
            url="https://job-boards.greenhouse.io/acme/jobs/123",
        )
        aggregate = dataclasses.replace(
            _posting(
                source="simplify",
                company_slug="acme-inc",
                source_job_id="aggregate-id",
                url="https://job-boards.greenhouse.io/acme/jobs/123",
            ),
            ats="greenhouse",
            source_metadata={
                "degrees": ["Bachelor's"],
                "sponsorship": "Offers Sponsorship",
            },
        )

        result = dedupe_postings([direct, aggregate])

        assert result[0].source_metadata is not None
        assert result[0].source_metadata["degrees"] == ["Bachelor's"]
        assert result[0].source_metadata["sponsorship"] == "Offers Sponsorship"


class TestCanonicalPreference:
    def test_ashby_vs_greenhouse_greenhouse_wins(self) -> None:
        ashby = _posting(source="ashby", source_job_id="1")
        gh = _posting(source="greenhouse", source_job_id="2")
        result = dedupe_postings([ashby, gh])
        assert len(result) == 1
        assert result[0].source == "greenhouse"
        assert ashby.id in result[0].merged_from

    def test_lever_vs_ashby_lever_wins(self) -> None:
        ashby = _posting(source="ashby", source_job_id="1")
        lever = _posting(source="lever", source_job_id="2")
        result = dedupe_postings([ashby, lever])
        assert len(result) == 1
        assert result[0].source == "lever"

    def test_unknown_source_vs_greenhouse(self) -> None:
        unknown = _posting(source="simplify", source_job_id="1")
        gh = _posting(source="greenhouse", source_job_id="2")
        result = dedupe_postings([unknown, gh])
        assert len(result) == 1
        assert result[0].source == "greenhouse"


class TestSingleSource:
    def test_all_postings_pass_through(self) -> None:
        postings = [
            _posting(source="greenhouse", source_job_id="1", title="SWE Intern"),
            _posting(source="greenhouse", source_job_id="2", title="ML Intern"),
            _posting(source="greenhouse", source_job_id="3", title="Data Intern"),
        ]
        result = dedupe_postings(postings)
        assert len(result) == 3

    def test_same_source_same_title_not_merged(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1")
        b = _posting(source="greenhouse", source_job_id="2")
        result = dedupe_postings([a, b])
        assert len(result) == 2


class TestLocationOverlap:
    def test_both_empty_location_matches(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1", location="", locations=[])
        b = _posting(source="lever", source_job_id="2", location="", locations=[])
        result = dedupe_postings([a, b])
        assert len(result) == 1

    def test_overlapping_location_matches(self) -> None:
        a = _posting(
            source="greenhouse",
            source_job_id="1",
            location="NYC",
            locations=["NYC", "SF"],
        )
        b = _posting(source="lever", source_job_id="2", location="NYC", locations=["NYC"])
        result = dedupe_postings([a, b])
        assert len(result) == 1

    def test_no_location_overlap_not_merged(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1", location="NYC", locations=["NYC"])
        b = _posting(source="lever", source_job_id="2", location="London", locations=["London"])
        result = dedupe_postings([a, b])
        assert len(result) == 2

    def test_one_empty_one_filled_not_merged(self) -> None:
        a = _posting(source="greenhouse", source_job_id="1", location="", locations=[])
        b = _posting(source="lever", source_job_id="2", location="NYC", locations=["NYC"])
        result = dedupe_postings([a, b])
        assert len(result) == 2


class TestEmptyAndEdgeCases:
    def test_empty_list(self) -> None:
        assert dedupe_postings([]) == []

    def test_single_posting(self) -> None:
        p = _posting()
        result = dedupe_postings([p])
        assert result == [p]

    def test_multiple_companies_independent(self) -> None:
        a1 = _posting(source="greenhouse", company_slug="acme", source_job_id="1")
        a2 = _posting(source="lever", company_slug="acme", source_job_id="2")
        b1 = _posting(
            source="greenhouse",
            company_slug="globex",
            source_job_id="3",
            title="Backend Engineer",
        )
        result = dedupe_postings([a1, a2, b1])
        assert len(result) == 2
        slugs = {p.company_slug for p in result}
        assert "acme" in slugs
        assert "globex" in slugs

    def test_three_way_merge(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1", first_seen_at=NOW)
        lever = _posting(source="lever", source_job_id="2", first_seen_at=EARLIER)
        ashby = _posting(source="ashby", source_job_id="3", first_seen_at=NOW)
        result = dedupe_postings([gh, lever, ashby])
        assert len(result) == 1
        assert result[0].source == "greenhouse"
        assert result[0].first_seen_at == EARLIER
        assert len(result[0].merged_from) == 2


class TestMergedFromAccumulation:
    def test_merged_from_contains_all_discarded_ids(self) -> None:
        gh = _posting(source="greenhouse", source_job_id="1")
        lever = _posting(source="lever", source_job_id="2")
        ashby = _posting(source="ashby", source_job_id="3")
        result = dedupe_postings([gh, lever, ashby])
        assert len(result) == 1
        assert lever.id in result[0].merged_from
        assert ashby.id in result[0].merged_from


class TestSharedLandingUrl:
    def test_two_jobs_on_one_board_sharing_a_careers_url_stay_apart(self) -> None:
        url = "https://careers.example.com/jobs"
        a = _posting(source_job_id="1", title="Software Intern", url=url)
        b = _posting(source_job_id="2", title="Hardware Intern", url=url)
        assert len(dedupe_postings([a, b])) == 2

    def test_the_same_job_from_two_sources_still_merges_by_url(self) -> None:
        url = "https://careers.example.com/jobs?gh_jid=7"
        gh = _posting(source="greenhouse", source_job_id="7", url=url)
        simplify = _posting(source="simplify", source_job_id="s7", title="Other words", url=url)
        assert len(dedupe_postings([gh, simplify])) == 1


class TestRelistedJobs:
    """One job listed twice by the same company (BGE, Atoms, Toyota Research, Dec 2026)."""

    TEXT = "Design roadway plans with senior engineers and prepare drawings for client review. " * 4

    def _bge(self, slug: str, number: int, title: str, text: str) -> Posting:
        job = _posting(
            company_slug=slug,
            source_job_id=f"{slug}-{number}",
            title=title,
            location="2595 Dallas Pkwy., Suite 101, Frisco, Texas 75034",
        )
        return dataclasses.replace(job, company="BGE", description_text=text)

    def test_mirrored_boards_show_each_job_once_even_when_worded_differently(self) -> None:
        titles = ["Transportation, New Grad", "Land Development", "Public Works"]
        main = [self._bge("bgeinc", i, t, f"Main wording {t}") for i, t in enumerate(titles)]
        campus = [self._bge("bgeinccampus", i, t, "Campus copy") for i, t in enumerate(titles)]
        result = dedupe_postings([*campus, *main])
        assert sorted(p.title for p in result) == sorted(titles)
        assert {p.company_slug for p in result} == {"bgeinc"}
        assert {p.id for p in campus} == {alias for p in result for alias in p.merged_from}

    def test_a_student_board_with_its_own_name_is_the_same_company(self) -> None:
        titles = ["Transportation, New Grad", "Land Development", "Public Works"]
        main = [self._bge("bgeinc", i, t, f"Main {t}") for i, t in enumerate(titles)]
        campus = [self._bge("bgeinccampus", i, t, "Campus") for i, t in enumerate(titles)]
        campus = [dataclasses.replace(p, company="BGE Inc.  Campus Recruiting") for p in campus]
        assert len(dedupe_postings([*campus, *main])) == 3
        key = {
            _company_key(dataclasses.replace(main[0], company=name))
            for name in (
                "Atoms",
                "ATOMS Careers page",
                "Atoms Internships",
                "Atoms, Inc. Summer 2027 Internships",
            )
        }
        assert key == {"atoms"}
        school = dataclasses.replace(main[0], company="Auburn University")
        assert _company_key(school) == "auburn university"

    def test_two_openings_on_each_mirror_stay_two(self) -> None:
        titles = ["Transportation", "Transportation", "Land Development", "Public Works"]
        main = [self._bge("bgeinc", i, t, f"a{i}") for i, t in enumerate(titles)]
        campus = [self._bge("bgeinccampus", i, t, f"b{i}") for i, t in enumerate(titles)]
        assert len(dedupe_postings([*main, *campus])) == 4

    def test_separate_openings_with_one_title_are_all_kept(self) -> None:
        jobs = [
            dataclasses.replace(_posting(source_job_id=str(i)), description_text=f"Team {i} work")
            for i in range(5)
        ]
        assert len(dedupe_postings(jobs)) == 5
        assert len(dedupe_postings([_posting(source_job_id=str(i)) for i in range(5)])) == 5

    def test_one_posting_put_up_twice_is_one_row(self) -> None:
        jobs = [
            dataclasses.replace(_posting(source_job_id=str(i)), description_text=self.TEXT)
            for i in range(2)
        ]
        assert len(dedupe_postings(jobs)) == 1
        legal = "Under the San Francisco Fair Chance Ordinance we consider all applicants."
        jobs[1] = dataclasses.replace(jobs[1], description_text=f"{self.TEXT}\n{legal}")
        assert len(dedupe_postings(jobs)) == 1
        elsewhere = dataclasses.replace(jobs[1], location="Austin, TX", locations=["Austin, TX"])
        assert len(dedupe_postings([jobs[0], elsewhere])) == 2

    def test_a_listing_under_another_slug_matches_on_text_known_from_earlier_runs(self) -> None:
        direct = dataclasses.replace(
            _posting(source="lever", company_slug="tri", location="777 A St, Los Altos, CA 94022"),
            description_text=self.TEXT,
        )
        copy = _posting(
            source="simplify", company_slug="toyota", source_job_id="s1", location="Los Altos, CA"
        )
        assert len(dedupe_postings([direct, copy])) == 2
        result = dedupe_postings([copy, direct], {copy.id: self.TEXT})
        assert [p.id for p in result] == [direct.id]
