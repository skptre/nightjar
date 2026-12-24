import type { NavigateFunction } from 'react-router-dom';
import { NO_FILTERS } from '@/views/Feed/filters';
import { filtersOf, readSavedSearches } from '@/views/Feed/saved-searches';
import { feedSnapshot, setFeed, type FeedState } from '@/views/Feed/feed-store';
import { companyKey } from '@/lib/company-key';

/** What a notification, or a button in one, is about. */
export type Target = { kind: 'job'; id: string; company?: string } | { kind: 'company'; name: string } | { kind: 'search'; id: string }
  | { kind: 'application'; id: string } | { kind: 'tracker' } | { kind: 'jobs' };

/** Jobs, showing exactly this. Filters left on from before would hide what the user came for. */
export function showJobs(patch: Partial<FeedState> = {}): void {
  // A job announced a moment ago may still be waiting behind "Show".
  const { pendingRows } = feedSnapshot();
  if (pendingRows) setFeed({ rawRows: pendingRows, pendingRows: null });
  setFeed({ ...NO_FILTERS(), search: '', newFrom: null, detailId: null, openId: null, quote: null, scrollTop: 0, selectedIndex: 0, ...patch });
}

export function openTarget(target: Target, navigate: NavigateFunction): void {
  switch (target.kind) {
    case 'job': showJobs({ viewMode: 'all', companyFilter: target.company ? companyKey(target.company) : null, detailId: target.id, openId: target.id }); void navigate('/jobs'); return;
    case 'company': showJobs({ viewMode: 'all', companyFilter: companyKey(target.name) }); void navigate('/jobs'); return;
    case 'search': {
      const saved = readSavedSearches().find((item) => item.id === target.id);
      showJobs(saved ? filtersOf(saved) : {}); void navigate('/jobs'); return;
    }
    case 'application': void navigate(`/applications?job=${encodeURIComponent(target.id)}`); return;
    case 'tracker': void navigate('/applications'); return;
    default: void navigate('/jobs');
  }
}

const KINDS = new Set(['job', 'company', 'search', 'application', 'tracker', 'jobs']);
export function parseTarget(text: unknown): Target | null {
  try {
    const value = JSON.parse(String(text)) as Record<string, unknown> | null;
    if (!value || !KINDS.has(String(value.kind))) return null;
    if ((value.kind === 'job' || value.kind === 'search' || value.kind === 'application') && typeof value.id !== 'string') return null;
    if (value.kind === 'company' && typeof value.name !== 'string') return null;
    return value as unknown as Target;
  } catch { return null; }
}
