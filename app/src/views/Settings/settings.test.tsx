import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileProvider } from '@/providers/ProfileProvider';
import { SettingsView } from './SettingsView';

vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: {} }) }));
vi.mock('@/providers/SyncProvider', () => ({ useSync: () => ({ lastSyncedAt: null, status: 'idle', refreshJobs: vi.fn() }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/backup/recovery', () => ({ loadRecoveryCopy: () => Promise.reject(new Error('none')), saveRecoveryCopy: vi.fn() }));
afterEach(() => { cleanup(); localStorage.clear(); });

it('has five sections, and every link from the app still lands on one', () => {
  render(<MemoryRouter><ProfileProvider><SettingsView /></ProfileProvider></MemoryRouter>);
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['You', 'Alerts', 'Appearance', 'Your data', 'About']);
  for (const id of ['you', 'alerts', 'workspace', 'updates']) expect(document.getElementById(id)?.closest('[data-sec]'), id).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Import…' }).getAttribute('href')).toBe('/applications?import');
});

it('shows answers nobody gave as not set', () => {
  localStorage.setItem('nightjar_profile', JSON.stringify({ graduation: 'unknown', work_auth: 'unknown', requires_sponsorship: false, target_categories: [], locations: [] }));
  render(<MemoryRouter><ProfileProvider><SettingsView /></ProfileProvider></MemoryRouter>);
  expect(screen.getAllByText('Not set')).toHaveLength(2);
  expect(screen.queryByText('No sponsorship needed')).toBeNull();
});
