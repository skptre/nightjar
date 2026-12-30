/**
 * What makes a resume line strong, as rules a program can check. Distilled from
 * career-office guides (Boston University, Yale, Carleton, Dartmouth, Auburn,
 * Northwestern) and from what recruiters and AI writing are known to get wrong.
 * It decides which lines are left alone, reworded, or asked about, and it has
 * the last word on whether new wording is actually better.
 */
import { findSkills } from './skills';
import type { ResumeLine } from './reader';

const set = (s: string): Set<string> => new Set(s.trim().split(/\s+/));
/** Verbs that say what someone made, found or changed. */
export const STRONG = set(`accelerated achieved adapted administered advised aligned analyzed animated applied arranged assembled assessed audited authored automated balanced benchmarked bred budgeted built calculated calibrated captured cataloged characterized charted classified cleaned closed coached coded collected compared compiled composed computed conducted configured constructed converted coordinated corrected created cultured cut debugged decreased defined delivered deployed derived designed detected determined developed devised diagnosed directed discovered documented doubled drafted drew drove edited eliminated engineered established estimated evaluated examined executed expanded extracted fabricated facilitated filed filmed fitted fixed forecast forecasted formulated founded generated graded grew guided hosted identified illustrated implemented improved increased indexed initiated inspected installed instructed instrumented integrated interviewed introduced invented investigated isolated launched led lowered machined maintained managed manufactured mapped marketed measured mentored merged migrated milled minimized modeled modelled moderated modified monitored negotiated operated optimized ordered organized overhauled parsed performed piloted placed planned ported predicted prepared presented printed prioritized processed produced profiled programmed proposed prototyped proved proved published purchased quantified raised ranked rebuilt reconciled recorded recovered recruited redesigned reduced refactored refined remodeled removed repaired replaced replicated reported researched resolved restored restructured reverse-engineered reviewed revised rewrote routed ran saved scaled scheduled scraped screened scripted secured selected served set shipped shortened simplified simulated sketched sold soldered solved sorted sourced sped spoke standardized started streamlined studied summarized supervised surveyed switched synthesized tailored taught tested tracked trained transcribed transformed translated triaged tripled troubleshot tuned tutored tweaked typed uncovered updated upgraded validated verified visited visualized volunteered welded wired won wrote co-authored co-founded co-led co-organized co-designed co-developed cofounded coauthored`);
const PRESENT = new Set([...STRONG].flatMap((v) => (v.endsWith('ied') ? [`${v.slice(0, -3)}y`] : v.endsWith('ed') ? [v.slice(0, -1), v.slice(0, -2), v.replace(/(.)\1ed$/, '$1')] : [])).concat([...set('build write lead run teach draw drive make sell speak win grow cut set rewrite rebuild find')]));
const PAST: Record<string, string> = { build: 'built', write: 'wrote', lead: 'led', run: 'ran', teach: 'taught', draw: 'drew', drive: 'drove', make: 'made', sell: 'sold', speak: 'spoke', win: 'won', grow: 'grew', rewrite: 'rewrote', rebuild: 'rebuilt', find: 'found' };
for (const v of STRONG) if (v.endsWith('ied')) PAST[`${v.slice(0, -3)}y`] ??= v; else if (v.endsWith('ed')) for (const p of [v.slice(0, -1), v.slice(0, -2), v.replace(/(.)\1ed$/, '$1')]) PAST[p] ??= v;
/** "Lead 5 members and designed …" on a job that ended: one verb slipped. Only when the rest is already in the past. */
export function fixTense(text: string, current: boolean): string | null {
  const first = opener(text), past = PAST[first];
  if (current || !past || STRONG.has(first)) return null;
  // "Prototype motor drive for an e-bike" names a thing. As a verb it would take "a", "the", a number or a plural.
  if (/^(prototype|design|test|research|project|report|model|study|review|plan|survey|program|record|process|control|display|sample|support|work|repair|audit|sketch|draft|launch)$/.test(first) && !/^\s+(an?|the|my|our|its|their|his|her|\d|two|three|four|five|six|all|each|every|new|\p{Ll}+s\b)/u.test(text.slice(text.toLowerCase().indexOf(first) + first.length))) return null;
  const at = text.toLowerCase().indexOf(first), rest = text.slice(at + first.length);
  // Another verb still in the present means the whole line needs a person's eye.
  if (!/^\s/.test(rest) || [...rest.matchAll(/\b(?:and|then|,)\s+(\p{Ll}+)/gu)].some((m) => PAST[m[1]!] && !STRONG.has(m[1]!))) return null;
  const word = text[at] === text[at]!.toUpperCase() ? past[0]!.toUpperCase() + past.slice(1) : past;
  return text.slice(0, at) + word + rest;
}
const PASTS = new Set(Object.values(PAST));
/** "Built" that came back as "Build" or "Builds" is put right. Nothing means it can't be done safely, so the old line should stay. */
export function keepPast(now: string, old: string): string | null {
  const first = opener(now), was = opener(old);
  // "Assisted" that came back as "Assist": the old word is put back, whatever the verb.
  if (/ed$/.test(was) && !PASTS.has(first) && !STRONG.has(first) && first.length > 2 && [`${first}ed`, `${first}d`, `${first.replace(/y$/, '')}ied`, `${first}${first.slice(-1)}ed`].includes(was)) {
    const at = now.toLowerCase().indexOf(first);
    return now.slice(0, at) + (now[at] === now[at]!.toUpperCase() ? was[0]!.toUpperCase() + was.slice(1) : was) + now.slice(at + first.length);
  }
  return keptPast(now, first, was);
}
function keptPast(now: string, first: string, was: string): string | null {
  const base = PAST[first] ? first : [first.replace(/s$/, ''), first.replace(/es$/, ''), first.replace(/ies$/, 'y')].find((v) => v !== first && (PAST[v] || STRONG.has(v)));
  if (!(STRONG.has(was) || PASTS.has(was)) || !base || STRONG.has(first) || PASTS.has(first)) return now;
  const at = now.toLowerCase().indexOf(first), plain = now.slice(0, at) + (now[at] === now[at]!.toUpperCase() ? base[0]!.toUpperCase() + base.slice(1) : base) + now.slice(at + first.length);
  // "Cuts" is "Cut" either way.
  return STRONG.has(base) || PASTS.has(base) ? plain : fixTense(plain, false);
}
/** Openers that hide what the person did. */
const WEAK_OPENER = /^(helped|help|assisted|assist|aided|supported|support|worked|work|participated|participate|involved|contributed|contribute|responsible|duties|tasked|in charge|handled|handle|did|made|used|utilized|got|gained|learned|learnt|explored|looked|was|were|been|being|had|took part|exposed|exposure|attended|shadowed|observed|collaborated|collaborate|partnered|cooperated|dealt|tried|selected for)\b/i;
const SUPPORTING = /^(helped|help|assisted|assist|aided|supported|support|contributed|contribute|participated|participate|collaborated|collaborate|involved|took part|worked (with|on|alongside)|work (with|on))\b/i;
const FILLER = /\b(various|several|numerous|multiple|many|different|a variety of|a number of|a lot of|lots of|stuff|things|etc\.?|and more|and so on|successfully|effectively|efficiently|actively|very|really|highly|day[- ]to[- ]day|on a daily basis|in order to|as needed|when (needed|requested|asked)|other duties|tasks|duties|responsibilities)\b/i;
export const HYPE = /\b(spearhead(ed|ing)?|leverag(e|ed|ing)|utiliz(e|ed|ing)|synerg\w*|robust|seamless(ly)?|cutting[- ]edge|state[- ]of[- ]the[- ]art|world[- ]class|best[- ]in[- ]class|innovative|innovated|dynamic|passionate|results[- ]driven|detail[- ]oriented|team player|self[- ]starter|go[- ]getter|hard[- ]?working|proven track record|comprehensive(ly)?|pivotal|crucial|vital|showcas(e|ed|ing)|delv(e|ed|ing)|tapestry|testament|meticulous(ly)?|intricate|foster(ed|ing)?|bolster(ed|ing)?|underscor(e|ed|ing)|empower(ed|ing)?|harness(ed|ing)?|elevat(e|ed|ing)|revolutioni[sz](e|ed|ing)|transformative|impactful|holistic(ally)?|orchestrat(e|ed|ing)|groundbreaking|unparalleled|invaluable|vibrant|garner(ed|ing)?|excel(led)? at|ensuring|highlighting|demonstrating|fostering|encompassing|reflecting|resulting in enhanced|significantly|substantially|dramatically|greatly)\b/i;
const PASSIVE = /\b(was|were|been|being|is|are) (\w+ly )?(\w+ed|built|made|done|given|shown|taught|chosen|written|run|led)\b/i;
const FIRST_PERSON = /\b(I|I’m|I'm|my|me|we|our|us)\b/;
const RESULT = /\b(so (that )?|which (let|cut|saved|made|helped|reduced|allowed)|letting|allowing|enabling|reduc(ed|ing)|increas(ed|ing)|improv(ed|ing)|sav(ed|ing)|cut(ting)?|lower(ed|ing)|rais(ed|ing)|doubl(ed|ing)|speed(ing)? up|sped up|down to|up from|from [\d$.,%]+\w* to|by \d|won|placed|selected|accepted|adopted|now used|still used|used by|published|patent|award|first place|finalist|shipped|released|passed|met (the|all|every)|under budget|on time|catching|caught|removing|eliminat(ed|ing)|prevent(ed|ing)|replac(ed|ing))\b/i;
const HOW = /\b(using|with (a |an )?[A-Z\d]|in (C|R|Go|Python|Java|MATLAB|Excel)\b|by \w+ing|through|via|from scratch|based on)\b/;
const NUMBER = /(?<![\p{L}])[$€£]?\d[\d,.]*\s?(%|\+|x\b|k\b|m\b)?|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|dozens|hundred|hundreds|thousand|thousands|half|twice|weekly|daily|monthly)\b/iu;

