import { gradFit, gradMonth, needsSchoolAfter } from './grad-rule';
import { companyKey } from '@/lib/company-key';
import { locationMatches, postingLocations } from '@/lib/location';
import type { DegreeType, Profile } from '@/profile/types';
import { postedAt, workMode, type PostingRowData } from '@/views/Feed/PostingRow';

/*
 * "For you": which open jobs suit this person, best first. It reads the facts the
 * feed already carries (degree, graduation, work authorization, field, place), so it
 * runs over the whole list in a few milliseconds and a profile change shows at once.
 *
 * A job is left out only when the posting itself rules the person out. When a posting
 * doesn't say, the job stays and simply ranks below ones that clearly fit.
 */

export const FITS_GRADUATION = 'Fits your graduation';
export interface Match { score: number; reasons: string[] }
/** What a job was left out for. */
export type Why = 'role' | 'auth' | 'degree' | 'graduation' | 'kind' | 'place' | 'company' | 'ended';
export interface Obstacle { why: Why; text: string }
export interface MatchedPosting { posting: PostingRowData; match: Match }
export interface MatchOptions {
  now?: Date;
  /** Company keys the user watches; their roles rank a little higher. */
  watched?: ReadonlySet<string>;
  /** The user picked roles in Filters, so those replace the ones in the profile. */
  anyRole?: boolean;
  /** Told why each job is left out. Given one, the matcher reads on to find every reason. */
  onObstacle?: (obstacle: Obstacle) => void;
}

const DEGREE_TAG: Record<DegreeType, string> = { bachelors: 'BS', masters: 'MS', phd: 'PhD' };
const INTERN = /\b(?:intern(?:ship)?s?|co[- ]?ops?|summer (?:analyst|associate)|fellows?(?:hip)?|apprentice(?:ship)?)\b/i;
const NEW_GRAD = /\b(?:new|recent|university|college|early)[- ]+(?:grad(?:uate)?s?|career)\b|\bentry[- ]level\b|\bfull[- ]time\b|\bgraduate (?:program|scheme|engineer|analyst)\b/i;
/** Open only to people who already worked there. */
const RETURNING = /\bintern(?:ship)? conversions?\b|\b(?:interns?|co-?ops?|employees) only\b|\breturn(?:ing)? (?:intern|offer)s?\b/i;
const EXPERIENCED = /\b(?:senior|sr\.?|staff|principal|lead|director|experienced|II|III|IV)\b/;
const SEASON_YEAR = /\b(spring|summer|fall|autumn|winter)\s*,?\s*(20\d\d)\b|\b(20\d\d)\s+(spring|summer|fall|autumn|winter)\b/gi;
/** The month (from January of that year) after which nobody new joins the term. */
const SEASON_END: Record<string, number> = { spring: 3, summer: 7, fall: 10, autumn: 10, winter: 14 };
const DAY = 86400000;

/** Whether the title names a term too far along to join. */
export function termIsOver(title: string, now: Date): boolean {
  const current = now.getFullYear() * 12 + now.getMonth() + 1;
  const terms = [...title.matchAll(SEASON_YEAR)].map((m) => Number(m[2] ?? m[3]) * 12 + SEASON_END[(m[1] ?? m[4])!.toLowerCase()]!);
  const years = [...title.matchAll(/\b20[12]\d\b/g)].map((m) => Number(m[0]));
  if (years.some((year) => year > now.getFullYear())) return false;
  if (terms.length) return Math.max(...terms) < current;
  // "2026 Software Intern" in the autumn of 2026 is last season's posting.
  return years.length > 0 && INTERN.test(title) && (Math.max(...years) < now.getFullYear() || now.getMonth() >= 8);
}

export function isFullTimeRole(posting: Pick<PostingRowData, 'title' | 'term'>): boolean {
  if (INTERN.test(posting.title)) return false;
  return posting.term === 'new_grad' || NEW_GRAD.test(posting.title);
}

