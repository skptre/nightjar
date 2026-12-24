import { useSyncExternalStore } from 'react';
import { saveLocalValue } from '@/lib/storage';
import { activeFilters, NO_FILTERS, type FilterState } from './filters';

// A set of filters the user wants back with one click.
export const SAVED_SEARCHES_KEY = 'nightjar_saved_searches';
const MAX_NAME = 60;

export interface SavedSearch {
  id: string;
  name: string;
  forYou: boolean;
  categories: string[];
  domains: string[];
  modes: string[];
  company: string | null;
  location: string;
  postedWithin: number | null;
  search: string;
  /** Tell the user when a new job matches, and from when. */
  alertSince?: string | undefined;
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
export function parseSavedSearches(text: string | null): SavedSearch[] {
  try {
    const value: unknown = JSON.parse(text ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.flatMap((raw: unknown) => {
      const item = raw as Record<string, unknown> | null;
      if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') return [];
      return [{ id: item.id, name: item.name.slice(0, MAX_NAME), forYou: item.forYou === true, categories: strings(item.categories), domains: strings(item.domains), modes: strings(item.modes),
        company: typeof item.company === 'string' ? item.company : null, location: typeof item.location === 'string' ? item.location : '',
        postedWithin: typeof item.postedWithin === 'number' ? item.postedWithin : null, search: typeof item.search === 'string' ? item.search : '',
        ...(typeof item.alertSince === 'string' && Number.isFinite(Date.parse(item.alertSince)) ? { alertSince: item.alertSince } : {}) }];
    });
  } catch { return []; }
}

const EVENT = 'nightjar:saved-searches';
let cache: { text: string | null; value: SavedSearch[] } | null = null;
export function readSavedSearches(): SavedSearch[] {
  const text = localStorage.getItem(SAVED_SEARCHES_KEY);
  if (cache?.text !== text) cache = { text, value: parseSavedSearches(text) };
  return cache!.value;
}
export function writeSavedSearches(next: SavedSearch[]): void {
  saveLocalValue(SAVED_SEARCHES_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(EVENT));
}
export function useSavedSearches(): SavedSearch[] {
  return useSyncExternalStore((listener) => { window.addEventListener(EVENT, listener); return () => window.removeEventListener(EVENT, listener); }, readSavedSearches);
}

/** The filters a saved search stands for. */
export function filtersOf(search: SavedSearch): Omit<FilterState, 'newFrom'> {
  return { ...NO_FILTERS(), viewMode: search.forYou ? 'for-you' : 'all', selectedCategories: new Set(search.categories), selectedDomains: new Set(search.domains),
    selectedModes: new Set(search.modes as never[]), companyFilter: search.company, locationFilter: search.location, postedWithin: search.postedWithin as never, search: search.search };
}
const same = (a: Omit<SavedSearch, 'id' | 'name' | 'alertSince'>): string => JSON.stringify([a.forYou, [...a.categories].sort(), [...a.domains].sort(), [...a.modes].sort(), a.company, a.location.trim().toLowerCase(), a.postedWithin, a.search.trim().toLowerCase()]);
function describe(f: FilterState): Omit<SavedSearch, 'id' | 'name'> {
  return { forYou: f.viewMode === 'for-you', categories: [...f.selectedCategories], domains: [...f.selectedDomains], modes: [...f.selectedModes], company: f.companyFilter,
    location: f.locationFilter.trim(), postedWithin: f.postedWithin, search: f.search.trim() };
}
/** The saved search that already covers these filters, if there is one. */
export function findSaved(f: FilterState, list = readSavedSearches()): SavedSearch | undefined {
  const key = same(describe(f));
  return list.find((item) => same(item) === key);
}
export function saveSearch(f: FilterState, companyName: string | null): SavedSearch {
  const existing = findSaved(f);
  if (existing) return existing;
  const name = [...(f.search.trim() ? [`“${f.search.trim()}”`] : []), ...activeFilters(f, companyName).map((item) => item.label)].join(', ').slice(0, MAX_NAME) || 'All jobs';
  const saved: SavedSearch = { id: crypto.randomUUID(), name, ...describe(f) };
  writeSavedSearches([...readSavedSearches(), saved]);
  return saved;
}
export function updateSavedSearch(id: string, patch: Partial<Pick<SavedSearch, 'name' | 'alertSince'>>): void {
  writeSavedSearches(readSavedSearches().map((item) => item.id === id ? { ...item, ...patch, ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, MAX_NAME) || item.name } : {}) } : item));
}