export type Flaw = 'opener' | 'support' | 'noun' | 'filler' | 'hype' | 'passive' | 'person' | 'long' | 'thin' | 'repeat' | 'tense';
export type Missing = 'own' | 'size' | 'result' | 'how' | 'what';
export interface Verdict {
  /** good: leave alone. reword: fix the wording. ask: only the person knows what is missing. */
  call: 'good' | 'reword' | 'ask';
  score: number;
  flaws: Flaw[];
  missing: Missing[];
}

/** "Payments API: Built a …" is judged from after the label. */
export function body(text: string): string {
  return text.replace(/^[^:.]{2,48}:\s+(?=\S)/, '');
}

export function opener(text: string): string { return (/^[\p{L}-]+/u.exec(body(text).trim())?.[0] ?? '').toLowerCase(); }

/** What a text shows besides the task: what came of it, how much, and how. */
export function shows(text: string): { result: boolean; size: boolean; how: boolean } {
  return { result: RESULT.test(text), size: NUMBER.test(text), how: findSkills(text).length > 0 || HOW.test(text) };
}

/** "Worked on SAP" is something done. "Automated Greenhouse" is the name of a project. */
export function isDeed(text: string): boolean {
  const words = body(text).trim().split(/\s+/);
  return words.length > 1 && (WEAK_OPENER.test(text) || (STRONG.has(opener(text)) && words.slice(1).some((w) => /^\p{Ll}{2,}/u.test(w) && !/^(of|and|the|for|in)$/.test(w))));
}

