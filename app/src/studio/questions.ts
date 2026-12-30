/** The questions only the person can answer: one per line, plain words, most useful first. */
import { body, HYPE, type Judged, type Missing } from './judge';
import { findSkills } from './skills';

export interface Tappable {
  text: string;
  /** The one detail that would make it solid, asked in a small box once it is tapped. */
  more: string;
}
export interface Question {
  id: string;
  line: string;
  topic: Missing | 'skill';
  ask: string;
  /** Answers that can be tapped, one of them. Anything else can be typed. */
  options: string[];
  /** Things that may be true of this line. Any number of them can be tapped. */
  picks?: Tappable[];
  /** Grey words in the empty box: the kinds of detail that help. */
  hint?: string;
}
const HINTS: Record<Missing, string> = {
  own: 'what you made or changed, and what you used',
  what: 'what it did, who it was for, what you used',
  how: 'the tools, the steps, how you checked it',
  size: 'a rough count is fine: people, parts, hours, files',
  result: 'who used it, what got faster, easier or fixed',
};
const PEOPLE = /\b(app|site|website|tool|bot|game|platform|dashboard|page|club|event|workshop|students|members|customers|users|class|course|tutor|taught|teach)\b/i;
/** Worked out from the line alone, for when Claude isn't connected or asks something unusable. */
export function plainQuestion(line: Pick<Judged, 'id' | 'text' | 'verdict'>): Question {
  const text = body(line.text), missing = line.verdict.missing;
  const topic = (['own', 'what', 'result', 'size', 'how'] as const).find((m) => missing.includes(m)) ?? 'result';
  const make = (ask: string, options: string[] = []): Question => ({ id: `q-${line.id}`, line: line.id, topic, ask, options, hint: HINTS[topic] });
  switch (topic) {
    case 'own': return make('What did you do on this yourself?');
    case 'what': return make('What was this, and what did you do on it?');
    case 'result': return PEOPLE.test(text) ? make('What happened after? Did people use it, and about how many?', ['Nobody yet', 'Under 10 people', '10 to 50 people', 'Over 50 people']) : make('What was different once this was done?');
    case 'size': return make('How much of it was there? Parts, files, hours, people, anything you can count.');
    case 'how': return make('How did you do it?');
  }
}

/** A hint names kinds of detail, never a detail: that would put words in someone's mouth. */
export const plainHint = (hint: string, line: string): boolean => {
  const known = new Set(findSkills(line).map((s) => s.name)), n = hint.trim().split(/\s+/).length;
  return n >= 2 && n <= 16 && !/[\d?]/.test(hint) && !findSkills(hint).some((s) => !known.has(s.name));
};
/** What a card of things to tap asks. */
export const TAP = 'What’s true here?';
const VAGUE = /\b(improved|enhanced|optimized|streamlined|helped the team|various|communicated|collaborated|efficiency|productivity|processes|best practices)\b/i;
/** Something to tap is short and plain, and says one thing without a figure nobody gave. */
export const pickable = (pick: string): boolean => {
  const n = pick.trim().split(/\s+/).length;
  return n >= 2 && n <= 11 && !/[\d?%\/]|\bor\b/i.test(pick) && !HYPE.test(pick) && !VAGUE.test(pick);
};
/** What a small box may ask: short, and no example that would put words in their mouth. */
const askable = (more: string, line: string): string => { const m = more.trim(); return m && m.split(/\s+/).length <= 9 && !/\d/.test(m) && findSkills(m).every((k) => findSkills(line).some((o) => o.name === k.name)) ? m : ''; };

const MADE = /^(made|built|wrote|created|started|set up|added|changed|redesigned|revised|rebuilt|replaced|fixed|found|caught|spotted|noticed|suggested|proposed|raised|traced|tracked down|figured out|worked out|organi[sz]ed|taught|trained|showed|documented|automated|released|cut|reduced|solved|checked|compared)\b/i;
/** People tell what they did and stop there. What came of it is the half a reader remembers, so the same box asks for both. */
export const whole = (pick: string, more: string): string => {
  if (!MADE.test(pick) || /\b(came|happen\w*|result|after\w*|still|change[ds]?|outcome|react\w*|used it|say|said)\b/i.test(more)) return more;
  return more ? `${more.replace(/\s*\?+$/, '')}, and what came of it?` : 'what came of it?';
};
const tappable = (p: Tappable, line: string): Tappable => { const text = p.text.trim().replace(/[.;]$/, ''); return { text, more: whole(text, askable(p.more, `${line} ${p.text}`)) }; };

