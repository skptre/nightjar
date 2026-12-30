import { beforeEach, describe, expect, it } from 'vitest';
import { activeFilters, filterPostings, matchedParts, NO_FILTERS, searcher, type FilterState } from './filters';
import { lookalikeNotes, requisition } from './lookalikes';
import { filtersOf, findSaved, parseSavedSearches, readSavedSearches, saveSearch, updateSavedSearch } from './saved-searches';
import { cityLabel, placesByState, type PostingRowData } from './PostingRow';
import { locationMatches } from '@/lib/location';
import type { Profile } from '@/profile/types';

let n = 0;
const job = (title: string, rest: Partial<PostingRowData> = {}): PostingRowData => ({
  id: String(++n), company: 'Acme', company_slug: 'acme', title, location: 'Boston, MA', locations: ['Boston, MA'], url: '', source: '',
  first_seen_at: '2026-12-15T00:00:00Z', posted_at: '2026-12-15T00:00:00Z', closed_at: null, category: 'swe', category_tags: ['swe'], term: 'summer_2027',
  eligibility: null, score: null, score_breakdown: null, compensation: null, ...rest,
});
const state = (rest: Partial<FilterState> = {}): FilterState => ({ ...NO_FILTERS(), viewMode: 'all', search: '', newFrom: null, ...rest });
const seen = { since: null, opened: new Map<string, number>() } as never;
const context = { profile: null, watched: new Set<string>(), seen, now: Date.parse('2026-12-16T00:00:00Z') };
const titles = (rows: PostingRowData[], f: Partial<FilterState>, more = {}): string[] => filterPostings(rows, state(f), { ...context, ...more }).map((row) => row.title);

describe('search', () => {
  const swe = job('Software Engineer Intern', { company: 'Google' });
  it.each(['google software', 'swe boston', 'SWE', 'engineer, google', 'internship'])('finds it for "%s"', (query) => { expect(searcher(query)(swe)).toBe(true); });
  it.each(['google hardware', 'swe chicago', 'ngineer x'])('leaves it out for "%s"', (query) => { expect(searcher(query)(swe)).toBe(false); });
  it('marks what matched, short forms included', () => {
    const marked = (text: string, query: string): string[] => matchedParts(text, query).map(([a, b]) => text.slice(a, b));
    expect(marked('Software Engineer Intern', 'swe')).toEqual(['Software Engineer']);
    expect(marked('Front-End Developer', 'frontend')).toEqual(['Front-End']);
    expect(marked('Software Engineering Intern', 'swe')).toEqual(['Software Engineering']);
    expect(marked('C++ Developer', 'c++ dev')).toEqual(['C++', 'Dev']);
    expect(marked('Anything', '')).toEqual([]);
  });
});

describe('filters', () => {
  it('uses the posted date, falling back to when it was found', () => {
    const rows = [job('fresh', { posted_at: '2026-12-15T12:00:00Z' }), job('old', { posted_at: '2026-12-01T00:00:00Z' }), job('undated', { posted_at: null, first_seen_at: '2026-12-15T12:00:00Z' })];
    expect(titles(rows, { postedWithin: 1 })).toEqual(['fresh', 'undated']);
  });
  it('shows exactly the jobs left out for one reason', () => {
    const profile = { degree_type: 'bachelors', graduation: '2028-05', grad_window: ['2027-11', '2028-06'], current_class_year: 'unknown', work_auth: 'f1_opt_cpt', requires_sponsorship: true,
      target_categories: ['swe'], locations: [], excluded_companies: [], tiers: {}, contacts: {} } as Profile;
    const rows = [job('fits'), job('citizens', { highlights: { auth: 'citizen' } }), job('phd', { highlights: { degrees: ['PhD'] } })];
    expect(titles(rows, { viewMode: 'for-you', leftOut: 'auth' }, { profile })).toEqual(['citizens']);
    expect(titles(rows, { viewMode: 'for-you', leftOut: 'degree' }, { profile })).toEqual(['phd']);
    expect(titles(rows, { viewMode: 'for-you' }, { profile })).toEqual(['fits']);
  });
  it('names each filter in force, and turns off only that one', () => {
    const on = activeFilters(state({ selectedCategories: new Set(['swe', 'aero']) as never, locationFilter: ' Boston ', postedWithin: 3 }), null);
    expect(on.map((item) => item.label)).toEqual(expect.arrayContaining(['SWE', 'Aero', 'Boston', 'Last 3 days']));
    expect([...on.find((item) => item.label === 'SWE')!.off.selectedCategories!]).toEqual(['aero']);
    expect(activeFilters(state(), null)).toEqual([]);
  });
});

