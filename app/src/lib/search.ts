import { useSyncExternalStore } from 'react';

// The header search box is shared by every screen. Jobs keeps its query in the
// feed store; the tracker keeps its own here so the two never overwrite each other.
let trackerQuery = '';
const listeners = new Set<() => void>();

export function setTrackerQuery(value: string): void {
  trackerQuery = value;
  listeners.forEach((listener) => listener());
}

export function trackerQuerySnapshot(): string { return trackerQuery; }

export function useTrackerQuery(): string {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => trackerQuery);
}

export const SEARCH_INPUT_ID = 'nj-search';

export function focusHeaderSearch(): void {
  const input = document.getElementById(SEARCH_INPUT_ID) as HTMLInputElement | null;
  input?.focus();
  input?.select();
}

// ── Recent searches ────────────────────────────────────────────────────────
const RECENT_KEY = 'nightjar_recent_searches';
const KEEP = 5;
let recentCache: { text: string | null; value: string[] } | null = null;
function recentSearches(): string[] {
  const text = localStorage.getItem(RECENT_KEY);
  if (!recentCache || recentCache.text !== text) {
    let value: string[] = [];
    try { const saved: unknown = JSON.parse(text ?? '[]'); if (Array.isArray(saved)) value = saved.filter((item): item is string => typeof item === 'string').slice(0, KEEP); } catch { /* none */ }
    recentCache = { text, value };
  }
  return recentCache.value;
}
function writeRecent(next: string[]): void {
  try { if (next.length) localStorage.setItem(RECENT_KEY, JSON.stringify(next)); else localStorage.removeItem(RECENT_KEY); } catch { /* only a convenience */ }
  listeners.forEach((listener) => listener());
}
/** Keeps a search for next time. One still being typed replaces the shorter version of itself. */
export function rememberSearch(query: string): void {
  const text = query.trim();
  if (text.length < 2) return;
  const same = text.toLowerCase();
  writeRecent([text, ...recentSearches().filter((item) => !same.startsWith(item.toLowerCase()))].slice(0, KEEP));
}
export function forgetSearches(): void { writeRecent([]); }
export function useRecentSearches(): string[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, recentSearches);
}
