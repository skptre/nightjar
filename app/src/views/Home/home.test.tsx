import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { noteVisit, resetVisits } from '@/lib/last-visit';
import { setHotWatchPreparing } from '@/sync/hot-watch';
import { feedSnapshot, resetFeedStore } from '@/views/Feed/feed-store';
import { loadFeed } from '@/views/Feed/feed-load';
import type { Profile } from '@/profile/types';
import { HomeView } from './HomeView';
import { nextSteps, stageCounts, type TrackedJob } from './next-steps';

let db: NightjarDB;
const state = vi.hoisted(() => ({ profile: null as unknown, begin: vi.fn(), toast: vi.fn() }));
vi.mock('@/providers/ProfileProvider', () => ({ useProfile: () => ({ profile: state.profile, beginProfileSetup: state.begin }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db }) }));
vi.mock('@/providers/SyncProvider', () => ({ useSync: () => ({ lastSyncedAt: new Date().toISOString(), status: 'idle', dataRevision: 1 }) }));

const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
async function addJob(id: string, company: string, title: string, seen: string, posted: string | null = null, extra: object = {}): Promise<void> {
  await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)',
    [id, JSON.stringify({ id, company, company_slug: company.toLowerCase(), title, posted_at: posted, ...extra }), seen, seen]);
}
const show = async (): Promise<void> => { await loadFeed(db, String(Math.random())); render(<MemoryRouter><HomeView /></MemoryRouter>); };

describe('Home', () => {
  beforeEach(async () => {
    localStorage.clear(); resetVisits(); resetFeedStore(); state.profile = null;
    db = await NightjarDB.createInMemory();
    localStorage.setItem('nightjar_watched_companies', JSON.stringify([{ slug: 'stripe', name: 'Stripe', since: ago(100) }]));
  });
  afterEach(async () => { cleanup(); setHotWatchPreparing(false); await db.close(); });

  it('lists what arrived at watched companies while the user was away, with real posting times', async () => {
    await addJob('old', 'Stripe', 'Design Intern', ago(30), ago(31));
    await addJob('new', 'Stripe', 'Software Intern', ago(2), ago(5));
    await addJob('undated', 'Stripe', 'Data Intern', ago(1));
    await addJob('elsewhere', 'Acme', 'Acme Intern', ago(1), ago(1));
    localStorage.setItem('nightjar_last_visit', ago(8));
    noteVisit();
    await show();
    await screen.findByRole('heading', { name: 'While you were away' });
    expect(screen.getByRole('button', { name: /Software Intern.*Stripe · posted 5 hours ago/ })).toBeTruthy();
    // No date from the company: say when it was found, never that it was posted then.
    expect(screen.getByRole('button', { name: /Data Intern.*Stripe · found 1 hour ago/ })).toBeTruthy();
    expect(screen.queryByText('Design Intern')).toBeNull();
    expect(screen.queryByText('Acme Intern')).toBeNull();
    screen.getByRole('button', { name: /Software Intern/ }).click();
    expect(feedSnapshot()).toMatchObject({ detailId: 'new', companyFilter: 'stripe', viewMode: 'all' });
  });

  it('does not claim an absence after a short break', async () => {
    await addJob('new', 'Stripe', 'Software Intern', ago(0.05), ago(5));
    localStorage.setItem('nightjar_last_visit', ago(0.1));
    noteVisit();
    await show();
    await screen.findByRole('heading', { name: 'New at companies you watch' });
    expect(screen.queryByText('While you were away')).toBeNull();
  });

  it('says it is getting ready only in the watch panel', async () => {
    await addJob('a', 'Stripe', 'Software Intern', ago(200));
    await show();
    await screen.findByText('1 open role');
    expect(screen.getByText('Nightjar keeps watch on their job boards.')).toBeTruthy();
    act(() => setHotWatchPreparing(true));
    await waitFor(() => expect(screen.getByText('Getting this ready…')).toBeTruthy());
  });

  it('tells apart companies it checks, ones it can’t, and ones not answering', async () => {
    await addJob('a', 'Stripe', 'Software Intern', ago(200));
    await show();
    await screen.findByText('1 open role');
    const slug = (JSON.parse(localStorage.getItem('nightjar_watched_companies')!) as { slug: string }[])[0]!.slug;
    const health = (direct: boolean, fails: number): void => act(() => {
      localStorage.setItem('nightjar_hot_watch_health', JSON.stringify({ fails: fails ? { 'ashby:x': fails } : {}, ok: { 'ashby:x': new Date(Date.now() - 9 * 60_000).toISOString() }, companies: { [slug]: { boards: ['ashby:x'], direct } } }));
      window.dispatchEvent(new Event('nightjar:hot-watch-ran'));
    });
    health(true, 0);
    expect(screen.getByText('Nightjar keeps watch on their job boards. Last look 9 minutes ago.')).toBeTruthy();
    health(false, 0);
    expect(screen.getByText('1 open role · slower updates')).toBeTruthy();
    expect(screen.queryByText(/Last look/)).toBeNull();
    health(true, 1);
    expect(screen.getByText('1 open role · job board isn’t answering')).toBeTruthy();
    const asked = vi.fn();
    window.addEventListener('nightjar:hot-watch-now', asked);
    fireEvent.click(screen.getByRole('button', { name: 'Try again now' }));
    expect(asked).toHaveBeenCalledTimes(1);
    window.removeEventListener('nightjar:hot-watch-now', asked);
  });

  it('starts with a way in for someone new, and nothing empty', async () => {
    await addJob('a', 'Stripe', 'Software Intern', ago(200));
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Get started' }));
    expect(state.begin).toHaveBeenCalled();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Your applications' })).toBeNull();
  });

  it('shows the best matches, skips tracked ones, and keeps one in place after saving it', async () => {
    state.profile = { graduation: '2099-05', degree_type: 'bachelors', work_auth: 'us_citizen', requires_sponsorship: false, target_categories: [], locations: ['Boston, MA'], excluded_companies: [], tiers: {}, contacts: {} } as unknown as Profile;
    await addJob('best', 'Acme', 'Robotics Intern', ago(300), ago(300), { locations: ['Boston, MA'], location: 'Boston, MA' });
    await addJob('good', 'Bolt', 'Data Intern', ago(300), ago(300));
    await addJob('phd', 'Labs', 'PhD Intern', ago(300), ago(300));
    await addJob('done', 'Past', 'Applied Intern', ago(300), ago(300));
    await db.run("INSERT INTO applications (posting_id,status,created_at,updated_at) VALUES ('done','applied','2026-12-01','2026-12-01')");
    await show();
    const picks = (): string[] => [...document.querySelectorAll('.pick .hrow-text > span:first-child')].map((el) => el.textContent);
    await waitFor(() => expect(picks()).toEqual(['Robotics Intern', 'Data Intern']));
    fireEvent.click(screen.getByRole('button', { name: 'Bookmark: Robotics Intern' }));
    await waitFor(async () => expect(await db.queryOne("SELECT status FROM applications WHERE posting_id='best'")).toEqual({ status: 'saved' }));
    screen.getByRole('button', { name: 'Remove bookmark: Robotics Intern' });
    await act(async () => loadFeed(db, 'after'));
    screen.getByRole('button', { name: 'Remove bookmark: Robotics Intern' });
    expect(picks()).toEqual(['Robotics Intern', 'Data Intern']);
    fireEvent.click(screen.getByRole('button', { name: /^Data Intern/ }));
    expect(feedSnapshot()).toMatchObject({ detailId: 'good', viewMode: 'for-you', companyFilter: null });
  });
});