export function createMatcher(profile: Profile, options: MatchOptions = {}): (posting: PostingRowData) => Match | null {
  const now = options.now ?? new Date();
  const roles = options.anyRole ? new Set<string>() : new Set(profile.target_categories ?? []);
  const places = (profile.locations ?? []).filter((place) => !/^(?:us|usa|united states|any|anywhere)$/i.test(place.trim()));
  const excluded = new Set((profile.excluded_companies ?? []).map((name) => companyKey(name)));
  const degree = profile.degree_type ? DEGREE_TAG[profile.degree_type] : null;
  const grad = gradMonth(profile.graduation);
  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const wants = profile.looking_for ?? 'both';
  const monthsToGrad = grad === null ? null : grad - thisMonth;
  const keys = new Map<string, string>();
  const keyOf = (company: string): string => {
    let key = keys.get(company);
    if (key === undefined) keys.set(company, key = companyKey(company));
    return key;
  };

  // True when the job should be dropped here and now; false while collecting every reason.
  const { onObstacle } = options;
  let blocked = false;
  const stop = (why: Why, text: string): boolean => {
    if (!onObstacle) return true;
    blocked = true;
    onObstacle({ why, text });
    return false;
  };

  return (posting) => {
    blocked = false;
    const h = posting.highlights;
    const auth = h?.auth ?? posting.listed?.auth;
    const degrees = h?.degrees ?? posting.listed?.degrees;
    const title = posting.title;
    const reasons: string[] = [];
    let score = 0;

    // What they want to do.
    if (roles.size) {
      if (posting.category && roles.has(posting.category)) score += 30;
      else if (posting.category_tags.some((tag) => roles.has(tag))) score += 20;
      else if (stop('role', 'A different kind of role')) return null;
    }
    if (excluded.size && excluded.has(keyOf(posting.company)) && stop('company', 'A company you left out')) return null;

    // Whether they're allowed to take it.
    const student = profile.work_auth === 'f1_opt_cpt';
    const fullTime = isFullTimeRole(posting);
    if (auth === 'citizen' && profile.work_auth !== 'us_citizen' && known(profile.work_auth) && stop('auth', 'US citizens only')) return null;
    if (auth === 'us_person' && !['us_citizen', 'permanent_resident'].includes(profile.work_auth) && known(profile.work_auth)
      && stop('auth', 'US citizens and green card holders only')) return null;
    if (auth === 'no_sponsorship' && profile.requires_sponsorship) {
      // Most employers that don't sponsor still take CPT and OPT, so an F-1 student keeps these
      // unless the posting rules those out too.
      if (!student && stop('auth', 'No visa sponsorship')) return null;
      if (!h?.cpt && !h?.opt) score -= 8;
    }
    if (student && h) {
      // CPT ends at graduation, so a full-time job needs OPT; an internship can use either.
      const needsOpt = fullTime || (profile.authorization_path !== undefined && profile.authorization_path !== 'cpt');
      if ((needsOpt ? h.opt === false : h.cpt === false && h.opt !== true) && stop('auth', needsOpt ? 'OPT not accepted' : h.opt === false ? 'CPT and OPT not accepted' : 'CPT not accepted')) return null;
      if (needsOpt ? h.opt : h.cpt ?? h.opt) { score += 8; reasons.push(h.cpt && h.opt ? 'Accepts CPT and OPT' : h.cpt ? 'Accepts CPT' : 'Accepts OPT'); }
    }
    if (auth === 'sponsorship' && profile.requires_sponsorship) { score += 12; reasons.push('Sponsors visas'); }

    // Their degree. A school of pharmacy or business posting names only its own.
    const doctoral = /\bph\.?d\b|\bpost-?doc/i.test(title);
    if (degree && degrees?.length) {
      if (degrees.includes(degree)) score += degree === 'BS' ? 4 : degrees.includes('BS') ? 6 : 14;
      else if (degree === 'BS' || !degrees.some((d) => d === 'BS' || d === 'MS' || d === 'PhD')) { if (stop('degree', `Asks for ${orList(degrees)}`)) return null; }
      else score -= 10;
    } else if (degree && doctoral && degree !== 'PhD' && stop('degree', 'For PhD students')) return null;
    if (degree === 'PhD' && doctoral) score += 10;
    if (degree && /\b(?:mba|pharmd|jd|law student)\b/i.test(title) && stop('degree', 'For a different degree')) return null;

    // When they graduate.
    if (wants !== 'both' && fullTime !== (wants === 'new_grad') && stop('kind', fullTime ? 'A full-time role, not an internship' : 'An internship, not a full-time role')) return null;
    let fit = gradFit(h?.grad, profile.graduation, now);
    // "Junior or senior" speaks to undergraduates, so it says nothing about a master's student.
    if (degree && degree !== 'BS' && !/\b20\d\d\b/.test(h?.grad ?? '')) fit = 'unknown';
    if (fit === 'no' && stop('graduation', `${h!.grad!}. You graduate ${monthName(profile.graduation)}`)) return null;
    if (fit === 'yes') { score += 14; reasons.push(FITS_GRADUATION); }
    if (fit === 'close') score -= 4;
    if (monthsToGrad !== null) {
      if (fullTime) {
        if (monthsToGrad > 13 && fit !== 'yes' && fit !== 'no' && stop('graduation', `Starts before you graduate in ${monthName(profile.graduation)}`)) return null;
        score += 18;
      } else if (monthsToGrad < 0 && fit !== 'yes') {
        score -= 25; // most internships want someone still enrolled
      } else {
        // An internship that needs a return to school, next summer or in a named term.
        const summer = (now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear()) * 12 + 7;
        if (grad! < summer && fit !== 'yes') { if (needsSchoolAfter(h?.grad) && stop('graduation', 'You’d need a semester left afterwards')) return null; score -= 12; }
      }
    }

    // Postings nobody should spend time on.
    if (termIsOver(title, now) && stop('ended', 'This term has already started')) return null;
    if (RETURNING.test(title) && stop('ended', 'Only for people who worked there before')) return null;
    const days = (now.getTime() - Date.parse(postedAt(posting))) / DAY;
    if (days > 540 && stop('ended', 'Posted over 18 months ago')) return null;
    if (!INTERN.test(title) && EXPERIENCED.test(title)) score -= 20;
    if (/\bvolunteer|\bunpaid\b/i.test(title)) score -= 20;

    // Where they want to be. No answer costs nothing, since many live anywhere for a summer.
    if (places.length) {
      const place = places.find((wanted) => /^remote$/i.test(wanted) ? workMode(posting) === 'remote' : locationMatches(wanted, posting.locations, posting.location));
      if (place) { score += 24; reasons.unshift(place); }
      else if (workMode(posting) === 'remote') score += 10;
      else if (postingLocations(posting.locations, posting.location).length === 0) score += 4;
      else if (profile.only_locations && stop('place', 'Outside the places you picked')) return null;
    }

    if (options.watched?.size && options.watched.has(keyOf(posting.company))) { score += 10; reasons.push('You watch them'); }
    const tier = profile.tiers?.[posting.company_slug];
    if (tier) score += tier === 1 ? 12 : tier === 2 ? 6 : -6;
    // Applying early matters more than anything else that isn't about fit.
    score += 26 * Math.exp(-Math.max(0, Number.isFinite(days) ? days : 60) / 16);
    if (posting.pay_label) score += 2;
    if (h?.looks_for?.length || h?.responsibilities?.length) score += 3;
    return blocked ? null : { score, reasons };
  };
}

