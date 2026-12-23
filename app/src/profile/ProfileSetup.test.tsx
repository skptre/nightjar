import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ProfileProvider } from '@/providers/ProfileProvider';
import { feedSnapshot, resetFeedStore, setFeed } from '@/views/Feed/feed-store';
import { readWatchlist } from '@/hooks/useWatchlist';
import type { PostingRowData } from '@/views/Feed/PostingRow';
import { ProfileSetup } from './ProfileSetup';
import type { Profile } from './types';

const Where = (): React.ReactNode => <p>at {useLocation().pathname}</p>;
const show = (): void => { render(<MemoryRouter><ProfileProvider><ProfileSetup /><Where /></ProfileProvider></MemoryRouter>); };
const press = (name: string | RegExp): void => { fireEvent.click(screen.getByRole('button', { name })); };
const stored = (): Profile => JSON.parse(localStorage.getItem('nightjar_profile')!) as Profile;
const job = (id: string, company: string, category: string, location: string): PostingRowData => ({ id, company, company_slug: company.toLowerCase(), title: `${category} intern`,
  location, locations: [location], url: '', source: '', first_seen_at: new Date().toISOString(), closed_at: null, category, category_tags: [category], term: null,
  eligibility: null, score: null, score_breakdown: null, compensation: null } as PostingRowData);

beforeEach(() => { localStorage.clear(); resetFeedStore(); });
afterEach(cleanup);

it('opens by itself once, and never again after being skipped', () => {
  show();
  press('Skip for now');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(localStorage.getItem('nightjar_profile')).toBeNull();
  cleanup(); show();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows live what the answers lead to, then saves them and opens the list', () => {
  setFeed({ loaded: true, rawRows: [job('a', 'Acme', 'swe', 'Boston, MA'), job('b', 'Bolt', 'swe', 'Austin, TX'), job('c', 'Coin', 'finance', 'Boston, MA')] });
  show();
  const count = (): string => screen.getByRole('status').textContent;
  expect(count()).toBe('3 jobs fit');
  press('Software');
  expect(count()).toBe('2 jobs fit');
  press('Continue');
  press("Bachelor's"); press(String(new Date().getFullYear() + 2)); press('F-1 student (CPT, OPT)');
  press('Continue');
  press('Austin, TX');
  expect(screen.getAllByRole('listitem')[0]!.textContent).toContain('Bolt');
  fireEvent.change(screen.getByLabelText(/^Companies to watch/, { selector: 'input' }), { target: { value: 'coi' } });
  press('Coin');
  // A place typed but not entered still counts.
  fireEvent.change(screen.getByLabelText(/^Places/, { selector: 'input' }), { target: { value: 'Denver' } });
  press('Show my jobs');
  expect(stored()).toMatchObject({ looking_for: 'internship', target_categories: ['swe'], degree_type: 'bachelors', graduation: `${String(new Date().getFullYear() + 2)}-05`,
    work_auth: 'f1_opt_cpt', requires_sponsorship: true, locations: ['Austin, TX', 'Denver'] });
  expect(readWatchlist().map((c) => c.name)).toEqual(['Coin']);
  expect(feedSnapshot().viewMode).toBe('for-you');
  expect(screen.getByText('at /jobs')).toBeTruthy();
});

it('gives way to the header: a link or a search there leaves setup', () => {
  const page = (): void => { render(<MemoryRouter><ProfileProvider><header className="nj-header"><a href="#home">Home</a></header><ProfileSetup /></ProfileProvider></MemoryRouter>); };
  page();
  fireEvent.click(screen.getByText('Home'));
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup(); localStorage.clear(); page();
  expect(screen.getByRole('dialog')).toBeTruthy();
  act(() => setFeed({ search: 'nasa' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('needs no answer at all, and rules nothing out on a guess', () => {
  show();
  press('Continue'); press('Continue'); press('Show my jobs');
  expect(stored()).toMatchObject({ graduation: 'unknown', work_auth: 'unknown', requires_sponsorship: false, target_categories: [] });
});

it('asks about sponsorship only when the answer isn’t clear', () => {
  show(); press('Continue');
  press('H-1B');
  expect(screen.getByRole('button', { name: 'Yes', hidden: true }).closest('[inert]')).toBeTruthy();
  press('Other');
  expect(screen.getByRole('button', { name: 'Yes' }).closest('[inert]')).toBeNull();
});
