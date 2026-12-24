import { useSyncExternalStore } from 'react';

// What the user has already looked at in Jobs. Two things are remembered: which
// jobs they opened, and how far the list reached the last time they were here, so
// "new" can mean "arrived since you last looked" and stay true across restarts.

const OPENED_KEY = 'nightjar_opened_jobs';
const LOOKED_KEY = 'nightjar_jobs_looked';
/** Enough to outlast a season; the oldest are forgotten first. */
const MAX_OPENED = 4000;
/** Coming back within this long is still the same look, so a short break doesn't clear what was new. */
const SAME_LOOK_MS = 4 * 60 * 60_000;

interface Looked {
  /** Jobs that arrived after this are new. */
  since: string;
  /** The newest arrival shown so far. */
  upTo: string;
  /** When the list was last on screen. */
  at: string;
}
export interface Seen { opened: ReadonlyMap<string, number>; since: string | null }

let state: Seen | null = null;
const listeners = new Set<() => void>();

function readLooked(): Looked | null {
  try {
    const value = JSON.parse(localStorage.getItem(LOOKED_KEY) ?? 'null') as Looked | null;
    return value && [value.since, value.upTo, value.at].every((at) => typeof at === 'string' && Number.isFinite(Date.parse(at))) ? value : null;
  } catch { return null; }
}
function readOpened(): Map<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]');
    return new Map(Array.isArray(value) ? value.filter((item): item is [string, number] => Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number') : []);
  } catch { return new Map(); }
}

export function seenSnapshot(): Seen {
  return state ??= { opened: readOpened(), since: readLooked()?.since ?? null };
}
function set(next: Seen): void { state = next; listeners.forEach((listener) => listener()); }
function store(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* remembered until the app closes */ }
}

/** The user opened a job. */
export function markOpened(id: string, now = Date.now()): void {
  const current = seenSnapshot();
  if (current.opened.has(id)) return;
  const opened = new Map([...current.opened, [id, now] as const].slice(-MAX_OPENED));
  store(OPENED_KEY, [...opened]);
  set({ ...current, opened });
}

/** The list is on screen, showing jobs that arrived up to `newest`. */
export function noteLook(newest: string, now = Date.now()): void {
  if (!Number.isFinite(Date.parse(newest))) return;
  const last = readLooked();
  const at = new Date(now).toISOString();
  // The first look ever starts the clock: thousands of jobs at once are not news.
  const since = !last ? newest : now - Date.parse(last.at) > SAME_LOOK_MS ? last.upTo : last.since;
  store(LOOKED_KEY, { since, upTo: last && Date.parse(last.upTo) > Date.parse(newest) ? last.upTo : newest, at });
  if (seenSnapshot().since !== since) set({ ...seenSnapshot(), since });
}

/** Nothing up to now is new any more. Returns a way back. */
export function markAllSeen(): () => void {
  const last = readLooked();
  if (!last) return () => undefined;
  store(LOOKED_KEY, { ...last, since: last.upTo });
  set({ ...seenSnapshot(), since: last.upTo });
  return () => { store(LOOKED_KEY, { ...readLooked() ?? last, since: last.since }); set({ ...seenSnapshot(), since: last.since }); };
}

/** Whether a job arrived since the last look and hasn't been opened. */
export function isNew(posting: { id: string; first_seen_at: string }, seen: Seen): boolean {
  return seen.since !== null && !seen.opened.has(posting.id) && Date.parse(posting.first_seen_at) > Date.parse(seen.since);
}

export function useSeen(): Seen {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, seenSnapshot);
}
export function resetSeen(): void { state = null; listeners.forEach((listener) => listener()); }
