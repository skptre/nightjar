import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { isStudentPosting, isUsLocation } from './hot-watch-filter';
import { boardsFor, mergeHotRows, runHotWatch, type Board, type BoardJob } from './hot-watch';
import { findWatched, toggleWatch, readWatchlist } from '@/hooks/useWatchlist';

describe('feed scope rules on the device', () => {
  it('keeps student roles and drops staff and placeholder jobs', () => {
    expect(isStudentPosting('Software Engineering Intern (Summer 2027)')).toBe(true);
    expect(isStudentPosting('2027 June Co-Op - Engineering')).toBe(true);
    expect(isStudentPosting('Engineer I - New Grad')).toBe(true);
    expect(isStudentPosting('Data Analyst', 'Internship')).toBe(true);
    expect(isStudentPosting('Senior Software Engineer')).toBe(false);
    expect(isStudentPosting('Campus Recruiter')).toBe(false);
    expect(isStudentPosting('Internship Program Manager')).toBe(false);
    expect(isStudentPosting('Campus Test Job - Intern')).toBe(false);
  });

  it('judges each location on its own, country last', () => {
    expect(isUsLocation('San Francisco, CA')).toBe(true);
    expect(isUsLocation('Remote - United States')).toBe(true);
    expect(isUsLocation('Kalamazoo, MI, us')).toBe(true);
    expect(isUsLocation('AZ - Phoenix')).toBe(true);
    expect(isUsLocation('Brazil, IN')).toBe(true);
    expect(isUsLocation('New Berlin, WI')).toBe(true);
    expect(isUsLocation('IN-KA-Bengaluru')).toBe(false);
    expect(isUsLocation('Madrid, MD, es')).toBe(false);
    expect(isUsLocation('Tijuana, Baja California, Mexico')).toBe(false);
    expect(isUsLocation('Toronto')).toBe(false);
    expect(isUsLocation('London, UK', ['London, UK', 'New York, NY'])).toBe(true);
    expect(isUsLocation('Remote')).toBe(false);
  });
});

function job(jobId: string, title: string, location = 'New York, NY'): BoardJob {
  return { jobId, title, location, locations: [location], url: `https://jobs.ashbyhq.com/kira/${jobId}`,
    postedAt: '2026-12-18T10:00:00Z', employmentType: null, department: null };
}

function feedRow(id: string, slug: string, company: string, url: string, identity?: Record<string, string>): [string, string] {
  return [id, JSON.stringify({ id, company, company_slug: slug, title: 'Intern', url, source: 'ashby',
    source_metadata: identity ? { ats_identity: identity } : {} })];
}