/** Scores one line from 0 to 100 and says what holds it back. */
export function judge(text: string, others: readonly string[] = [], current = false): Verdict {
  const line = body(text).trim(), words = line.split(/\s+/).filter(Boolean), first = opener(text);
  const flaws: Flaw[] = [], missing: Missing[] = [];
  if (SUPPORTING.test(line)) flaws.push('support');
  else if (WEAK_OPENER.test(line)) flaws.push('opener');
  else if (!STRONG.has(first) && !PRESENT.has(first) && !/^(re)?\w{3,}ed$/.test(first)) flaws.push('noun');
  if (FILLER.test(line)) flaws.push('filler');
  if (HYPE.test(line)) flaws.push('hype');
  if (PASSIVE.test(line)) flaws.push('passive');
  if (FIRST_PERSON.test(line)) flaws.push('person');
  if (words.length > 38) flaws.push('long');
  if (words.length < 7) flaws.push('thin');
  if (!current && PRESENT.has(first) && !STRONG.has(first)) flaws.push('tense');
  if (others.filter((o) => o !== text && opener(o) === first).length > 1) flaws.push('repeat');

  const tools = findSkills(line).length;
  const { size, result, how } = shows(line);
  // Names of things count as being specific too: "for the FSAE brake pedal box".
  const named = words.slice(1).filter((w) => /^\p{Lu}|\d/u.test(w)).length;
  const specific = words.filter((w) => w.length > 3 && !FILLER.test(w)).length;
  if (flaws.includes('support')) missing.push('own');
  if (specific < 3) missing.push('what');
  if (!result) missing.push('result');
  if (!size) missing.push('size');
  if (!how) missing.push('how');

  const cost: Record<Flaw, number> = { opener: 14, support: 18, noun: 8, filler: 7, hype: 7, passive: 8, person: 8, long: 6, thin: 12, repeat: 2, tense: 5 };
  const raw = 34 + (result ? 22 : 0) + (size ? 16 : 0) + (how ? 16 : 0) + Math.min(12, named * 3 + tools * 2) + Math.min(10, specific)
    - flaws.reduce((n, f) => n + cost[f], 0);
  const score = Math.max(0, Math.min(100, raw));
  const wording = flaws.some((f) => f !== 'repeat' && f !== 'noun' && f !== 'tense');
  const present = [result, size, how].filter(Boolean).length;
  let call: Verdict['call'] = 'good';
  if (missing.includes('own') || missing.includes('what') || present === 0 || (present === 1 && score < 58)) call = 'ask';
  else if (wording || score < 58) call = 'reword';
  return { call, score, flaws, missing };
}

