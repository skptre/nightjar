/** One line that tells two things done reads better as two bullets. The words stay the same, so nothing has to be checked again. */
import { isDeed } from './judge';

/** Stands between two bullets that count as one line of the resume. */
export const BREAK = '\n';
/** What a line's words put on the page: its bullets, and the names of any projects that begin after the first of them ("UART driver:"). */
export function partsOf(text: string): { text: string; title: boolean }[] {
  return text.split(BREAK).map((p) => p.trim()).filter(Boolean).map((p, i) => (i && p.endsWith(':') ? { text: p.slice(0, -1), title: true } : { text: p, title: false }));
}
export const bulletsOf = (text: string): string[] => partsOf(text).filter((p) => !p.title).map((p) => p.text);
/** Without the projects added after it. */
export const beforeTitle = (text: string): string => { const parts = partsOf(text), at = parts.findIndex((p) => p.title); return at < 0 ? text : parts.slice(0, at).map((p) => p.text).join(BREAK); };
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const count = (s: string): number => s.trim().split(/\s+/).length;
/** "It" or "its" near the start would point at the bullet above. */
const pointsBack = (s: string): boolean => /\b(its|their|theirs|those|these|both|ones)\b/i.test(s) || /\b(it|them|they|this|that one|one|he|she|him|her)\b/i.test(s.split(/\s+/).slice(0, 5).join(' '));

/** "Did this, and did that" as two bullets, or null when it is one thing or the halves can't stand alone. */
export function splitDeeds(text: string): string | null {
  if (text.includes(BREAK) || text.length < 80) return null;
  const stop = text.endsWith('.') ? '.' : '', whole = stop ? text.slice(0, -1) : text;
  if (/[.;]\s/.test(whole)) return null;
  const deed = (s: string): boolean => !/^\p{L}+ing\b/u.test(s) && (isDeed(upper(s)) || /^(\p{Ll}+ed|caught|found|kept|made|put|sent|told|took|brought|gave|held|chose|showed|set up)\b/u.test(s));
  // "Used by strangers" and "published on GitHub" describe what came before.
  const about = (s: string): boolean => /^\S+ (by|on|in|at|for|with|as|from|to|under|during|across|through)\b/i.test(s);
  const cuts = [...whole.matchAll(/, (and )?(?=\p{Ll})/gu)].map((m) => ({ at: m.index, to: m.index + m[0].length, and: Boolean(m[1]) })).filter((c) => deed(whole.slice(c.to)) && (c.and || !about(whole.slice(c.to))));
  // "Did this, did that, and did more": the first stands alone, the rest stay together.
  const cut = cuts.some((c) => c.and) ? cuts[0] : undefined;
  if (!cut) return null;
  const a = whole.slice(0, cut.at), b = whole.slice(cut.to);
  if (count(a) < 5 || count(b) < 5 || pointsBack(b)) return null;
  return `${a}${stop}${BREAK}${upper(b)}${stop}`;
}

/** The same as one sentence again, for files and checks that know one line only. */
export function joinDeeds(text: string): string {
  const parts = bulletsOf(beforeTitle(text));
  return parts.map((p, i) => {
    const plain = i < parts.length - 1 ? p.replace(/\.$/, '') : p;
    return i && /^\p{Lu}\p{Ll}/u.test(plain) ? plain.charAt(0).toLowerCase() + plain.slice(1) : plain;
  }).join(', and ');
}