describe('what needs attention', () => {
  const now = new Date('2026-12-22T15:00:00');
  const job = (id: string, patch: Partial<TrackedJob>): TrackedJob => ({ id, company: id, title: '', status: 'applied', next: null, nextAt: null, deadline: null, updated: '2026-12-21T00:00:00Z', closed: false, ...patch });
  const keys = (jobs: TrackedJob[]): string[] => nextSteps(jobs, now).map((step) => step.key);
  beforeEach(() => { vi.useFakeTimers({ now, toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('puts missed and near dates first, then stages with no date, then saved jobs left waiting', () => {
    const steps = nextSteps([job('later', { nextAt: '2027-02-01' }), job('oa', { status: 'oa' }), job('soon', { next: 'Send thank you', nextAt: '2026-12-24' }), job('late', { nextAt: '2026-11-20' }),
      job('old1', { status: 'saved', updated: '2026-12-01T00:00:00Z' }), job('old2', { status: 'saved', updated: '2026-12-01T00:00:00Z' }), job('new', { status: 'saved' }), job('over', { status: 'rejected', nextAt: '2026-12-22' })], now);
    expect(steps.map((s) => [s.key, s.what])).toEqual([['late', 'Follow up'], ['soon', 'Send thank you'], ['oa', 'Add when your assessment is due'], ['waiting', '2 roles still waiting for you to apply']]);
  });
  it('stops mentioning a closing date once applied, or long after it passed', () => {
    expect(keys([job('a', { status: 'saved', deadline: '2026-12-23' }), job('b', { deadline: '2026-12-23' }), job('c', { status: 'saved', deadline: '2026-11-01' })])).toEqual(['a']);
  });
  it('counts every stage once', () => {
    expect(stageCounts([job('a', {}), job('b', { status: 'phone' }), job('c', { status: 'onsite' }), job('d', { status: 'ghosted' })]).map((s) => s.count)).toEqual([0, 1, 0, 2, 0]);
  });
});

describe('what Home adds when little is due', () => {
  const now = new Date('2026-12-22T12:00:00');
  const job = (id: string, patch: Partial<TrackedJob>): TrackedJob => ({ id, company: id, title: '', status: 'saved', next: null, nextAt: null, deadline: null, updated: '2026-12-21T00:00:00Z', closed: false, ...patch });
  it('mentions a saved job that closed, for two weeks, and never tells anyone to apply to it', () => {
    const steps = nextSteps([job('gone', { closed: true, closedAt: '2026-12-20T00:00:00Z', deadline: '2026-12-23' }), job('long', { closed: true, closedAt: '2026-11-01T00:00:00Z' })], now);
    expect(steps.map((step) => [step.key, step.when])).toEqual([['gone', 'Posting closed']]);
  });
  it('lets a reminder be put off, but not a closing date', () => {
    const [closing, reminder] = nextSteps([job('a', { deadline: '2026-12-23' }), job('b', { status: 'applied', nextAt: '2026-12-24' })], now);
    expect(closing!.later).toBeUndefined();
    expect(reminder!.later).toEqual({ id: 'b', was: '2026-12-24' });
  });
});
