/** The questions only the person can answer: one per line, plain words, most useful first. */
import { body, type Judged, type Missing } from './judge';
import { findSkills } from './skills';

export interface Question {
  id: string;
  line: string;
  topic: Missing | 'skill';
  ask: string;
  /** Answers that can be tapped. Anything else can be typed. */
  options: string[];
  /** The skill a job asked about. */
  skill?: string;
}

const PEOPLE = /\b(app|site|website|tool|bot|game|platform|dashboard|page|club|event|workshop|students|members|customers|users|class|course|tutor|taught|teach)\b/i;
/** Worked out from the line alone, for when Claude isn't connected or asks something unusable. */
export function plainQuestion(line: Pick<Judged, 'id' | 'text' | 'verdict'>): Question {
  const text = body(line.text), missing = line.verdict.missing;
  const topic = (['own', 'what', 'result', 'size', 'how'] as const).find((m) => missing.includes(m)) ?? 'result';
  const make = (ask: string, options: string[] = []): Question => ({ id: `q-${line.id}`, line: line.id, topic, ask, options });
  switch (topic) {
    case 'own': return make('Which part of this did you do yourself?', []);
    case 'what': return make('What was this, and who was it for?');
    case 'result': return PEOPLE.test(text) ? make('What happened after? Did people use it, and about how many?', ['Nobody yet', 'Under 10 people', '10 to 50 people', 'Over 50 people']) : make('What was different once this was done?', []);
    case 'size': return make('How much of it was there? Parts, files, hours, people, anything you can count.');
    case 'how': return make('What did you use to do it?');
  }
}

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
