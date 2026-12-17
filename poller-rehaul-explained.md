# Poller rehaul, explained from zero

Research and explanation from Dec 5, 2026, kept word for word. The condensed version for Claude sessions is in `HANDOFF.md` section 11.

---

## 1. The basics

**ATS (applicant tracking system).** Software companies use to post jobs: Greenhouse, Lever, Ashby, Workday, SmartRecruiters and others. Every company's job board lives on one of these.

**Public job board APIs.** Most ATSes expose a free, no-login JSON endpoint listing a company's open jobs:
- **Greenhouse:** `boards-api.greenhouse.io/v1/boards/{company}/jobs?content=true`. All jobs plus full descriptions in one request, with an `updated_at` per job.
- **Lever:** `api.lever.co/v0/postings/{company}?mode=json`. Descriptions included, no timestamps.
- **Ashby:** `api.ashbyhq.com/posting-api/job-board/{company}`. Descriptions included, plus `publishedAt`.
- **SmartRecruiters:** a paged list. Descriptions need one extra request per job.
- **Workday:** no official public docs. It's an internal endpoint that returns about 20 jobs per page and needs one request per job for the details. Very expensive, and the 429 rate-limit errors you keep seeing come from here.

**Polling (or crawling).** Asking each board "what's open now?" on a schedule.

**Discovery.** Knowing which boards exist in the first place, i.e. that Figma is `boards.greenhouse.io/figma`. This is the real reason the poller "misses a lot". You poll 435 boards; aggregators poll thousands.

**Change detection.** Figuring out what's new, changed or gone by comparing this run to the last one (IDs plus a content hash).

**Closure detection.** A job missing from a board is closed. But only trust that if the fetch was complete. A half-failed fetch must never close jobs, which is what the drop guard protects against.

**Sync.** How each copy of the app gets the data:
- **Snapshot:** the full dataset at one point in time.
- **Delta (change feed):** only what changed since version N.
- **Lazy loading:** fetch heavy parts like descriptions only when needed.
- **Progressive first load:** show the first screen of jobs before the rest has downloaded.

---

## 2. What we measured in your current system

- **Your repo is huge.**
  - `.git` is 4.6 GB, from 492 commits, 20 of which are poll commits from the last 7 days alone.
  - `data/feed` is 335 MB and `feed.json` is 70 MB.
  - Every poll commits regenerated data into git history. That's why your Mac pull was 430 MB, and it only grows.
- **Shards are split by source, so one change re-downloads a whole file.** One new Simplify job means the app downloads the entire 17 MB `simplify.json` again. A real delta would be a few KB.
- **GitHub cron is unreliable by design.** GitHub's docs say scheduled runs "can be delayed during periods of high loads" and that "some queued jobs may be dropped". That's your ~6 runs a day instead of 96.
- **One batch, one budget.** Slow Workday boards ate the time budget and starved the cheap boards. We patched it, but the shape is wrong.
- **The list of boards is a hand-edited YAML file.** New companies only appear when someone adds them by hand.

---

## 3. How others do it

- **Simplify:** the crawler is private. Their public repo only receives `listings.json` commits from a Simplify bot about every 30 minutes, and humans add jobs through GitHub issue forms. Each listing carries `active`, `date_posted` and `date_updated`, and closed jobs are flagged `active: false` rather than deleted. Today that's 17,742 entries, 5,154 of them active.
- **SpeedyApply:** the real data lives in a Supabase database, and the GitHub repo is only a rendered view of it.
- **ApplyTwin:** no central server at all. Each user's own machine scans about 600 boards plus the community lists, in parallel threads, every couple of minutes.
  - Pros: always fresh, and no infrastructure to run.
  - Cons: every user hits every ATS (multiplying rate limits), the first scan is slow, users see different data, and there's no shared closure history.
- **hiring.cafe:** claims thousands of company career pages across 40+ ATSes. That's big infrastructure and not free; I couldn't read their own explanation (403), so it's unverified.
- **JobSpy:** scrapes LinkedIn and Indeed, not ATSes. Its own README says those sites are "aggressive with blocking". Not for us.
- **Paid ATS scrapers** (dozens of them on Apify): they hit the same public endpoints we can hit for free. Nothing there worth paying for; we can replicate all of it.

**Lesson:** the winners separate collecting (a private crawler with a database) from publishing (a cheap, static view of the data). We do both inside git, which is the root of the pain.

---

## 4. The recommended design (all free)

```
 trigger (reliable)        collector                    canonical store        publish (static, free CDN)        app
 Cloudflare Worker cron ─▶ GitHub Actions, one job ─▶  nightjar.db (SQLite)  ─▶ GitHub Pages via deploy step:   ─▶ local SQLite
 every 30 min calls        per ATS in parallel          kept as a Release       manifest.json (tiny)               snapshot first,
 workflow_dispatch                                       asset, not in git       snapshot-vN (compact list)         then small deltas,
                                                                                 delta-N files                      descriptions lazily
                                                                                 description packs
```

