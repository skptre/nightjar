import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { isStudentPosting, isUsLocation } from './hot-watch-filter';
import { boardsFor, readBoard, refreshWatchStatuses, watchStatuses, mergeHotRows, runHotWatch, type Board, type BoardJob } from './hot-watch';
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

  it('reopens a job the board lists again, and calls it news only after a day away', async () => {
    const listing = [job('new-1', 'Software Intern')];
    const at = (iso: string, jobs: BoardJob[]) => runHotWatch(db, { watched, fetcher: async () => jobs, now: new Date(iso) });
    await at('2026-12-18T12:00:00Z', listing);
    expect((await at('2026-12-18T12:15:00Z', [job('known-1', 'x')])).closed).toBe(1);
    // The board blinked: back an hour later, quietly.
    const blink = await at('2026-12-18T13:15:00Z', listing);
    expect(blink.finds).toEqual([]);
    expect(await db.queryOne('SELECT closed_at, first_seen_at FROM postings_cache WHERE id LIKE \'hot-%\''))
      .toEqual({ closed_at: null, first_seen_at: '2026-12-18T12:00:00.000Z' });
    await at('2026-12-18T14:00:00Z', [job('known-1', 'x')]);
    const back = await at('2026-12-21T14:00:00Z', listing);
    expect(back.finds.map((f) => f.title)).toEqual(['Software Intern']);
    expect(await db.query('SELECT id FROM postings_cache WHERE id LIKE \'hot-%\' AND closed_at IS NULL')).toHaveLength(1);
  });

  it('shows a role again when only a closed feed copy of it is stored', async () => {
    await db.run("UPDATE postings_cache SET closed_at='2026-12-10' WHERE id='feed1'");
    const result = await runHotWatch(db, { watched, fetcher: async () => [job('known-1', 'AI Research Intern')] });
    expect(result.finds).toHaveLength(1);
    expect(await mergeHotRows(db)).toBe(0);
  });

  it('does not add a role the feed already shows in the same place', async () => {
    const [id, raw] = feedRow('list1', 'kira-learning', 'Kira Learning', 'https://example.com/apply/9');
    await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)',
      [id, JSON.stringify({ ...JSON.parse(raw) as object, title: 'Software Intern', location: 'New York, NY' }), '2026-12-01', '2026-12-01']);
    const result = await runHotWatch(db, { watched, fetcher: async () =>
      [job('n1', 'Software Intern'), job('n2', 'Software Intern', 'Austin, TX')] });
    expect(result.finds.map((f) => f.url)).toEqual(['https://jobs.ashbyhq.com/kira/n2']);
  });

  it('stores a description with a new find', async () => {
    await runHotWatch(db, { watched, fetcher: async () => [job('n1', 'Software Intern')], describe: async () => 'You will build things.' });
    expect(await db.queryOne("SELECT description FROM postings_cache WHERE id LIKE 'hot-%'")).toEqual({ description: 'You will build things.' });
  });

  it('says when a board stops answering, keeps its last good check, and recovers', async () => {
    await db.run("DELETE FROM postings_cache WHERE id='simplify1'");
    const status = () => watchStatuses()('kira-learning');
    expect(status().kind).toBe('pending');
    await runHotWatch(db, { watched, fetcher: async () => [], now: new Date('2026-12-18T12:00:00Z') });
    expect(status()).toEqual({ kind: 'direct', partial: false, checkedAt: '2026-12-18T12:00:00.000Z' });
    await runHotWatch(db, { watched, fetcher: async () => { throw new Error('503'); }, now: new Date('2026-12-18T12:15:00Z') });
    expect(status()).toEqual({ kind: 'retrying', partial: false, checkedAt: '2026-12-18T12:00:00.000Z' });
    await runHotWatch(db, { watched, fetcher: async () => [], now: new Date('2026-12-18T12:30:00Z') });
    expect(status()).toEqual({ kind: 'direct', partial: false, checkedAt: '2026-12-18T12:30:00.000Z' });
  });

  it('knows at once that a company has no readable job board', async () => {
    const [id, data] = feedRow('wd1', 'boeing', 'Boeing', 'https://boeing.wd1.myworkdayjobs.com/x/job/1');
    await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)', [id, data, '2026-12-01', '2026-12-01']);
    localStorage.setItem('nightjar_watched_companies', JSON.stringify([{ slug: 'boeing', name: 'Boeing', since: '2026-12-01T00:00:00Z' }, ...watched]));
    await refreshWatchStatuses(db);
    expect(watchStatuses()('boeing').kind).toBe('feed');
    expect(watchStatuses()('kira-learning').kind).not.toBe('feed');
  });

  it.each(['saved', 'applied', 'rejected'])('opens a %s job again when its posting is back, without news or a stage change', async (stage) => {
    const listing = [job('new-1', 'Software Intern')];
    await runHotWatch(db, { watched, fetcher: async () => listing });
    const id = (await db.queryOne<{ id: string }>("SELECT id FROM postings_cache WHERE id LIKE 'hot-%'"))!.id;
    await db.run('INSERT INTO applications (posting_id,status,created_at,updated_at) VALUES (?,?,?,?)', [id, stage, 'x', 'x']);
    const closed = (): Promise<{ closed_at: string | null; status: string } | null | undefined> =>
      db.queryOne('SELECT p.closed_at, a.status FROM postings_cache p JOIN applications a ON a.posting_id=p.id WHERE p.id=?', [id]);
    await runHotWatch(db, { watched, fetcher: async () => [] });
    expect((await closed())?.closed_at).toBeTruthy();
    const back = await runHotWatch(db, { watched, fetcher: async () => listing });
    expect(await closed()).toEqual({ closed_at: null, status: stage });
    expect(back).toMatchObject({ finds: [], closed: 1 });
  });

  it('reads every page of a large SmartRecruiters board', async () => {
    const total = 1250;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      const content = Array.from({ length: Math.min(100, total - offset) }, (_, i) => ({ id: String(offset + i), name: `Role ${String(offset + i)}` }));
      return new Response(JSON.stringify({ totalFound: total, content }));
    }));
    const jobs = await readBoard({ provider: 'smartrecruiters', board: 'BoschGroup', eu: false, companySlug: 'bosch', companyName: 'Bosch' });
    expect(new Set(jobs.map((j) => j.jobId)).size).toBe(total);
    vi.unstubAllGlobals();
  });

  it('never passes a Greenhouse update time off as the posting time', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [
      { id: 1, title: 'Intern', absolute_url: 'https://x.co/1', updated_at: '2026-12-20T00:00:00Z' }] }))));
    const [first] = await readBoard({ provider: 'greenhouse', board: 'x', eu: false, companySlug: 'x', companyName: 'X' });
    expect(first?.postedAt).toBeNull();
    vi.unstubAllGlobals();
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
