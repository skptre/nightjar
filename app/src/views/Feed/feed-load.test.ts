import { afterEach, beforeEach, expect, it } from 'vitest';
import { NightjarDB } from '@/db/database';
import { whenCalm } from '@/lib/background';
import { feedSnapshot, feedSubscribe, resetFeedStore } from './feed-store';
import { loadFeed, parsePostingRow, setFeedViewing, type PostingQueryRow } from './feed-load';

let db: NightjarDB;
async function add(from: number, count: number): Promise<void> {
  for (let i = from; i < from + count; i++) {
    await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)',
      [`job${String(i)}`, JSON.stringify({ title: `Intern ${String(i)}`, company: 'Acme' }), '2026-12-01T00:00:00Z', 'x']);
  }
}
beforeEach(async () => { localStorage.clear(); resetFeedStore(); db = await NightjarDB.createInMemory(); setFeedViewing(true); });
afterEach(async () => { setFeedViewing(false); await db.close(); });

it('shows the first rows directly, however few', async () => {
  await add(0, 3);
  await loadFeed(db, 'a');
  expect(feedSnapshot()).toMatchObject({ loaded: true, pendingRows: null });
  expect(feedSnapshot().rawRows).toHaveLength(3);
});

it('shows the start of a first download early, ahead of background work, then all of it', async () => {
  await db.batch(Array.from({ length: 1100 }, (_, i) => ({ sql: 'INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)',
    params: [`n${String(i)}`, JSON.stringify({ title: 'Intern', company: 'Acme' }), '2026-12-01T00:00:00Z', 'x'] })));
  const seen: number[] = [];
  const stop = feedSubscribe(() => seen.push(feedSnapshot().rawRows.length));
  const load = loadFeed(db, 'a');
  const background = whenCalm().then(() => seen.push(-1));
  await load; await background; stop();
  expect(seen).toEqual([1000, 1100, -1]);
  expect(feedSnapshot().pendingRows).toBeNull();
});

it('holds a few new rows while Jobs is open, but shows a download still filling in', async () => {
  await add(0, 10);
  await loadFeed(db, 'a');
  await add(10, 2);
  await loadFeed(db, 'b');
  expect(feedSnapshot().rawRows).toHaveLength(10);
  expect(feedSnapshot().pendingRows).toHaveLength(12);
  await add(12, 80);
  await loadFeed(db, 'c');
  expect(feedSnapshot().rawRows).toHaveLength(92);
  expect(feedSnapshot().pendingRows).toBeNull();
});

it('shares one read between preloading and opening Jobs, and reports failures', async () => {
  await add(0, 2);
  expect(loadFeed(db, 'a')).toBe(loadFeed(db, 'a'));
  await loadFeed(db, 'a');
  const broken = { query: () => Promise.reject(new Error('rejected')) } as unknown as NightjarDB;
  await expect(loadFeed(broken, 'b')).rejects.toThrow('rejected');
});

const row = (data: object, patch: Partial<PostingQueryRow> = {}): PostingQueryRow => ({ id: 'a', data: JSON.stringify({ company: 'Acme', title: 'Software Engineer Intern, Summer 2027', ...data }),
  first_seen_at: '2026-12-01T00:00:00Z', closed_at: null, category: null, category_tags: null, term: null, eligibility: null, score: null, score_breakdown: null, has_description: 0, application_status: null, ...patch });

it('places a job by its title until its description has been read', () => {
  const fresh = parsePostingRow(row({}))!;
  expect(fresh.category).toBe('swe');
  expect(fresh.category_tags).toContain('swe');
  expect(fresh.term).toMatch(/summer.*2027/i);
  expect(parsePostingRow(row({}, { category: 'data_ml', category_tags: '["data_ml"]' }))!.category).toBe('data_ml');
});

it('keeps the degree and visa facts a community list states', () => {
  expect(parsePostingRow(row({ source_metadata: { degrees: ["Bachelor's", 'PhD', 'Other'], sponsorship: 'U.S. Citizenship is Required' } }))!.listed).toEqual({ degrees: ['BS', 'PhD'], auth: 'citizen' });
  expect(parsePostingRow(row({ source_metadata: { sponsorship: 'Does Not Offer Sponsorship' } }))!.listed).toEqual({ auth: 'no_sponsorship' });
  expect(parsePostingRow(row({}))!.listed).toBeUndefined();
});
