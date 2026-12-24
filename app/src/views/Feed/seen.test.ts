import { beforeEach, expect, it } from 'vitest';
import { isNew, markOpened, noteLook, resetSeen, seenSnapshot } from './seen';
beforeEach(() => { localStorage.clear(); resetSeen(); });
const at = (time: string): number => Date.parse(time);
const job = (id: string, first_seen_at: string): { id: string; first_seen_at: string } => ({ id, first_seen_at });

it('starts the clock on the first look, so thousands of jobs are not all new', () => {
  expect(isNew(job('a', '2026-12-20T00:00:00Z'), seenSnapshot())).toBe(false);
  noteLook('2026-12-20T10:00:00Z', at('2026-12-20T11:00:00Z'));
  expect(isNew(job('a', '2026-12-20T10:00:00Z'), seenSnapshot())).toBe(false);
  expect(isNew(job('b', '2026-12-20T12:00:00Z'), seenSnapshot())).toBe(true);
});
it('keeps what was new through a short break and a restart, and moves on after a long one', () => {
  noteLook('2026-12-20T10:00:00Z', at('2026-12-20T11:00:00Z'));
  noteLook('2026-12-21T08:00:00Z', at('2026-12-21T09:00:00Z'));
  const overnight = job('b', '2026-12-21T07:00:00Z');
  expect(isNew(overnight, seenSnapshot())).toBe(true);
  resetSeen();
  noteLook('2026-12-21T10:00:00Z', at('2026-12-21T11:00:00Z'));
  expect(isNew(overnight, seenSnapshot())).toBe(true);
  noteLook('2026-12-21T19:00:00Z', at('2026-12-21T20:00:00Z'));
  expect(isNew(overnight, seenSnapshot())).toBe(false);
  expect(isNew(job('c', '2026-12-21T18:00:00Z'), seenSnapshot())).toBe(true);
});
it('stops calling a job new once opened, and remembers that after a restart', () => {
  noteLook('2026-12-20T10:00:00Z', at('2026-12-20T11:00:00Z'));
  markOpened('b');
  resetSeen();
  expect(isNew(job('b', '2026-12-20T12:00:00Z'), seenSnapshot())).toBe(false);
  expect(seenSnapshot().opened.has('b')).toBe(true);
});
it('ignores damaged storage', () => {
  localStorage.setItem('nightjar_opened_jobs', '{'); localStorage.setItem('nightjar_jobs_looked', '{"since":3}');
  resetSeen();
  expect(seenSnapshot()).toEqual({ opened: new Map(), since: null });
});
