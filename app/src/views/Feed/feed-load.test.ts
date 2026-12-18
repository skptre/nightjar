import { afterEach, beforeEach, expect, it } from 'vitest';
import { NightjarDB } from '@/db/database';
import { feedSnapshot, resetFeedStore } from './feed-store';
import { loadFeed, setFeedViewing } from './feed-load';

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
