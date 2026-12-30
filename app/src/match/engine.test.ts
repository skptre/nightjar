import { describe, expect, it } from 'vitest';
import type { Database, DatabaseTransaction } from '@/db/types';
import { asksFor, fitOne, matchJobs, type JobFit } from './engine';
import { evidenceFromText } from './fit-score';

/** Just enough of the database for the match, with the desktop's limit on values per query. */
function fakeDb(descriptions: Record<string, string | null>): Database & { writes: number } {
  const asks = new Map<string, [string, string]>();
  const check = (params: unknown[] = []): void => { if (params.length > 256) throw new Error('Database query has too many values'); };
  const tx: DatabaseTransaction = {
    async run(sql, params = []) { check(params); if (sql.includes('match_asks')) asks.set(String(params[0]), [String(params[1]), String(params[2])]); db.writes++; },
    async exec() { /* nothing */ }, async batch() { /* nothing */ },
    async query<T>(sql: string, params: unknown[] = []) {
      check(params);
      if (sql.includes('FROM match_asks')) return params.flatMap((id) => (asks.has(String(id)) ? [{ posting_id: id, source: asks.get(String(id))![0], asks: asks.get(String(id))![1] }] : [])) as T[];
      if (sql.includes('FROM postings_cache')) return params.map((id) => ({ id, description: descriptions[String(id)] ?? null })) as T[];
      return [] as T[];
    },
    async queryOne() { return undefined; },
  };
  const db = { ...tx, writes: 0, async transaction(fn: (t: DatabaseTransaction) => Promise<void>) { await fn(tx); }, async close() { /* nothing */ } };
  return db;
}
const POSTING = 'Requirements\n- Experience with Python\n- Familiarity with ROS\nPreferred\n- Experience with Docker';
const lines = evidenceFromText('Experience\n• Built a robot in C++ and ROS 2\n• Wrote Python scripts for sensor data\nSkills\nTools: Git, Docker, Linux');

describe('the job match engine', () => {
  it('reads asks once and keeps them', async () => {
    const db = fakeDb({ a: POSTING });
    expect((await asksFor(db, ['a'])).get('a')?.length).toBe(3);
    const writes = db.writes;
    await asksFor(db, ['a']);
    expect(db.writes).toBe(writes);
  });
  it('scores many jobs without ever asking the database for too much at once', async () => {
    const ids = Array.from({ length: 700 }, (_, i) => `j${String(i)}`);
    const db = fakeDb(Object.fromEntries(ids.map((id) => [id, POSTING])));
    const fits = new Map<string, JobFit>();
    await matchJobs(db, ids.map((id) => ({ id, title: 'Robotics Intern' })), lines, { stopped: false }, (done) => { for (const [k, v] of done) fits.set(k, v); });
    expect(fits.size).toBe(700);
    expect(fits.get('j0')!.score).toBeGreaterThan(0);
  });
  it('waits for a description instead of guessing from the title', () => {
    const fit = fitOne(null, 'Robotics Intern', lines, null);
    expect(fit.score).toBeNull();
    expect(fit.described).toBe(false);
  });
  it('stops between pieces when asked', async () => {
    const ids = Array.from({ length: 600 }, (_, i) => `j${String(i)}`);
    const db = fakeDb(Object.fromEntries(ids.map((id) => [id, POSTING])));
    const run = { stopped: false }; let seen = 0;
    await matchJobs(db, ids.map((id) => ({ id, title: 'x' })), lines, run, (done) => { seen += done.size; run.stopped = true; });
    expect(seen).toBe(150);
  });
});