describe('hot watch', () => {
  let db: NightjarDB;
  const watched = [{ slug: 'kira-learning', name: 'Kira Learning', since: '2026-12-01T00:00:00Z' }];

  beforeEach(async () => {
    localStorage.clear();
    db = await NightjarDB.createInMemory();
    // The company reaches the feed under two slugs: a community list and its own Ashby board.
    for (const [id, data] of [
      feedRow('simplify1', 'kira-learning', 'Kira Learning', 'https://example.com/apply/1'),
      feedRow('feed1', 'kira', 'Kira Learning', 'https://jobs.ashbyhq.com/kira/known-1',
        { provider: 'ashby', board: 'kira', job_id: 'known-1', eu: 'false' }),
      feedRow('other', 'acme', 'Acme', 'https://jobs.ashbyhq.com/acme/a1',
        { provider: 'ashby', board: 'acme', job_id: 'a1', eu: 'false' }),
    ]) {
      await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)', [id, data, '2026-12-01', '2026-12-01']);
    }
  });
  afterEach(async () => { await db.close(); vi.restoreAllMocks(); });

  it('finds every board of a watched company, matched by name across slugs', async () => {
    const rows = await db.query<Parameters<typeof boardsFor>[0][number]>(`SELECT id, closed_at,
      json_extract(data,'$.company') AS company, json_extract(data,'$.company_slug') AS slug, json_extract(data,'$.url') AS url,
      json_extract(data,'$.source') AS source, NULL AS source_job_id,
      json_extract(data,'$.source_metadata.ats_identity.provider') AS provider, json_extract(data,'$.source_metadata.ats_identity.board') AS board,
      json_extract(data,'$.source_metadata.ats_identity.job_id') AS job_id, json_extract(data,'$.source_metadata.ats_identity.eu') AS eu
      FROM postings_cache`);
    const boards = boardsFor(rows, watched);
    expect(boards.map((b) => `${b.provider}:${b.board}`)).toEqual(['ashby:kira']);
  });

  it('adds new in-scope roles once, skips known and out-of-scope ones, and closes what the board drops', async () => {
    let listing: BoardJob[] = [
      job('known-1', 'AI Research Intern'),
      job('new-1', 'Software Engineering Intern (Winter 27)'),
      job('staff', 'Senior Software Engineer'),
      job('abroad', 'Software Intern', 'Bengaluru, India'),
    ];
    const fetcher = vi.fn(async (_board: Board) => listing);

    const first = await runHotWatch(db, { watched, fetcher, now: new Date('2026-12-18T12:00:00Z') });
    expect(first.boards).toBe(1);
    expect(first.finds.map((f) => f.title)).toEqual(['Software Engineering Intern (Winter 27)']);
    const hot = await db.query<{ id: string; data: string; first_seen_at: string }>("SELECT id,data,first_seen_at FROM postings_cache WHERE id LIKE 'hot-%'");
    expect(hot).toHaveLength(1);
    expect(hot[0]!.first_seen_at).toBe('2026-12-18T12:00:00.000Z');
    expect(JSON.parse(hot[0]!.data)).toMatchObject({ company: 'Kira Learning', company_slug: 'kira', source: 'ashby',
      source_metadata: { ats_identity: { provider: 'ashby', board: 'kira', job_id: 'new-1' } } });

    const second = await runHotWatch(db, { watched, fetcher });
    expect(second.finds).toEqual([]);

    listing = [job('known-1', 'AI Research Intern')];
    const third = await runHotWatch(db, { watched, fetcher });
    expect(third.closed).toBe(1);
    const closed = await db.queryOne<{ closed_at: string | null }>("SELECT closed_at FROM postings_cache WHERE id LIKE 'hot-%'");
    expect(closed?.closed_at).toBeTruthy();
  });

  it('keeps going when one board fails', async () => {
    const fetcher = vi.fn(async () => { throw new Error('offline'); });
    const result = await runHotWatch(db, { watched, fetcher });
    expect(result).toMatchObject({ boards: 1, failedBoards: 1, finds: [] });
    expect(localStorage.getItem('nightjar_hot_watch_checked_at')).toBeNull();
  });

  it('hands a find to the feed copy when it arrives, moving the tracker entry', async () => {
    await runHotWatch(db, { watched, fetcher: async () => [job('new-1', 'Software Intern')] });
    const hotId = (await db.queryOne<{ id: string }>("SELECT id FROM postings_cache WHERE id LIKE 'hot-%'"))!.id;
    await db.run("INSERT INTO applications (posting_id,status,created_at,updated_at) VALUES (?,'saved','x','x')", [hotId]);

    const [id, data] = feedRow('feed2', 'kira', 'Kira Learning', 'https://jobs.ashbyhq.com/kira/new-1',
      { provider: 'ashby', board: 'kira', job_id: 'new-1', eu: 'false' });
    await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)', [id, data, '2026-12-18', '2026-12-18']);

    expect(await mergeHotRows(db)).toBe(1);
    expect(await db.query("SELECT id FROM postings_cache WHERE id LIKE 'hot-%'")).toEqual([]);
    expect(await db.query('SELECT posting_id FROM applications')).toEqual([{ posting_id: 'feed2' }]);
  });

  it('does nothing without a watchlist', async () => {
    const fetcher = vi.fn();
    expect(await runHotWatch(db, { watched: [], fetcher })).toMatchObject({ boards: 0, finds: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('watchlist matching', () => {
  beforeEach(() => localStorage.clear());

  it('treats one company under two slugs as one watch', () => {
    toggleWatch('kira', 'Kira Learning');
    expect(findWatched(readWatchlist(), 'kira-learning', 'Kira Learning')).toBeTruthy();
    toggleWatch('kira-learning', 'Kira Learning');
    expect(readWatchlist()).toEqual([]);
  });
});
