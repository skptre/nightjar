/** What a resume says that the profile asks for, so setting it up takes taps, not typing. Only what is plainly written. */
import type { CategoryValue } from '@/classify/types';
import type { DegreeType } from '@/profile/types';
import type { JobFit } from './engine';
import type { Evidence } from './fit-score';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WHEN = /\b(?:(?:expected|anticipated|graduat\w*|class of)[:\s,]*)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+(20\d\d)\b|\b(?:expected|anticipated|class of|graduat\w*)[:\s,]*(20\d\d)\b/gi;

export interface FromResume { degree?: DegreeType; graduation?: string; roles?: CategoryValue[] }

/** A major says what someone is studying to do; it leads, and the jobs the resume fits best follow. */
const MAJORS: [RegExp, CategoryValue[]][] = [
  [/computer science|software engineering|computer engineering/i, ['swe', 'data-ml']],
  [/data science|statistics|applied math/i, ['data-ml']],
  [/electrical|electronics/i, ['ECE', 'hardware']],
  [/mechanical/i, ['mechE']],
  [/aerospace|aeronautic|astronautic/i, ['aero', 'mechE']],
  [/civil|environmental engineering|construction/i, ['civil']],
  [/chemical engineering|biomolecular/i, ['chemE']],
  [/biomedical|bioengineering/i, ['bioE']],
  [/information systems|information technology|cybersecurity/i, ['it']],
  [/finance|economics/i, ['finance']],
  [/accounting/i, ['accounting']],
  [/marketing|communications|advertising/i, ['marketing']],
  [/business|management/i, ['consulting', 'operations']],
  [/design|human.computer interaction|\bhci\b|user experience/i, ['design']],
  [/physics|chemistry|biology|neuroscience|psychology/i, ['research']],
];

/**
 * The degree and graduation month from the education part of the page, and the kinds of
 * role whose postings this resume fits best (when the match has run). Nothing is guessed:
 * a date that isn't clearly the end of a degree is left for the person.
 */
export function fromResume(lines: readonly Evidence[], text: string, now: Date, fits?: ReadonlyMap<string, JobFit>, categoryOf?: (id: string) => CategoryValue | null): FromResume {
  const out: FromResume = {};
  const edu = text.split('\n').filter((l) => /\b(university|college|institute|school|bachelor|master|b\.?s\.?|b\.?a\.?|m\.?s\.?|ph\.?d|degree|expected|gpa|major)\b/i.test(l)).join('\n');
  if (/\bph\.?\s?d\b|\bdoctor(?:ate|al)\b/i.test(edu)) out.degree = 'phd';
  else if (/\bmaster|\bm\.?\s?s\.?\b(?!\s*(?:excel|office|word))|\bm\.?\s?eng\b|\bmba\b/i.test(edu)) out.degree = 'masters';
  else if (/\bbachelor|\bb\.?\s?s\.?\b|\bb\.?\s?a\.?\b|\bb\.?\s?eng\b|\bbba\b|\bb\.?\s?sc\b/i.test(edu)) out.degree = 'bachelors';
  // The latest month and year in the education part that hasn't passed long ago.
  const dates = [...edu.matchAll(WHEN)].map((m) => {
    const year = Number(m[2] ?? m[3]), month = m[1] ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1 : 5;
    return { year, month };
  }).filter((d) => d.year * 12 + d.month >= now.getFullYear() * 12 + now.getMonth() - 1 && d.year <= now.getFullYear() + 6);
  const last = dates.sort((a, b) => b.year * 12 + b.month - (a.year * 12 + a.month))[0];
  if (last) out.graduation = `${String(last.year)}-${String(last.month).padStart(2, '0')}`;
  // The kinds of role among the jobs it fits best.
  if (fits && categoryOf && fits.size >= 50) {
    const best = [...fits].filter(([, f]) => (f.score ?? 0) >= 60 && f.counted >= 3).sort((a, b) => b[1].score! - a[1].score!).slice(0, 60);
    const counts = new Map<CategoryValue, number>();
    for (const [id] of best) { const c = categoryOf(id); if (c && c !== 'other') counts.set(c, (counts.get(c) ?? 0) + 1); }
    const top = [...counts].sort((a, b) => b[1] - a[1]);
    const fit = top.filter(([, n], i) => i === 0 || n >= Math.max(5, top[0]![1] * 0.35)).map(([c]) => c);
    if (fit.length) out.roles = fit.slice(0, 3);
  }
  // The major first: "Computer Science" means software roles, whatever jobs paid the bills.
  const major = MAJORS.find(([re]) => re.test(edu))?.[1] ?? [];
  if (major.length) out.roles = [...new Set([...major, ...(out.roles ?? [])])].slice(0, 3);
  void lines;
  return out;
}
