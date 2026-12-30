# How Nightjar matches your resume to a job

Every open job gets a score from 0 to 100 for how well your resume backs up what the
posting asks. It runs on your computer: nothing about you is sent anywhere for it.

## What the score is made of

1. **What the posting asks (about two thirds of the score).** Nightjar reads the
   posting's requirements line by line (`app/src/match/asks.ts`), and marks each as
   required, preferred, eligibility (degree, dates, visa) or a quality nobody can
   show on a page (team player). Eligibility is handled by For you, not here, and
   qualities are shown but not scored.
   For each requirement it finds the line of your resume that best shows it: the
   tools it names (exact, and what can't be done without them: pandas means Python),
   and what it means, using a small text model. A line from a job or project counts
   fully, one in a skills list or a course less. A line that copies the posting's own
   words counts for less than a skills list, and never as proof.
2. **How close your background is (about one third).** The resume lines nearest to
   the job's title, and the whole resume against the whole posting.

A posting that lists only one or two requirements is pulled toward the middle, so
meeting its one "Excel" line is not a perfect fit. The number is put on the scale a
careful recruiter would use: 70 and up strong, 50 to 69 good, 30 to 49 some, under 30
weak.

## How it was checked

Against resume and job pairs where Claude marked every requirement with the resume line
that shows it and rated the fit from 1 to 5. The resumes are 76 real sample resumes from
university career centers; the jobs are real internship postings. Settings were tuned on
144 pairs. The final version was then scored once on 72 new pairs, with 18 resumes and
72 jobs it had never seen:

| Fresh 72 pairs | Agrees with the requirement counts | Agrees with the 1-5 fit | Orders one person's jobs right |
|---|---|---|---|
| Keywords (as Jobscan-style tools do) | 0.26 | 0.30 | 72% |
| TF-IDF over the whole text | 0.16 | 0.29 | 68% |
| Whole-document text model | 0.27 | 0.44 | 72% |
| **Nightjar** | **0.52** | **0.62** | **85%** |

A second fresh set, outside software: 45 sample resumes from other university career centers
(mechanical, electrical, aerospace, civil, chemical and biomedical, finance, industrial, data) with 175
jobs, 3 in each person's field and 1 outside it:

| 175 pairs, outside software | Agrees with the requirement counts | Agrees with the 1-5 fit | Orders one person's jobs right |
|---|---|---|---|
| Keywords | 0.48 | 0.41 | 65% |
| TF-IDF over the whole text | 0.46 | 0.48 | 73% |
| Whole-document text model | 0.35 | 0.40 | 72% |
| **Nightjar** | **0.62** | **0.72** | **88%** |

Its first run found two gaps (tools outside software it didn't know, like ArcGIS, Civil 3D or HPLC,
and "Word/Excel/PowerPoint" written as one), fixed since; the numbers above include those fixes, and
the earlier sets were checked again so none got worse. Civil is the weakest field (fit 0.54), partly
because the feed files some non-civil jobs under civil.

Against people instead of Claude: no public set has real recruiters judging real resumes. On the
closest one (TalentCLEF 2026, expert labels, synthetic resumes), ranking jobs for a person, Nightjar
scored 0.978 AUC, keywords 0.57.

"Agrees" is rank correlation (1 is perfect, 0 is none). "Orders right" counts pairs of one
person's jobs put in the same order as the 1-5 rating.

Also checked without Claude, on the same 144 pairs: pasting every requirement into a
resume as bullets adds about 3 points on average and 18 at most (keyword tools would
give 100); changing bullets and spacing moves no score; removing the lines that proved
a requirement lowers the score in 7 of 10 cases. A posting with nothing to check
scores 59 at most, and one with only one or two requirements 69 at most, so "strong"
always means requirements were checked and met. A job's title on the resume can count
as "partly", never as "shown".

Across 76 resumes and 1,407 jobs, 38% of each person's top 10 are in their own field
(TF-IDF 34%, keywords 17%), with field labels set by hand and strict.

Limits: the requirement marks come from Claude, not recruiters, and no score here is
shown to predict interviews. The tracker can check that later against real outcomes.

## The text model

[all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
(Apache-2.0), in the quantized ONNX copy by [Xenova](https://huggingface.co/Xenova/all-MiniLM-L6-v2),
run by [Transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0)
and [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT).
`npm run model` fetches it into `app/public/` and checks it against fixed fingerprints.
Without it the match falls back to shared words, which is less sharp.
