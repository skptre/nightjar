import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { noteVisit, resetVisits } from '@/lib/last-visit';
import { setHotWatchPreparing } from '@/sync/hot-watch';
import { feedSnapshot, resetFeedStore } from '@/views/Feed/feed-store';
import { HomeView } from './HomeView';

let db: NightjarDB;
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db }) }));
vi.mock('@/providers/SyncProvider', () => ({ useSync: () => ({ lastSyncedAt: new Date().toISOString(), status: 'idle', dataRevision: 1 }) }));

const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
async function addJob(id: string, company: string, title: string, seen: string, posted: string | null = null): Promise<void> {
  await db.run('INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)',
    [id, JSON.stringify({ id, company, company_slug: company.toLowerCase(), title, posted_at: posted }), seen, seen]);
}
const show = (): void => { render(<MemoryRouter><HomeView /></MemoryRouter>); };

describe('Home', () => {
  beforeEach(async () => {
    localStorage.clear(); resetVisits(); resetFeedStore();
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
    show();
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
    show();
    await screen.findByRole('heading', { name: 'New at companies you watch' });
    expect(screen.queryByText('While you were away')).toBeNull();
  });

  it('says it is getting ready only in the watch panel, and marks companies that follow the feed', async () => {
    await addJob('a', 'Stripe', 'Software Intern', ago(200));
    localStorage.setItem('nightjar_hot_watch_health', JSON.stringify({ fails: {}, feedOnly: ['stripe'] }));
    localStorage.setItem('nightjar_hot_watch_checked_at', ago(9));
    show();
    await screen.findByText('1 open role · updates with the feed');
    expect(screen.getByText('Nightjar keeps watch on their job boards.')).toBeTruthy();
    act(() => setHotWatchPreparing(true));
    await waitFor(() => expect(screen.getByText('Getting this ready…')).toBeTruthy());
  });
});
