// In-memory view cache for the Jobs feed, living ABOVE React Router so it
// survives view unmount/remount during navigation. SQLite remains the durable
// source of truth; this store is a projection cache of already-loaded rows plus
// the ephemeral UI state (filters, sort, selection, scroll) a user expects to
// find unchanged when they return to Jobs.
//
// Lifetime = one app session. A workspace restore or reset triggers
// window.location.reload() (SettingsView / BackupSection), which tears down the
// JS context and re-initialises this singleton empty — so the cache can never
// outlive the data it mirrors. resetFeedStore() exists for the same reason in
// tests, where a single JS context renders the feed many times.

import { loadProfile } from '@/profile/profile-store';
import type { WorkMode } from '@/details/highlights';
import type { Why } from '@/match/match';
import type { PostingRowData } from './PostingRow';

const VIEW_MODE_KEY = 'nightjar_jobs_view_mode';
function savedViewMode(): 'for-you' | 'all' {
  try {
    const saved = localStorage.getItem(VIEW_MODE_KEY);
    if (saved === 'for-you' || saved === 'all') return saved;
    return loadProfile() ? 'for-you' : 'all';
  }
  catch { return 'all'; }
}

export interface FeedState {
  // Loaded, parsed rows (parsed once at load, not per keystroke).
  rawRows: PostingRowData[];
  // Newly-arrived rows held behind a "Show" affordance so the list does not
  // reorder under the user's cursor mid-scroll.
  pendingRows: PostingRowData[] | null;
  loaded: boolean;
  // Persisted UI state.
  viewMode: 'for-you' | 'all';
  selectedCategories: Set<string>;
  selectedDomains: Set<string>;
  selectedModes: Set<WorkMode>;
  search: string;
  locationFilter: string;
  companyFilter: string | null;
  // Posted within this many days.
  postedWithin: 1 | 3 | 7 | null;
  // Showing only new jobs, since this moment; null when showing everything.
  newFrom: number | null;
  // Looking at what For you left out, for one reason.
  leftOut: Why | null;
  // Best resume match first, instead of the view's own order.
  matchSort: boolean;
  // Only jobs the resume fits strongly.
  strongOnly: boolean;
  // The words in the open posting a highlight came from.
  quote: string | null;
  // The sheet's posting (null when closed) and the row expanded inline in the list.
  detailId: string | null;
  openId: string | null;
  selectedIndex: number;
  scrollTop: number;
  // Load bookkeeping: the last signature we loaded for (feed version +
  // local-mutation counter). A remount with the same signature
  // is served from cache instead of re-querying.
  loadedSignature: string | null;
  reloadKey: number;
}

function initialState(): FeedState {
  return {
    rawRows: [],
    pendingRows: null,
    loaded: false,
    viewMode: savedViewMode(),
    selectedCategories: new Set(),
    selectedDomains: new Set(),
    selectedModes: new Set(),
    search: '',
    locationFilter: '',
    companyFilter: null,
    postedWithin: null,
    newFrom: null,
    leftOut: null,
    matchSort: false,
    strongOnly: false,
    quote: null,
    detailId: null,
    openId: null,
    selectedIndex: 0,
    scrollTop: 0,
    loadedSignature: null,
    reloadKey: 0,
  };
}

let state: FeedState = initialState();
const listeners = new Set<() => void>();
// Monotonic token guarding against stale async loads overwriting newer results.
let epoch = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

export function feedSubscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function feedSnapshot(): FeedState {
  return state;
}

/** Patch state and notify subscribers (triggers a re-render of the feed). */
export function setFeed(patch: Partial<FeedState>): void {
  if (patch.viewMode) {
    try { localStorage.setItem(VIEW_MODE_KEY, patch.viewMode); } catch { /* storage can be unavailable */ }
  }
  state = { ...state, ...patch };
  emit();
}

/** Show these jobs with these tracker stages, ahead of the database. */
export function markStatuses(statuses: Record<string, string | null>): void {
  const mark = (rows: PostingRowData[]): PostingRowData[] => rows.map((row) =>
    Object.hasOwn(statuses, row.id) ? { ...row, application_status: statuses[row.id]! } : row);
  setFeed({ rawRows: mark(state.rawRows), pendingRows: state.pendingRows && mark(state.pendingRows) });
}

/**
 * The tracker changed somewhere other than Jobs. The affected jobs show it at
 * once, so nobody can act on a stale bookmark, and the list is then reread.
 */
export function trackerChanged(statuses: Record<string, string | null> = {}): void {
  if (Object.keys(statuses).length) markStatuses(statuses);
  setFeed({ reloadKey: state.reloadKey + 1 });
}

/**
 * Record the scroll offset WITHOUT notifying — scroll fires many times a second
 * and nothing needs to react to it except a one-time restore on remount, so a
 * re-render per frame would be pure waste.
 */
export function setScrollTopSilent(value: number): void {
  state.scrollTop = value;
}

/** Reserve the next load epoch; the caller keeps it to detect being superseded. */
export function nextLoadEpoch(): number {
  epoch += 1;
  return epoch;
}

export function currentLoadEpoch(): number {
  return epoch;
}

/** Clear the cache. The app relies on location.reload() for this; tests call it. */
export function resetFeedStore(): void {
  try { localStorage.removeItem(VIEW_MODE_KEY); } catch { /* tests or storage denial */ }
  state = initialState();
  epoch += 1;
  emit();
}
