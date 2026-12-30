import { DOMAIN_OPTIONS, matchesRoleSelection } from '@/classify/role-taxonomy';
import { CATEGORY_OPTIONS } from '@/classify/types';
import { MODE_LABEL, type WorkMode } from '@/details/highlights';
import { companyKey } from '@/lib/company-key';
import { locationMatches, postingLocations } from '@/lib/location';
import { forYou, leftOut, type Why } from '@/match/match';
import type { Profile } from '@/profile/types';
import type { FeedState } from './feed-store';
import { postedAt, workMode, type PostingRowData } from './PostingRow';
import { isNew, type Seen } from './seen';

/** Everything that decides which jobs the list shows. */
export type FilterState = Pick<FeedState, 'viewMode' | 'selectedCategories' | 'selectedDomains' | 'selectedModes' | 'companyFilter'
  | 'locationFilter' | 'postedWithin' | 'newFrom' | 'leftOut' | 'search'> & Partial<Pick<FeedState, 'matchSort' | 'strongOnly'>>;
export const NO_FILTERS = (): Omit<FilterState, 'viewMode' | 'search' | 'newFrom'> => ({
  selectedCategories: new Set(), selectedDomains: new Set(), selectedModes: new Set(), companyFilter: null, locationFilter: '', postedWithin: null, leftOut: null,
});
export const POSTED_OPTIONS = [{ value: 1, label: 'Last 24 hours' }, { value: 3, label: 'Last 3 days' }, { value: 7, label: 'Last week' }] as const;
export const MODES = Object.entries(MODE_LABEL) as [WorkMode, string][];
export const WHY_LABEL: Record<Why, string> = {
  role: 'Other kinds of roles', auth: 'Work authorization', degree: 'A different degree', graduation: 'A different graduation date',
  kind: 'Not what you’re looking for', place: 'Outside your places', company: 'Companies you left out', ended: 'Too late to join',
};

// ── Search ────────────────────────────────────────────────────────────────
// Short forms people type, and how postings spell them.
const ALIASES: Record<string, string[]> = {
  swe: ['software engineer', 'software developer', 'software development engineer'], sde: ['software development engineer', 'software engineer', 'software developer'],
  ml: ['machine learning'], ai: ['artificial intelligence'], nlp: ['natural language'], cv: ['computer vision'], ds: ['data scien'], de: ['data engineer'],
  pm: ['product manage', 'program manage', 'project manage'], tpm: ['technical program'], apm: ['associate product'], ux: ['user experience'], ui: ['user interface'],
  frontend: ['front end'], backend: ['back end'], fullstack: ['full stack'], sre: ['site reliability'], qa: ['quality assurance'], hw: ['hardware'], fw: ['firmware'],
  ee: ['electrical engineer'], ece: ['electrical', 'computer engineer'], me: ['mechanical engineer'], meche: ['mechanical engineer'], mech: ['mechanical'], gnc: ['guidance navigation', 'guidance'],
  ib: ['investment bank'], hr: ['human resources'], ng: ['new grad'], coop: ['co op'], internship: ['intern'], biz: ['business'],
  nyc: ['new york'], sf: ['san francisco'], la: ['los angeles'], dc: ['washington'], bay: ['san francisco', 'bay area'],
};
const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim()} `;
const words = new WeakMap<PostingRowData, string>();
function wordsOf(posting: PostingRowData): string {
  let text = words.get(posting);
  if (text === undefined) words.set(posting, text = plain(`${posting.title} | ${posting.company} | ${postingLocations(posting.locations, posting.location).join(' | ')}`));
  return text;
}
const finds = (text: string, term: string): boolean => text.includes(` ${term}`) || (term.length > 3 && text.includes(term));
/** Every word typed has to appear, in any order: "boston swe", "google software". */
export function searcher(query: string): (posting: PostingRowData) => boolean {
  const terms = plain(query).trim().split(' ').filter(Boolean).map((term) => [term, ...ALIASES[term] ?? []]);
  return (posting) => { const text = wordsOf(posting); return terms.every((spellings) => spellings.some((spelling) => finds(text, spelling))); };
}
/** The parts of a title or company name a search matched, as [start, end) pairs. */
export function matchedParts(text: string, query: string): [number, number][] {
  // A word still being typed marks what matches so far; a spelled-out short form marks whole words.
  const terms = plain(query).trim().split(' ').filter(Boolean).flatMap((term) => [[term, ''], ...(ALIASES[term] ?? []).map((spelling) => [spelling, '[\\p{L}\\p{N}]*'])]) as [string, string][];
  const lower = text.toLowerCase();
  const found: [number, number][] = [];
  for (const [term, rest] of terms) {
    const pattern = new RegExp(`${term.length > 3 ? '' : '(?<![\\p{L}\\p{N}])'}${term.split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+')}${rest}`, 'gu');
    for (const match of lower.matchAll(pattern)) found.push([match.index, match.index + match[0].length]);
  }
  return found.sort((a, b) => a[0] - b[0]).reduce<[number, number][]>((merged, [from, to]) => {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to); else merged.push([from, to]);
    return merged;
  }, []);
}

