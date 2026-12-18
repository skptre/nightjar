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

/** A warning when the posting limits who can apply; null when it says nothing. */
export function authLabel(auth: AuthRule | undefined): { text: string; warn: boolean } | null {
  switch (auth) {
    case 'citizen': return { text: 'US citizens only (may need a security clearance)', warn: true };
    case 'us_person': return { text: 'Export control: US citizens, green card holders, refugees or asylees', warn: true };
    case 'no_sponsorship': return { text: 'No visa sponsorship', warn: true };
    case 'sponsorship': return { text: 'Visa sponsorship available', warn: false };
    default: return null;
  }
}

const MAJOR_SHORT: Record<string, string> = {
  'computer science': 'Computer Science', 'computer engineering': 'Computer Engineering',
  'electrical engineering': 'Electrical Engineering', 'mechanical engineering': 'Mechanical Engineering',
};

function titleCase(s: string): string {
  return MAJOR_SHORT[s] ?? s.replace(/\b[a-z]/g, c => c.toUpperCase());
}

/** "Graduating Dec 2027 – Jun 2028 · BS/MS · Computer Science, Electrical Engineering". */
export function whoParts(h: Highlights | null): string[] {
  if (!h) return [];
  const parts: string[] = [];
  if (h.grad) parts.push(h.grad);
  if (h.degrees?.length) parts.push(h.degrees.join('/'));
  if (h.majors?.length) parts.push(h.majors.map(titleCase).join(', '));
  return parts;
}