### A. Trigger
- Keep GitHub Actions: it's unlimited and free for public repos.
- Stop relying on its cron. A free Cloudflare Worker cron (the free plan allows 5) calls the `workflow_dispatch` API every 30 minutes. The Worker only sends one request, so its 10 ms CPU limit doesn't matter. That makes the trigger reliable.
- Alternative: an Oracle Cloud "Always Free" VM running 24/7.
  - Free size: about 2 cores, 12 GB of RAM, and 10 TB/month of outbound data.
  - The catch: Oracle may reclaim VMs that are mostly idle, and you'd be maintaining a server. Not worth it yet.

### B. Collector
- **One job per ATS family,** run in parallel, each with its own time limit, so slow Workday can never starve Greenhouse again.
- **Poll every cheap board on every run.** Greenhouse, Lever, Ashby and SmartRecruiters are one request per company. 435 boards at roughly one request each takes a couple of minutes. The adaptive skipping is what made them stale.
- **Workday: list pass first, details later.**
  - Every run, fetch only the cheap list pages and filter for intern titles.
  - Fetch details only for jobs never seen before, and cache them.
  - Slow down per host so the 429 rate limits stop.
- **Keep:** the existing adapters, the drop guard, the rule of two absent runs before closing, and the dedupe and classification steps.
- **Community lists** (Simplify and similar) stay as backfill. When the same job also comes directly from its ATS, the direct record wins.

### C. Discovery: the coverage fix ("misses a lot")
1. **Mine Simplify's 17k listings.** Their apply URLs reveal ATS board slugs (`jobs.lever.co/{slug}`).
2. **Verify each candidate automatically** with one free API call: does the board return jobs? If so, add it. No YAML pull request needed.
3. **Once a month, query Common Crawl's free URL index** for `boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com` and `*.myworkdayjobs.com`. Then verify and add those too.
4. **The list of boards becomes a table** that grows by itself. `companies.yaml` survives only for manual overrides, like "always prioritize this company".

### D. Storage: one place, out of git
- **The canonical store is `nightjar.db`,** a SQLite file holding postings, source health and history.
- **Between runs, the collector keeps it as a GitHub Release asset** (free). It downloads the file, updates it, and uploads it again. A concurrency lock stops two runs from colliding.
- **Publish with Pages' artifact deploy** (`actions/deploy-pages`). The site is deployed without committing anything to git, so the repo stops growing.
- **Pages limits:** 100 GB/month bandwidth and a 1 GB site, both plenty. At a 3–5 MB snapshot, that's about 20k fresh installs a month before you'd even notice.
- **Optional later:** Cloudflare R2. Free tier: 10 GB storage, 10M reads/month, free egress. But it needs a custom domain (about $10/year) to cache well, and Pages is enough for now.

### E. App sync: what you described, by name
This is "snapshot + delta sync" plus "lazy loading". Published files:
- **`manifest.json`** (about 1 KB): current version, snapshot file and hash, and the list of available deltas.
- **`snapshot-vN`:** a compact list of every job (ID, title, company, location, dates, tags), no descriptions, ordered newest first and split into chunks.
- **`delta-N`:** what changed in run N: added, updated and closed IDs. Typically a few KB. About 7 days of deltas are kept.
- **Description packs:** fetched only when you open a job, or prefetched quietly in the background.

The app's side:
1. **First launch:** download chunk 0 of the snapshot (the newest jobs), show the screen right away, and fill in the remaining chunks in the background. That's the progressive first load.
2. **Every later check:** download the manifest. Same version? Done. A few versions behind? Apply the deltas in one database transaction. Too far behind? Re-download the snapshot.
3. **The UI always reads from local SQLite,** so it's instant and works offline.

This beats ApplyTwin's model: one shared, consistent dataset, with near-zero cost per user and no ATS hammering by every client.

**Later on top of this:** the "fast lane" from the earlier plan. The app itself checks your watched companies every few minutes, so what you care about is the freshest of all.

---

## 5. Things to watch
- **Workday:** its endpoint is undocumented and can change. It stays the most fragile source.
- **Common Crawl:** it only captures a sample of the web, so it will miss some boards. Use it as one input, not the whole answer.
- **Terms of service:** public APIs, polled politely, are standard practice. Avoid LinkedIn and Indeed.
- **The 4.6 GB history:** cleaning it means rewriting git history, a separate, destructive step. It only needs doing once, after the new system is live, and only with your go-ahead.

---