export interface Judged extends ResumeLine { verdict: Verdict; /** How much fixing this line is worth, for ordering. */ value: number }

/** Judges every line. Earlier and current work matters more, and weaker lines gain more. */
export function judgeResume(lines: readonly ResumeLine[]): Judged[] {
  const bullets = lines.filter((l) => l.kind === 'bullet'), all = bullets.map((l) => l.text);
  const entries = [...new Set(bullets.map((l) => l.entryIndex))];
  return lines.map((l) => {
    if (l.kind === 'list') return { ...l, verdict: { call: 'good', score: 100, flaws: [], missing: [] }, value: 0 };
    const verdict = judge(l.text, all, l.current);
    const place = entries.indexOf(l.entryIndex), inEntry = bullets.filter((b) => b.entryIndex === l.entryIndex).findIndex((b) => b.id === l.id);
    const weight = (l.section === 'experience' ? 1 : l.section === 'projects' ? 0.85 : 0.5) * Math.max(0.45, 1 - place * 0.12) * Math.max(0.6, 1 - inEntry * 0.1);
    return { ...l, verdict, value: Math.round((100 - verdict.score) * weight) };
  });
}

/** Whether new wording is a real step up. Small shuffles aren't worth changing someone's words for. */
export function isBetter(before: string, after: string, others: readonly string[] = [], current = false): boolean {
  const a = judge(before, others, current), b = judge(after, others, current);
  return b.score >= a.score + 6 || (b.flaws.length < a.flaws.length && b.score >= a.score);
}
