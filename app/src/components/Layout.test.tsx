import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => ({
  online: true,
  status: 'idle',
  lastSyncedAt: null as string | null,
}));

vi.mock('@/providers/SyncProvider', () => ({
  useSync: () => ({
    status: testState.status,
    lastSyncedAt: testState.lastSyncedAt,
  }),
}));

vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock('@/hooks/useNetworkStatus', () => ({
  useNetworkStatus: () => ({ online: testState.online }),
}));

import { Layout } from './Layout';

function renderLayout(): void {
  render(
    <MemoryRouter>
      <Layout><div>page</div></Layout>
    </MemoryRouter>,
  );
}

describe('Layout sync status', () => {
  afterEach(cleanup);
  beforeEach(() => {
    testState.online = true;
    testState.status = 'idle';
    testState.lastSyncedAt = null;
  });

  it('explains a failed update without persistent technical status labels', () => {
    testState.status = 'error';
    testState.lastSyncedAt = new Date().toISOString();

    renderLayout();

    expect(screen.queryByText(/Updated just now/)).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Couldn’t check for new jobs.');
    expect(screen.queryByText(/sync error/i)).toBeNull();
    expect(screen.queryByText(/cached/i)).toBeNull();
  });

  it('warns about old listings only once a check has finished without newer ones', () => {
    const days = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();
    localStorage.setItem('nightjar_feed_published_at', days(3));
    const warning = (): HTMLElement | null => screen.queryByText(/Newer ones may be missing/);

    testState.status = 'syncing';
    testState.lastSyncedAt = days(3);
    renderLayout();
    expect(warning()).toBeNull();
    cleanup();

    testState.status = 'idle';
    testState.lastSyncedAt = new Date().toISOString();
    renderLayout();
    expect(warning()).not.toBeNull();
    localStorage.removeItem('nightjar_feed_published_at');
  });

  it('uses a concise offline message without cache terminology', () => {
    testState.online = false;

    renderLayout();

    expect(screen.getByRole('alert').textContent).toBe('You’re offline. Everything you saved is still here.');
    expect(screen.queryByText(/cached/i)).toBeNull();
  });
  it('keeps successful background work invisible and exposes three destinations', () => {
    testState.status = 'syncing';
    renderLayout();
    expect(screen.queryByText(/syncing|not synced|updated/i)).toBeNull();
    for (const name of ['Home', 'Jobs', 'Tracker']) expect(screen.getByRole('link', { name })).toBeTruthy();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
