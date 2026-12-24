import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { notifyNewJobs, remindDue } from './watch-alerts';
import { saveSearch, updateSavedSearch } from '@/views/Feed/saved-searches';
import { NO_FILTERS } from '@/views/Feed/filters';
import { setWatchKind } from '@/hooks/useWatchlist';
import { saveProfile } from '@/profile/profile-store';
let db: NightjarDB;
const notify = vi.fn();
beforeEach(async () => {
  localStorage.clear(); notify.mockClear(); db = await NightjarDB.createInMemory();
  vi.stubGlobal('Notification', Object.assign(notify, { permission: 'granted' }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  for (const [id, slug] of [['one','space'], ['two','space'], ['three','other']]) {
    await db.run('INSERT INTO postings_cache (id,data,synced_at) VALUES (?,?,?)', [id!, JSON.stringify({ company_slug: slug, company: slug, title: 'Engineer' }), '2026-09-01']);
  }
  localStorage.setItem('nightjar_watched_companies', JSON.stringify([{ slug: 'space', name: 'Space', since: '2026-01-01' }]));
});
afterEach(async () => { await db.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('never asks permission or interrupts without explicit opt-in', async () => {
  await notifyNewJobs(db,['one']); expect(notify).not.toHaveBeenCalled();
});
it('bundles watched roles, ignores other companies, and does not repeat a batch', async () => {
  localStorage.setItem('nightjar_watch_alerts', 'true');
  await notifyNewJobs(db,['one','two','three']);
  await notifyNewJobs(db,['one','two']);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0]?.[1].body).toContain('2 new roles');
});

const post = async (id: string, data: Record<string, unknown>): Promise<void> => { await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at,category,category_tags) VALUES (?,?,?,?,?,?)',
  [id, JSON.stringify({ company: 'Rocket Co', company_slug: 'rocket', locations: ['Boston, MA'], ...data }), '2026-12-20T00:00:00Z', '2026-12-20', 'swe', '["swe"]']); };
it('tells about a saved search only when its alert is on, and only for new matches', async () => {
  localStorage.setItem('nightjar_watch_alerts', 'true');
  await post('match', { title: 'Python Intern' }); await post('other', { title: 'Welding Intern' });
  const saved = saveSearch({ ...NO_FILTERS(), viewMode: 'all', newFrom: null, search: 'python' }, null);
  await notifyNewJobs(db, ['match', 'other']); expect(notify).not.toHaveBeenCalled();
  updateSavedSearch(saved.id, { alertSince: '2026-12-01T00:00:00Z' });
  await notifyNewJobs(db, ['match', 'other']); await notifyNewJobs(db, ['match']);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0]).toEqual([`New for ${saved.name}`, expect.objectContaining({ body: 'Python Intern at Rocket Co' })]);
});
it('can watch a company for fitting roles only', async () => {
  localStorage.setItem('nightjar_watch_alerts', 'true');
  saveProfile({ degree_type: 'bachelors', graduation: '2028-05', grad_window: ['2027-11', '2028-06'], current_class_year: 'unknown', work_auth: 'f1_opt_cpt', requires_sponsorship: true,
    target_categories: ['swe'], locations: [], excluded_companies: [], tiers: {}, contacts: {} });
  localStorage.setItem('nightjar_watched_companies', JSON.stringify([{ slug: 'rocket', name: 'Rocket Co', since: '2026-01-01' }]));
  setWatchKind('rocket', 'Rocket Co', 'fit');
  await post('citizens', { title: 'Software Intern', highlights: { auth: 'citizen' } });
  await notifyNewJobs(db, ['citizens']); expect(notify).not.toHaveBeenCalled();
  setWatchKind('rocket', 'Rocket Co', undefined);
  await notifyNewJobs(db, ['citizens']); expect(notify).toHaveBeenCalledTimes(1);
});
it('says nothing about a first download', async () => {
  localStorage.setItem('nightjar_watch_alerts', 'true');
  await notifyNewJobs(db, ['one', ...Array.from({ length: 1600 }, (_, i) => `x${String(i)}`)]); expect(notify).not.toHaveBeenCalled();
});
it('reminds once, in the morning, on the day', async () => {
  localStorage.setItem('nightjar_watch_alerts', 'true');
  await db.run("INSERT INTO applications (posting_id,status,next_action,next_action_at,created_at,updated_at) VALUES ('one','applied','Email the recruiter','2026-12-23','2026-12-01','2026-12-01')");
  await db.run("INSERT INTO applications (posting_id,status,deadline,created_at,updated_at) VALUES ('three','saved','2026-12-25','2026-12-01','2026-12-01')");
  await remindDue(db, new Date(2026, 11, 23, 7)); expect(notify).not.toHaveBeenCalled();
  await remindDue(db, new Date(2026, 11, 23, 10)); await remindDue(db, new Date(2026, 11, 23, 15));
  expect(notify.mock.calls).toEqual([['Email the recruiter', expect.objectContaining({ body: 'Engineer at space' })]]);
  await remindDue(db, new Date(2026, 11, 24, 10)); await remindDue(db, new Date(2026, 11, 25, 10));
  expect(notify.mock.calls.slice(1).map((call) => call[0])).toEqual(['Closes tomorrow', 'Closes today']);
});
