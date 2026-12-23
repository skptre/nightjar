// Highlights: the short, fixed-format summary the poller extracts from each
// description (poller/highlights) and publishes with the listing. Every field is
// optional; when one is missing the UI shows its fallback instead of a guess.

export type AuthRule = 'citizen' | 'us_person' | 'no_sponsorship' | 'sponsorship';
export type WorkMode = 'onsite' | 'hybrid' | 'remote';
export type PayUnit = 'hour' | 'week' | 'month' | 'year';

export interface HighlightPay {
  min: number;
  max: number;
  unit: PayUnit;
  /** The posting didn't name the period; it was inferred from the amount. */
  estimated?: boolean;
}

export interface Highlights {
  responsibilities?: string[];
  looks_for?: string[];
  grad?: string;
  degrees?: string[];
  majors?: string[];
  auth?: AuthRule;
  /** Whether F-1 students on each may take the job. Separate from sponsorship, and absent unless the posting says. */
  cpt?: boolean;
  opt?: boolean;
  mode?: WorkMode;
  pay?: HighlightPay;
}

const AUTH_RULES = new Set<string>(['citizen', 'us_person', 'no_sponsorship', 'sponsorship']);
const MODES = new Set<string>(['onsite', 'hybrid', 'remote']);
const UNITS = new Set<string>(['hour', 'week', 'month', 'year']);

function strings(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').slice(0, max);
  return out.length ? out : undefined;
}

/** Accept only well-formed fields: a malformed one is dropped, never shown. */
export function parseHighlights(value: unknown): Highlights | null {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out: Highlights = {};
  const responsibilities = strings(raw['responsibilities'], 2);
  if (responsibilities) out.responsibilities = responsibilities;
  const looksFor = strings(raw['looks_for'], 3);
  if (looksFor) out.looks_for = looksFor;
  if (typeof raw['grad'] === 'string' && raw['grad'].trim()) out.grad = raw['grad'];
  const degrees = strings(raw['degrees'], 5);
  if (degrees) out.degrees = degrees;
  const majors = strings(raw['majors'], 6);
  if (majors) out.majors = majors;
  if (typeof raw['auth'] === 'string' && AUTH_RULES.has(raw['auth'])) out.auth = raw['auth'] as AuthRule;
  if (typeof raw['cpt'] === 'boolean') out.cpt = raw['cpt'];
  if (typeof raw['opt'] === 'boolean') out.opt = raw['opt'];
  if (typeof raw['mode'] === 'string' && MODES.has(raw['mode'])) out.mode = raw['mode'] as WorkMode;
  const pay = raw['pay'] as Record<string, unknown> | undefined;
  if (pay && typeof pay === 'object' && typeof pay['min'] === 'number' && typeof pay['max'] === 'number'
    && typeof pay['unit'] === 'string' && UNITS.has(pay['unit']) && pay['min'] > 0 && pay['max'] >= pay['min']) {
    out.pay = { min: pay['min'], max: pay['max'], unit: pay['unit'] as PayUnit, ...(pay['estimated'] === true ? { estimated: true } : {}) };
  }
  return Object.keys(out).length ? out : null;
}

const SHORT_UNIT: Record<PayUnit, string> = { hour: 'hr', week: 'wk', month: 'mo', year: 'yr' };
const LONG_UNIT: Record<PayUnit, string> = { hour: 'an hour', week: 'a week', month: 'a month', year: 'a year' };

function amount(n: number, compact: boolean): string {
  if (compact && n >= 1000) return `${String(Math.round(n / 100) / 10).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
}

/** List tag: "$45–55/hr", "$95K–110K/yr". */
export function payTag(pay: HighlightPay | undefined): string | null {
  if (!pay) return null;
  const compact = pay.unit === 'year' || pay.unit === 'month';
  const values = pay.min === pay.max ? amount(pay.min, compact) : `${amount(pay.min, compact)}–${amount(pay.max, compact)}`;
  return `$${values}/${SHORT_UNIT[pay.unit]}`;
}

/** Sheet: "$45–55 an hour". */
export function payLine(pay: HighlightPay | undefined): string | null {
  if (!pay) return null;
  const values = pay.min === pay.max ? amount(pay.min, false) : `${amount(pay.min, false)}–${amount(pay.max, false)}`;
  return `$${values} ${LONG_UNIT[pay.unit]}`;
}

export const MODE_LABEL: Record<WorkMode, string> = { onsite: 'On-site', hybrid: 'Hybrid', remote: 'Remote' };

/** Who the posting limits itself to; null when it says nothing. `warn` marks the ones that can rule you out. */
export function authLabel(auth: AuthRule | undefined): { text: string; warn: boolean } | null {
  switch (auth) {
    case 'citizen': return { text: 'US citizens only', warn: true };
    case 'us_person': return { text: 'US citizens and green card holders only', warn: true };
    case 'no_sponsorship': return { text: 'No visa sponsorship', warn: true };
    case 'sponsorship': return { text: 'Visa sponsorship available', warn: false };
    default: return null;
  }
}

/** What the posting says about CPT and OPT, on its own terms: silence stays silence. */
export function studentLabel(h: Pick<Highlights, 'cpt' | 'opt'> | null | undefined): { text: string; warn: boolean } | null {
  const cpt = h?.cpt, opt = h?.opt;
  if (cpt === undefined && opt === undefined) return null;
  if (cpt === opt) return { text: `CPT and OPT ${cpt ? 'accepted' : 'not accepted'}`, warn: !cpt };
  if (cpt === undefined || opt === undefined) return { text: `${cpt === undefined ? 'OPT' : 'CPT'} ${(cpt ?? opt) ? 'accepted' : 'not accepted'}`, warn: !(cpt ?? opt) };
  return { text: cpt ? 'CPT accepted, OPT not accepted' : 'OPT accepted, CPT not accepted', warn: true };
}

/** Both rules on one line: "No visa sponsorship · CPT and OPT accepted". */
export function permissionNote(h: Highlights | null | undefined): { text: string; warn: boolean } | null {
  const rules = [authLabel(h?.auth), h?.auth === 'citizen' || h?.auth === 'us_person' ? null : studentLabel(h)].filter((r) => r !== null);
  return rules.length ? { text: rules.map((r) => r.text).join(' · '), warn: rules.some((r) => r.warn) } : null;
}

const SMALL_WORDS = /\b(And|Of|In|Or|The|For)\b/g;
const MAX_MAJORS = 3;

/** "BS/MS · Computer Science, Statistics +2 · Graduating Dec 2027 – Jun 2028", or null when the posting doesn't say. */
export function whoCanApply(h: Highlights | null | undefined): string | null {
  if (!h) return null;
  const majors = (h.majors ?? []).map(m => m.replace(/(^|[\s/-])([a-z])/g, (_m, gap: string, c: string) => gap + c.toUpperCase()).replace(SMALL_WORDS, w => w.toLowerCase()));
  const extra = majors.length - MAX_MAJORS;
  return [h.degrees?.join('/'), majors.slice(0, MAX_MAJORS).join(', ') + (extra > 0 ? ` +${String(extra)}` : ''), h.grad].filter(Boolean).join(' · ') || null;
}