## 6. Suggested order (when we start coding)
1. **Publishing format** (manifest, snapshot, deltas) + Pages artifact deploy + stop committing data. Fixes repo bloat and app download size first.
2. **App sync rewrite:** delta apply, progressive first load, lazy descriptions.
3. **Collector rework:** external trigger, parallel per-ATS jobs, poll all cheap boards, Workday list-first.
4. **Automatic discovery:** Simplify URL mining, Common Crawl, auto-verification.
5. **Afterwards:** the description and highlights consistency work you mentioned.

**Sources:**
- [GitHub Actions schedule event docs](https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#schedule)
- [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html)
- [Lever Postings API](https://github.com/lever/postings-api)
- [Ashby posting API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- [SmartRecruiters Posting API](https://developers.smartrecruiters.com/docs/posting-api)
- [Common Crawl index](https://index.commoncrawl.org/)
- [CDX Server API](https://github.com/webrecorder/pywb/wiki/CDX-Server-API)
- [JobSpy](https://github.com/speedyapply/JobSpy)
- [sql.js-httpvfs](https://phiresky.github.io/blog/2021/hosting-sqlite-databases-on-github-pages/)
- [sqlite3_rsync](https://sqlite.org/rsync.html)
- [Litestream](https://litestream.io/how-it-works/)
- [MDN conditional requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Conditional_requests)
- [SimplifyJobs Summer2026 repo](https://github.com/SimplifyJobs/Summer2026-Internships)
- [Simplify repo architecture (unofficial docs)](https://mintlify.com/SimplifyJobs/Summer2026-Internships/maintainers/architecture)
- [best open-source job scrapers (Scrapfly)](https://scrapfly.io/blog/posts/best-open-source-job-scrapers)
- [Apify ATS scrapers](https://apify.com/actorworks/ats-jobs-scraper)

---

## 7. Why the old system is bad (or is it?)

Short answer: the old system is half good. The parts that talk to job sites are solid. The parts that decide when to run, where the data lives, and how the app gets it are what hurt you.

### What's actually good (keep it)
- **Adapters for each job site** (Greenhouse, Lever, Ashby, Workday, iCIMS, USAJOBS…). They handle each site's quirks: pagination, location parsing, Workday detail calls. That's the hardest-won code, and it works.
- **Safety rules.**
  - A job only closes after it's missing on 2 runs in a row.
  - A half-failed fetch never closes jobs.
  - The drop guard catches a source suddenly losing half its jobs.
  - Most hobby scrapers get this wrong and show closed jobs, or delete real ones.
- **Filtering and classification:** intern/new-grad only, US only, role categories, dedupe. Real product logic.
- **Tests:** about 1,280 poller tests. A rebuild can reuse most of them.

### What's bad, and why

**1. It runs on a timer GitHub doesn't promise to honor.**
- GitHub's docs say scheduled runs get delayed or dropped under load. You planned 96 runs a day and got about 6.
- Result: jobs show up hours late. For internships, where early applicants win, that's the core product failing.

**2. Every run is one big batch with one shared time budget.**
- All 435 boards run inside one job. Slow Workday boards ate the budget, so cheap Greenhouse/Ashby boards got skipped for up to 48 hours.
- I patched it last week (12h cap), but that's a bandage on a bad shape. One slow source can still drag the others.

**3. The data lives inside git.**
- Every poll commits about 70 MB of regenerated JSON. Measured:
  - `.git` is 4.6 GB.
  - Your Mac pull was 430 MB.
  - It grows forever.
- Git is built for code history, not a database that rewrites itself every 30 minutes. It also caused your rebase conflicts: the bot and you were both editing the same data files.

**4. The app downloads far more than changed.**
- Data is split by source: one big file per ATS. Simplify's file is 17 MB. One new Simplify job means every app re-downloads all 17 MB.
- A proper design sends only what changed: a few KB.

**5. Coverage depends on a hand-edited list.**
- The poller only knows boards someone typed into `companies.yaml` (435 of them). Thousands of companies hire interns.
- New companies only appear when someone edits the file. That's the "misses a lot".

**6. The health checks fought the design.**
- Adaptive skipping made sources look stale. The "any source imperfect = fail" rule made every run red. The drop guard could get stuck forever.
- Each was patched separately, but they came from one root cause: the pieces were bolted on over time, not designed together.

### Verdict
- **The engine** (the adapters and the safety rules) is good.
- **The chassis** (cron triggers, the single batch, data in git, per-source files, the manual company list) is the problem. It explains nearly every failure you've hit: late jobs, red runs, huge pulls, merge conflicts, slow app sync and missing companies.

So it's not "throw everything away". Keep the engine, replace the chassis. That's faster than a true from-scratch rewrite, and it keeps the parts that took months to get right.