describe('lookalikes', () => {
  it('says what sets openings with the same title and place apart', () => {
    const a = job('Intern', { terms: ['Spring 2027'] }), b = job('Intern', { terms: ['Summer 2027'] });
    expect([...lookalikeNotes([a, b]).values()]).toEqual(['Spring 2027', 'Summer 2027']);
  });
  it('falls back to the job number, and says nothing when nothing differs', () => {
    const a = job('Intern', { url: 'https://x.com/jobs/JR113335' }), b = job('Intern', { url: 'https://x.com/jobs/JR113336' });
    expect([...lookalikeNotes([a, b]).values()]).toEqual(['Job JR113335', 'Job JR113336']);
    expect(lookalikeNotes([job('Same'), job('Same')]).size).toBe(0);
    expect(lookalikeNotes([job('One'), job('Two')]).size).toBe(0);
  });
  it('reads the employer’s number from its link', () => {
    expect(requisition('https://a.wd1.myworkdayjobs.com/x/Intern_R-12345')).toBe('R-12345');
    expect(requisition('https://boards.com/apply?gh_jid=5551234')).toBe('5551234');
    expect(requisition('https://jobs.com/careers')).toBeNull();
  });
});

describe('saved searches', () => {
  beforeEach(() => localStorage.clear());
  it('comes back the same, once', () => {
    const f = state({ viewMode: 'for-you', selectedCategories: new Set(['swe']) as never, locationFilter: 'Boston', postedWithin: 7, search: 'google' });
    const saved = saveSearch(f, null);
    expect(saved.name).toBe('“google”, SWE, Boston, Last week');
    expect(saveSearch(f, null).id).toBe(saved.id);
    expect(readSavedSearches()).toHaveLength(1);
    expect(findSaved({ ...filtersOf(saved), newFrom: null })?.id).toBe(saved.id);
    expect(findSaved(state())).toBeUndefined();
  });
  it('renames, but never to nothing', () => {
    const { id } = saveSearch(state({ search: 'nasa' }), null);
    updateSavedSearch(id, { name: '  Space  ' }); expect(readSavedSearches()[0]!.name).toBe('Space');
    updateSavedSearch(id, { name: '   ' }); expect(readSavedSearches()[0]!.name).toBe('Space');
  });
  it('ignores damaged storage', () => {
    expect(parseSavedSearches('{nope')).toEqual([]);
    expect(parseSavedSearches('[null,{"id":1},{"id":"a","name":"A","categories":"x"}]')).toEqual([expect.objectContaining({ id: 'a', categories: [] })]);
  });
});

describe('a job open at hundreds of stores', () => {
  const stores = [...Array.from({ length: 5 }, (_, i) => `Town${'abcde'[i]!}, TX`), 'Ocala, FL', 'Tampa, FL', ...['GA', 'AL', 'OH', 'NY', 'WA', 'OR', 'NV', 'ME'].map((state) => `Salem, ${state}`)];
  const row = job('Pharmacy Intern', { openings: 541, locations: stores, location: stores[0]! });
  it('says how many cities, and where most are', () => {
    expect(cityLabel(row)).toBe('15 cities');
    expect(placesByState(stores)).toMatch(/^TX 5 {2}· {2}FL 2 {2}· {2}AL 1.* and 2 more states$/);
  });
  it('still turns up when you filter by one of its places', () => {
    expect(locationMatches('Tampa', row.locations, row.location)).toBe(true);
  });
});

describe('the resume match', () => {
  const a = job('Robotics Intern'), b = job('Barista'), c = job('Data Intern'), fits = new Map([[a.id, 86], [b.id, 20], [c.id, 55]]);
  const fit = (id: string): number | null => fits.get(id) ?? null;
  it('puts the best match first when asked', () => {
    expect(titles([b, c, a], { matchSort: true }, { fit })).toEqual(['Robotics Intern', 'Data Intern', 'Barista']);
  });
  it('shows only strong matches when asked', () => {
    expect(titles([b, c, a], { strongOnly: true }, { fit })).toEqual(['Robotics Intern']);
  });
  it('changes nothing without a resume', () => {
    expect(titles([b, c, a], { matchSort: true, strongOnly: true })).toEqual(['Barista', 'Data Intern', 'Robotics Intern']);
  });
});
