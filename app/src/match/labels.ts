/** Plain, short words for what a posting asks, and a fit in a sentence. */
import { findSkills, withMeant, covered } from '@/studio/skills';
import type { Ask } from './asks';
import type { AskFit, Evidence } from './fit-score';

const LEAD = /^(?:(?:a |an )?(?:strong|solid|good|basic|working|deep|excellent|proven|demonstrated|some|prior|previous|hands[- ]on|general|foundational|intermediate|advanced|fundamental|thorough|sound)\s+)*(?:(?:experience|knowledge|understanding|familiarity|proficiency|exposure|skills?|background|expertise|competence|fluency|comfort|coursework|ability)(?:\s+(?:with|in|of|using|to|around|across|on))?|(?:be |are |is )?(?:proficient|familiar|experienced|skilled|comfortable|fluent)(?:\s+(?:with|in|using))?|must (?:have|be)|have|has|you have)\s+/i;

/** "Python, SQL", or the ask's own words without "Experience with", cut at a natural place. */
export function askLabel(ask: Pick<Ask, 'text'>): string {
  // Named tools say it best ("Python, SQL"); plain topics read better in the ask's own words.
  const tools = findSkills(ask.text).map((s) => s.name);
  if (tools.length && tools.length <= 4 && tools.some((name) => /[A-Z]/.test(name))) return tools.join(', ');
  let t = ask.text.replace(LEAD, '').replace(/^(?:the |a |an )/i, '');
  t = t.split(/\s*(?:[;:(]|,? such as|,? including|,? e\.?g\b|,? for example| - | – )\s*/i)[0]!.trim();
  if (t.length > 52) { const cut = t.slice(0, 52); t = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 30)).replace(/[,\s]+(?:and|or|of|in|with|to|the|a)?$/i, '')}…`; }
  return t ? t[0]!.toUpperCase() + t.slice(1) : ask.text.slice(0, 52);
}

export type Band = 'strong' | 'good' | 'fair' | 'low';
export const band = (score: number): Band => (score >= 70 ? 'strong' : score >= 50 ? 'good' : score >= 30 ? 'fair' : 'low');
export const BAND_LABEL: Record<Band, string> = { strong: 'Strong match', good: 'Good match', fair: 'Some match', low: 'Weak match' };

/**
 * What the person has for one met ask, in their terms: of "C++, Java or Python", only the
 * ones on the line that proved it. Without the lines, or for an ask without tools, its label.
 */
export function haveLabel(fit: AskFit, lines?: readonly Evidence[]): string[] {
  const tools = findSkills(fit.ask.text).map((s) => s.name);
  const line = lines && fit.line >= 0 ? lines[fit.line] : undefined;
  if (!tools.length || !line) return [askLabel(fit.ask)];
  const own = [...withMeant(findSkills(line.text).map((s) => s.name))];
  const held = tools.filter((t) => own.includes(t) || covered(t, own));
  return held.length ? held : [askLabel(fit.ask)];
}

export interface FitSummary { shown: number; partly: number; total: number; have: string[]; missing: string[] }
/** How many asks the resume backs, and the main things it has and lacks, required ones first. */
export function summarize(asks: readonly AskFit[], lines?: readonly Evidence[]): FitSummary {
  const counted = asks.filter((a) => a.ask.kind === 'must' || a.ask.kind === 'nice');
  const order = [...counted].sort((a, b) => Number(b.ask.kind === 'must') - Number(a.ask.kind === 'must'));
  const uniq = (xs: string[]): string[] => [...new Set(xs)];
  return {
    shown: counted.filter((a) => a.level === 'shown' || a.level === 'listed').length,
    partly: counted.filter((a) => a.level === 'partly').length,
    total: counted.length,
    have: uniq(order.filter((a) => a.level === 'shown' || a.level === 'listed').flatMap((a) => haveLabel(a, lines))).slice(0, 5),
    missing: uniq(order.filter((a) => a.level === 'missing').map((a) => askLabel(a.ask))).slice(0, 3),
  };
}

/** "shows 3 of the 5 things it asks for", said naturally when it asks for only one. */
export function showsOf(shown: number, total: number): string {
  if (total === 1) return shown ? 'shows the one thing it asks for' : 'doesn’t show the one thing it asks for';
  return `shows ${String(shown)} of the ${String(total)} things it asks for`;
}