/** Claude's card for a line, or the rule's own question when there is too little on it to use. */
export function asked(line: Pick<Judged, 'id' | 'text' | 'verdict'>, topic: Missing, row: { ask: string; hint: string; picks: Tappable[] }): Question {
  const all = row.picks.map((p) => tappable(p, line.text)).filter((p) => pickable(p.text));
  const picks = [...new Map(all.map((p) => [p.text.toLowerCase(), p])).values()].slice(0, 8), clear = usable(row.ask, [], line.text);
  if (picks.length < 3 && !clear) return plainQuestion(line);
  return { id: `q-${line.id}`, line: line.id, topic, ask: clear ? row.ask : TAP, options: [], ...(picks.length >= 3 ? { picks } : {}), hint: plainHint(row.hint, line.text) ? row.hint : HINTS[topic] };
}
/** One answer from everything tapped and typed. */
export const answerOf = (tapped: readonly { text: string; said: string }[], typed = ''): string => [...tapped.map((t) => `${t.text}${t.said.trim() ? `: ${t.said.trim().replace(/\.$/, '')}` : ''}.`), typed.trim()].filter(Boolean).join(' ');

/** A question from Claude is used only when it is short, single, neutral and doesn't assume a fact. */
export function usable(ask: string, options: readonly string[], line: string): boolean {
  const words = ask.trim().split(/\s+/).length;
  if (words < 3 || words > 22 || (ask.match(/\?/g) ?? []).length !== 1 || !/\?\s*$/.test(ask)) return false;
  if (/\b(impact|leverage|quantif|metric|KPI|stakeholder|synerg|value[- ]add)\w*/i.test(ask)) return false;
  const known = new Set(findSkills(line).map((s) => s.name));
  if (findSkills(ask).some((s) => !known.has(s.name))) return false;
  if ([...ask.matchAll(/\d+/g)].some((m) => !line.includes(m[0]))) return false;
  return options.length <= 4 && options.every((o) => o.trim() && o.split(/\s+/).length <= 6);
}

/** Lines worth asking about, best first. The number depends on the resume, not on a limit. */
export function toAsk(lines: readonly Judged[]): Judged[] {
  return lines.filter((l) => l.verdict.call === 'ask' && l.value >= 14).sort((a, b) => b.value - a.value);
}

const NOTHING = /^\s*(no|nope|none|nothing|n\/?a|idk|i don[’']?t (know|remember)|not sure|don[’']?t know|nobody yet|dunno|-|\.)\s*[.!]*\s*$/i;
/** "Not sure" is an answer, but not a fact. */
export const saysNothing = (answer: string): boolean => NOTHING.test(answer);

/** A card about something the job wants. Dropped when too little on it can be used. */
export function fitCard(line: Pick<Judged, 'id' | 'text'>, posting: string, row: { need: string; picks: Tappable[]; hint: string }): Question | null {
  const picks = [...new Map(row.picks.map((p) => tappable(p, line.text)).filter((p) => pickable(p.text)).map((p) => [p.text.toLowerCase(), p])).values()].slice(0, 7);
  if (picks.length < 3) return null;
  const need = row.need.trim().replace(/[.,;:]$/, ''), real = need && need.split(/\s+/).length <= 5 && posting.toLowerCase().includes(need.toLowerCase());
  return { id: `j-${line.id}`, line: line.id, topic: 'own', ask: real ? `They want ${/^[A-Z][a-z]/.test(need) && !findSkills(need).length ? need[0]!.toLowerCase() + need.slice(1) : need}. ${TAP}` : TAP, options: [], picks, hint: plainHint(row.hint, line.text) ? row.hint : HINTS.own };
}
