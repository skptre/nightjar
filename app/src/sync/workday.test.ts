import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWorkdayBoard, SEARCH_MIN_TOTAL, SEARCH_TERMS, WorkdayBotCheck, workdayBoard, workdayJobState } from './workday';

const BOARD = 'acme.wd5.myworkdayjobs.com/Careers';
const API = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers';

interface Raw { title: string; externalPath: string; locationsText: string; bulletFields: string[] }
const job = (n: number, title: string, place = 'Austin, TX'): Raw =>
  ({ title, externalPath: `/job/Austin-TX/Job-${String(n)}_R${String(n)}`, locationsText: place, bulletFields: [`R${String(n)}`] });

/** A Workday board behind fetch: loose search like Workday's, job lookups, optional bot check. */
function fakeBoard(jobs: Raw[], options: { challenge?: boolean; broad?: string; usOnly?: number; details?: Record<string, unknown> } = {}) {
  const searches: string[] = [];
  let requests = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests++;
    if (options.challenge) return new Response('<html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    if (url === `${API}/jobs` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { searchText: string; offset: number; limit: number; appliedFacets: Record<string, string[]> };
      const text = body.searchText.toLowerCase();
      if (text) searches.push(text);
      const us = body.appliedFacets.locationCountry?.[0] === 'usa-id';
      if (text && text === options.broad && us && options.usOnly !== undefined) {
        const interns = Array.from({ length: options.usOnly }, (_, n) => job(20_000 + n, `Data Intern ${String(n)}`));
        return Response.json({ total: options.usOnly, jobPostings: interns.slice(body.offset, body.offset + body.limit) });
      }
      if (text && text === options.broad) {
        // Internships all the way to the most Workday lists for one search.
        const many = Array.from({ length: 2020 }, (_, n) => job(10_000 + n, `Student Worker ${String(n)}`));
        const facets = options.usOnly === undefined ? [] : [{ facetParameter: 'locationMainGroup', values: [{ facetParameter: 'locationCountry',
          values: [{ descriptor: 'Canada', id: 'can-id' }, { descriptor: 'United States of America', id: 'usa-id' }] }] }];
        return Response.json({ total: 2000, jobPostings: many.slice(body.offset, body.offset + body.limit), facets });
      }
      const hits = jobs.filter((j) => !text || j.title.toLowerCase().includes(text));
      return Response.json({ total: hits.length, jobPostings: hits.slice(body.offset, body.offset + body.limit) });
    }
    const path = url.startsWith(API) ? url.slice(API.length) : '';
    if (path in (options.details ?? {})) return Response.json(options.details![path]);
    return Response.json({ errorCode: 'S21' }, { status: 404 });
  }));
  return { searches, requests: () => requests };
}

/** Runs a read with the pauses between requests skipped. */
async function fast<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  let done = false;
  const result = work().finally(() => { done = true; });
  result.catch(() => undefined); // the caller sees the failure; the loop below must not
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return result;
}

function board(total = 300): Raw[] {
  const jobs = Array.from({ length: total }, (_, n) => job(n, 'Software Engineer'));
  jobs[1] = job(1, 'Software Engineering Intern');
  jobs[2] = job(2, 'Finance Summer Analyst');
  jobs[3] = job(3, 'Hardware Intern', '3 Locations');
  return jobs;
}

