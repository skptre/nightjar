import { useMemo, useSyncExternalStore } from 'react';
import { saveLocalValue } from '@/lib/storage';
import { companyKey, sameCompany } from '@/lib/company-key';
export interface WatchedCompany { slug: string; name: string; since: string; /** Only roles that fit the user, not every role. */ only?: 'fit' }
const key = 'nightjar_watched_companies';
const event = 'nightjar:watchlist';
function subscribe(callback: () => void): () => void {
  window.addEventListener(event, callback); window.addEventListener('storage', callback);
  return () => { window.removeEventListener(event, callback); window.removeEventListener('storage', callback); };
}
export function readWatchlist(): WatchedCompany[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(data) ? data.filter((item): item is WatchedCompany => Boolean(item)
      && typeof item.slug === 'string' && typeof item.name === 'string' && typeof item.since === 'string') : [];
  } catch { return []; }
}
/** The watched entry for a company, matched by slug or by name (one company can have several slugs). */
export function findWatched(list: WatchedCompany[], slug: string, name: string): WatchedCompany | undefined {
  return list.find(c => sameCompany(c, { company_slug: slug, company: name }));
}
export function toggleWatch(slug: string, name: string): void {
  const current = readWatchlist();
  const existing = findWatched(current, slug, name);
  const next = existing ? current.filter(c => c !== existing && companyKey(c.name) !== companyKey(name))
    : [...current, { slug, name, since: new Date().toISOString() }];
  saveLocalValue(key, JSON.stringify(next)); window.dispatchEvent(new Event(event));
}
/** Puts the list back the way it was, with each company's own start date. */
export function restoreWatchlist(list: WatchedCompany[]): void { saveLocalValue(key, JSON.stringify(list)); window.dispatchEvent(new Event(event)); }
/** Hear about every role here, or only the ones that fit. */
export function setWatchKind(slug: string, name: string, only: 'fit' | undefined): void {
  const current = readWatchlist(), watched = findWatched(current, slug, name);
  if (!watched) return;
  const { only: _, ...rest } = watched;
  saveLocalValue(key, JSON.stringify(current.map(c => c === watched ? { ...rest, ...(only ? { only } : {}) } : c))); window.dispatchEvent(new Event(event));
}
export function useWatchlist(): WatchedCompany[] {
  useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  return readWatchlist();
}
/** Watched companies as company keys, steady between renders. */
export function useWatchedKeys(): ReadonlySet<string> {
  const stored = useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new Set(readWatchlist().map(company => companyKey(company.name))), [stored]);
}
/** Watch several companies at once, keeping any already watched. */
export function watchAll(companies: { slug: string; name: string }[]): void {
  for (const { slug, name } of companies) if (!findWatched(readWatchlist(), slug, name)) toggleWatch(slug, name);
}
