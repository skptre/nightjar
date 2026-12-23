/*
 * Reads who a posting is open to ("Graduating December 2027 – Spring 2028", "Rising
 * senior", "Sophomore or above") and says whether a graduation date fits. Anything it
 * can't read counts as unknown, never as a no.
 */

export type GradFit = 'yes' | 'close' | 'no' | 'unknown';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** First and last month a season can mean. Seasons are loose, so these are generous. */
const SEASONS: Record<string, [number, number]> = { spring: [1, 6], summer: [5, 9], fall: [8, 12], autumn: [8, 12], winter: [1, 12] };
const DATE = /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+|(spring|summer|fall|autumn|winter)\s+(?:of\s+)?)?(20\d\d)\b/gi;
/** A graduation a month either side of a stated date still counts. */
const SLACK = 1;

interface Span { from: number; to: number }
const at = (year: number, month: number): number => year * 12 + month - 1;

function spans(text: string): Span[] {
  return [...text.matchAll(DATE)].map((m) => {
    const year = Number(m[3]);
    if (m[1]) { const month = MONTHS.indexOf(m[1].toLowerCase()) + 1; return { from: at(year, month), to: at(year, month) }; }
    const [from, to] = m[2] ? SEASONS[m[2].toLowerCase()]! : [1, 12];
    return { from: at(year, from), to: at(year, to) };
  });
}

/** "2028-05" as a month count, or null when the date isn't known. */
export function gradMonth(graduation: string | undefined): number | null {
  const match = /^(\d{4})-(\d\d)/.exec(graduation ?? '');
  return match ? at(Number(match[1]), Number(match[2])) : null;
}

/** School years left after the current one: 0 for a senior, 1 for a junior; negative once graduated. */
export function yearsLeft(graduation: number, now: Date): number {
  const schoolYear = (month: number): number => Math.floor((month + 5) / 12); // turns over in August
  return schoolYear(graduation) - schoolYear(at(now.getFullYear(), now.getMonth() + 1));
}

const STANDING: [RegExp, number][] = [[/\bfreshm[ae]n|\bfirst[- ]year/i, 3], [/\bsophomores?\b|\bsecond[- ]year/i, 2],
  [/\bjuniors?\b|\bthird[- ]year|\bpenultimate/i, 1], [/\bseniors?\b|\bfinal[- ]year|\bfourth[- ]year/i, 0]];

export function gradFit(rule: string | undefined, graduation: string | undefined, now = new Date()): GradFit {
  const grad = gradMonth(graduation);
  if (!rule || grad === null) return 'unknown';
  const dates = spans(rule);
  if (dates.length) {
    let from = Math.min(...dates.map((d) => d.from));
    let to = Math.max(...dates.map((d) => d.to));
    // "Spring 2027 – Fall 2026" was read wrong somewhere, so it says nothing.
    if (dates.length > 1 && dates[0]!.from > dates.at(-1)!.to) return 'unknown';
    if (/\b(?:or (?:later|after|beyond)|after|onwards?)\b/i.test(rule)) to = Infinity;
    if (/\b(?:before|by|or (?:earlier|before|sooner)|prior to|no later than)\b/i.test(rule)) from = -Infinity;
    return grad >= from - SLACK && grad <= to + SLACK ? 'yes' : 'no';
  }
  const left = yearsLeft(grad, now);
  const rising = /\brising\b/i.test(rule) ? 1 : 0;
  const allowed = STANDING.filter(([re]) => re.test(rule)).map(([, years]) => years + rising);
  if (!allowed.length) return 'unknown'; // "At least one semester remaining" is handled with the term
  if (left < 0) return 'no';
  const most = Math.max(...allowed), least = /\b(?:or|and) (?:above|higher|later|beyond)\b/i.test(rule) ? 0 : Math.min(...allowed);
  if (left >= least && left <= most) return 'yes';
  // Postings say "junior" for this year or for next summer, so one year off is not a no.
  return Math.min(Math.abs(left - least), Math.abs(left - most)) === 1 ? 'close' : 'no';
}

export function needsSchoolAfter(rule: string | undefined): boolean {
  return /\b(?:one|1)\b.*\b(?:semester|quarter|term)\b.*\bremaining\b/i.test(rule ?? '');
}