describe('Workday from this computer', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('reads a big board by internship search', async () => {
    const fake = fakeBoard(board(), { details: { '/job/Austin-TX/Job-3_R3': { jobPostingInfo: { title: 'Hardware Intern', location: 'Boise, ID', additionalLocations: ['San Jose, CA'], posted: true } } } });
    const jobs = await fast(() => readWorkdayBoard(BOARD));
    expect(jobs.map((j) => j.title).sort()).toEqual(['Finance Summer Analyst', 'Hardware Intern', 'Software Engineering Intern']);
    expect(fake.searches).toEqual([...SEARCH_TERMS]);
    expect(fake.requests()).toBeLessThan(15); // a whole read is 15 pages
    const hw = jobs.find((j) => j.title === 'Hardware Intern')!;
    expect(hw.locations).toEqual(['Boise, ID', 'San Jose, CA']); // "3 Locations" looked up
    expect(hw.url).toBe('https://acme.wd5.myworkdayjobs.com/Careers/job/Austin-TX/Job-3_R3');
    expect(hw.jobId).toBe('Job-3_R3');
  });

  it('reads a small board whole', async () => {
    const fake = fakeBoard(board(SEARCH_MIN_TOTAL));
    expect(await fast(() => readWorkdayBoard(BOARD))).toHaveLength(SEARCH_MIN_TOTAL);
    expect(fake.searches).toEqual([]);
  });

  it('reads a word with too many internships worldwide for the US alone', async () => {
    fakeBoard(board(), { broad: 'student', usOnly: 40 });
    const found = await fast(() => readWorkdayBoard(BOARD));
    expect(found.filter((j) => j.title.startsWith('Data Intern'))).toHaveLength(40);
  });

  it('reads a board whole when a word overflows and it has no country filter', async () => {
    fakeBoard(board(), { broad: 'student' });
    expect(await fast(() => readWorkdayBoard(BOARD))).toHaveLength(300);
  });

  it('leaves a board too big for one pass to the hourly collector', async () => {
    fakeBoard(board(1500), { broad: 'student' });
    await expect(fast(() => readWorkdayBoard(BOARD))).rejects.toThrow('more jobs than a pass reads');
  });

  it('stops a loose word once its internships run out', async () => {
    // Ranked: the interns first, then the "International" jobs "intern" also matches.
    const jobs = [...Array.from({ length: 25 }, (_, n) => job(n, `Software Intern ${String(n)}`)),
      ...Array.from({ length: 600 }, (_, n) => job(25 + n, 'International Sales Manager'))];
    const fake = fakeBoard(jobs);
    const found = await fast(() => readWorkdayBoard(BOARD));
    expect(found.filter((j) => j.title.startsWith('Software Intern'))).toHaveLength(25);
    expect(fake.requests()).toBeLessThan(15); // every "intern" match would be 31 pages
  });

  it('leaves a board alone when it answers with a bot check', async () => {
    fakeBoard(board(), { challenge: true });
    await expect(readWorkdayBoard(BOARD)).rejects.toBeInstanceOf(WorkdayBotCheck);
  });

  it('knows whether a job no search found is still posted', async () => {
    fakeBoard([], { details: {
      '/job/Austin-TX/Open_R1': { jobPostingInfo: { title: 'Intern', posted: true } },
      '/job/Austin-TX/Unposted_R2': { jobPostingInfo: { title: 'Intern', posted: false } },
    } });
    const at = (path: string): string => `https://acme.wd5.myworkdayjobs.com/en-US/Careers${path}`;
    expect(await workdayJobState(at('/job/Austin-TX/Open_R1'))).toBe('open');
    expect(await workdayJobState(at('/job/Austin-TX/Unposted_R2'))).toBe('gone');
    expect(await workdayJobState(at('/job/Austin-TX/Gone_R3'))).toBe('gone');
    expect(await workdayJobState('https://example.com/job/x')).toBe('unknown');
  });

  it('never closes a job it could not check', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
    expect(await workdayJobState('https://acme.wd5.myworkdayjobs.com/Careers/job/Austin-TX/X_R1')).toBe('unknown');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await workdayJobState('https://acme.wd5.myworkdayjobs.com/Careers/job/Austin-TX/X_R1')).toBe('unknown');
  });

  it('only takes Workday board tokens', () => {
    expect(workdayBoard(BOARD)).toEqual({ host: 'acme.wd5.myworkdayjobs.com', tenant: 'acme', site: 'Careers' });
    expect(workdayBoard('evil.com/Careers')).toBeNull();
    expect(workdayBoard('acme.wd5.myworkdayjobs.com/Careers/extra')).toBeNull();
  });
});