/** Whether a job belongs in the list of new ones. One opened while looking through it stays put. */
export function inNewList(posting: PostingRowData, seen: Seen, from: number): boolean {
  if (isNew(posting, seen)) return true;
  return seen.since !== null && Date.parse(posting.first_seen_at) > Date.parse(seen.since) && (seen.opened.get(posting.id) ?? 0) >= from;
}

// ── Filtering ─────────────────────────────────────────────────────────────
export interface FilterContext {
  profile: Profile | null; watched: ReadonlySet<string>; seen: Seen; now?: number;
  /** How well the person's resume fits a job, 0-100, when worked out. */
  fit?: ((id: string) => number | null) | undefined;
}

/**
 * For you with a resume: how well it fits counts alongside everything else. A strong fit
 * (80) moves a job up about as much as being posted today; a weak one (20) moves it down as much.
 */
const MATCH_WEIGHT = 0.8, MATCH_MIDDLE = 50;
/** A strong match, as the Match column marks it. */
export const STRONG = 70;
export function withFit<T extends { posting: PostingRowData; match: { score: number } }>(items: T[], fit: FilterContext['fit']): T[] {
  if (!fit) return items;
  const by = (item: T): number => { const s = fit(item.posting.id); return item.match.score + (s === null ? 0 : MATCH_WEIGHT * (s - MATCH_MIDDLE)); };
  return items.map((item) => [item, by(item)] as const).sort((a, b) => b[1] - a[1]).map(([item]) => item);
}
/** Best fit first; jobs not yet worked out keep their place after them. */
export function byFit(rows: PostingRowData[], fit: NonNullable<FilterContext['fit']>): PostingRowData[] {
  return rows.map((row, i) => [row, fit(row.id), i] as const).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1) || a[2] - b[2]).map(([row]) => row);
}

export function filterPostings(rows: PostingRowData[], f: FilterState, { profile, watched, seen, now = Date.now(), fit }: FilterContext): PostingRowData[] {
  const options = { watched, anyRole: f.selectedCategories.size > 0 };
  // For you starts from the jobs that suit the profile, best first. Roles picked in Filters replace the profile's.
  const from = profile && f.leftOut ? leftOut(rows, profile, { watched }).flatMap((item) => item.why === f.leftOut ? [item.posting] : [])
    : f.viewMode === 'for-you' && profile ? withFit(forYou(rows, profile, options), fit).map((item) => item.posting) : rows;
  const searched = f.search.trim() ? searcher(f.search) : null;
  const oldest = f.postedWithin ? now - f.postedWithin * 86400000 : null;
  const kept = from.filter((posting) => {
    // A company filter is a slug, or a company key that covers all of a company's slugs.
    if (f.companyFilter && posting.company_slug !== f.companyFilter && companyKey(posting.company) !== f.companyFilter) return false;
    if (f.newFrom !== null && !inNewList(posting, seen, f.newFrom)) return false;
    if (oldest !== null && Date.parse(postedAt(posting)) < oldest) return false;
    if (!locationMatches(f.locationFilter, posting.locations, posting.location)) return false;
    if (f.selectedModes.size) {
      const mode = workMode(posting);
      if (!mode || !f.selectedModes.has(mode)) return false;
    }
    if (!matchesRoleSelection(posting.category_tags, posting.domain_tags ?? [], f.selectedCategories, f.selectedDomains)) return false;
    if (f.strongOnly && fit && (fit(posting.id) ?? 0) < STRONG) return false;
    return !searched || searched(posting);
  });
  return f.matchSort && fit ? byFit(kept, fit) : kept;
}

// ── Chips ─────────────────────────────────────────────────────────────────
export interface ActiveFilter { key: string; label: string; /** Turns just this one off. */ off: Partial<FeedState> }
function without<T>(set: ReadonlySet<T>, value: T): Set<T> { const next = new Set(set); next.delete(value); return next; }

/** The filters in force, in the order Filters lists them. The view and the search are separate choices. */
export function activeFilters(f: Omit<FilterState, 'search' | 'newFrom' | 'viewMode'>, companyName: string | null): ActiveFilter[] {
  return [
    ...(f.leftOut ? [{ key: 'left-out', label: `Left out: ${WHY_LABEL[f.leftOut]}`, off: { leftOut: null } }] : []),
    ...(f.companyFilter ? [{ key: 'company', label: companyName ?? f.companyFilter, off: { companyFilter: null } }] : []),
    ...CATEGORY_OPTIONS.filter((o) => f.selectedCategories.has(o.value)).map((o) => ({ key: `role-${o.value}`, label: o.shortLabel, off: { selectedCategories: without(f.selectedCategories, o.value) } })),
    ...DOMAIN_OPTIONS.filter((o) => f.selectedDomains.has(o.value)).map((o) => ({ key: `field-${o.value}`, label: o.label, off: { selectedDomains: without(f.selectedDomains, o.value) } })),
    ...MODES.filter(([mode]) => f.selectedModes.has(mode)).map(([mode, label]) => ({ key: `mode-${mode}`, label, off: { selectedModes: without(f.selectedModes, mode) } })),
    ...(f.locationFilter.trim() ? [{ key: 'place', label: f.locationFilter.trim(), off: { locationFilter: '' } }] : []),
    ...(f.postedWithin ? [{ key: 'posted', label: POSTED_OPTIONS.find((o) => o.value === f.postedWithin)?.label ?? 'Recent', off: { postedWithin: null } }] : []),
  ];
}