const orList = (items: readonly string[]): string => items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)!}` : items[0] ?? '';
/** "2028-05" as "May 2028". */
function monthName(value: string): string {
  const month = gradMonth(value);
  return month === null ? value : new Date(Math.floor(month / 12), month % 12, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}
const known = (value: string): boolean => value !== '' && value !== 'unknown';

/** Every job that suits the person, best first, without one company filling the top. */
export function rankForYou(rows: readonly PostingRowData[], profile: Profile, options: MatchOptions = {}): MatchedPosting[] {
  const match = createMatcher(profile, options);
  const found: MatchedPosting[] = [];
  for (const posting of rows) {
    const result = match(posting);
    if (!result) continue;
    // A job in several cities shows the one the person asked for, not whichever came first.
    const at = posting.locations.length > 1 ? posting.locations.findIndex((l) => profile.locations?.some((wanted) => locationMatches(wanted, [l]))) : 0;
    found.push({ match: result, posting: at > 0
      ? { ...posting, locations: [posting.locations[at]!, ...posting.locations.filter((_, i) => i !== at)] } : posting });
  }
  const best = (a: MatchedPosting, b: MatchedPosting): number => b.match.score - a.match.score;
  found.sort(best);
  // Each further role from a company gives way a little, so 40 openings at one place don't bury the rest.
  const seen = new Map<string, number>();
  for (const item of found) {
    const nth = seen.get(item.posting.company) ?? 0;
    seen.set(item.posting.company, nth + 1);
    item.match.score -= Math.min(nth * 4, 32);
  }
  return found.sort(best);
}

export interface Fit {
  /** What the posting says that rules this person out. */
  against: string[];
  /** What this person should find out first, because the posting doesn't say. */
  ask: string | null;
  /** What speaks for it. */
  good: string[];
}

/**
 * How one posting suits the person, in the posting's own terms. Roles are left alone:
 * whoever opened it is already interested in the kind of work.
 */
export function explainFit(posting: PostingRowData, profile: Profile, options: Pick<MatchOptions, 'now' | 'watched'> = {}): Fit {
  const against = new Map<Why, string>();
  const judge = createMatcher({ ...profile, only_locations: false, excluded_companies: [] }, { ...options, anyRole: true,
    onObstacle: ({ why, text }) => { if (!against.has(why)) against.set(why, text); } });
  const match = judge(posting);
  const h = posting.highlights;
  const auth = h?.auth ?? posting.listed?.auth;
  let ask: string | null = null;
  if (!against.has('auth') && (profile.work_auth === 'f1_opt_cpt' || profile.requires_sponsorship)) {
    // Most postings say nothing, and only someone on a visa needs to hear that.
    const student = profile.work_auth === 'f1_opt_cpt';
    if (student && h?.cpt === undefined && h?.opt === undefined) ask = auth === 'no_sponsorship' ? 'No visa sponsorship, and it doesn’t say if CPT or OPT is fine' : auth === undefined ? 'Doesn’t say whether it takes CPT or OPT' : null;
    else if (!student && auth === undefined) ask = 'Doesn’t say whether it sponsors visas';
  }
  return { against: [...against.values()], ask, good: match ? match.reasons : [] };
}

export interface LeftOut { posting: PostingRowData; why: Why }
/** The jobs For you leaves out, each with the first thing that ruled it out. */
export function leftOut(rows: readonly PostingRowData[], profile: Profile, options: MatchOptions = {}): LeftOut[] {
  let first: Why | null = null;
  const match = createMatcher(profile, { ...options, onObstacle: ({ why }) => { first ??= why; } });
  return rows.flatMap((posting) => { first = null; match(posting); return first ? [{ posting, why: first }] : []; });
}

// Jobs, Home and setup all ask the same question of the same list.
let cache: { rows: readonly PostingRowData[]; key: string; result: MatchedPosting[] } | null = null;
export function forYou(rows: readonly PostingRowData[], profile: Profile, options: MatchOptions = {}): MatchedPosting[] {
  const key = JSON.stringify([profile, options.anyRole ?? false, [...(options.watched ?? [])], Math.floor((options.now?.getTime() ?? Date.now()) / 3_600_000)]);
  if (cache?.rows !== rows || cache.key !== key) cache = { rows, key, result: rankForYou(rows, profile, options) };
  return cache.result;
}
