/**
 * One screen: tap what you've done, then where. Reading one line covers every job at once, so twelve of these find
 * more than twelve written for one person, and nobody waits for Claude to see them. A strong resume gets a shorter list.
 * The twelve were picked from 24 by how many forgotten things each brought back (scripts/studio-wide.ts), and stand in
 * the order that finds the most soonest: over 32 invented students the first 6 found 76% of what all 12 did, 8 found 87%.
 */
import { ELSE } from './job';
import type { Judged } from './judge';
import type { ResumeLine } from './reader';
import type { Answer } from './store';
import type { Fact } from './verify';

export const THINGS: readonly { id: string; text: string }[] = [
  { id: 'redone', text: 'Had something fail, then fixed or redid it' },
  { id: 'made', text: 'Made something other people used' },
  { id: 'taught', text: 'Taught or trained someone' },
  { id: 'tested', text: 'Tested or measured to find what works' },
  { id: 'fixed', text: 'Figured out why something kept going wrong' },
  { id: 'part', text: 'Built a hard part by myself' },
  { id: 'changed', text: 'Got a way of doing things changed' },
  { id: 'caught', text: 'Spotted a mistake others had missed' },
  { id: 'extra', text: 'Added something nobody asked for' },
  { id: 'numbers', text: 'Did calculations someone relied on' },
  { id: 'better', text: 'Made something faster, cheaper or lighter' },
  { id: 'exam', text: 'Passed an exam or got certified' },
];
/** How much there is to ask: the more lines that say too little, the longer the list. */
export function thingsFor(lines: readonly Judged[]): typeof THINGS {
  const bullets = lines.filter((l) => l.kind === 'bullet'), weak = bullets.filter((l) => l.verdict.call !== 'good').length / Math.max(1, bullets.length);
  return THINGS.slice(0, weak >= 0.5 ? 12 : weak >= 0.25 ? 8 : 6);
}
/** What the small box asks. The words on the button are ours, so they are never passed on as something the person said. */
export const BOX = 'What was it, and what came of it?';
/** What the box under a line of theirs asks. */
export const MORE = 'What came of it? How many, how much, how long?';
export const SOMEWHERE = 'Somewhere else';
export const placeName = (entry: string): string => entry.split(/ · |\s+\|\s+/)[0]!.trim();
type Line = Pick<ResumeLine, 'id' | 'kind' | 'entry'>;
/** Where it can have happened: every job and project on the resume, and anywhere else. */
export const places = (lines: readonly Line[]): string[] => [...new Set(lines.filter((l) => l.kind === 'bullet' && l.entry).map((l) => placeName(l.entry))), SOMEWHERE];

/** "Barista, Copper Finch Coffee" is "Barista" on a small button, unless two would read the same. */
export const shortPlace = (place: string, all: readonly string[]): string => { const first = place.split(/,| [–|-] /)[0]!.trim(); return first.length > 2 && all.filter((p) => p.split(/,| [–|-] /)[0]!.trim() === first).length === 1 ? first : place; };

export interface Memory { thing: string; place: string; said: string; /** The line it is about, when they tapped one of their own. */ line?: string }
/** What they told, ready to keep: about the job it happened in, or as a story of its own. A tap without words says too little to use. */
export function memoryAnswers(told: readonly Memory[], lines: readonly (Line & Pick<ResumeLine, 'text'>)[]): Omit<Answer, 'id'>[] {
  return told.flatMap((m): Omit<Answer, 'id'>[] => {
    const own = m.line ? lines.find((l) => l.id === m.line) : undefined;
    if (own) return m.said.trim() ? [{ about: own.text, topic: 'result', question: MORE, answer: m.said.trim().replace(/\.$/, ''), stance: 'have' }] : [];
    const answer = m.said.trim().replace(/\.$/, ''), thing = THINGS.find((t) => t.id === m.thing);
    if (!thing || answer.split(/\s+/).length < 2) return [];
    const home = lines.find((l) => l.kind === 'bullet' && placeName(l.entry) === m.place);
    if (home && m.thing !== 'exam') return [{ about: home.text, topic: 'own', question: BOX, answer, stance: 'have' }];
    return [{ about: m.thing === 'exam' ? 'Passed an exam' : 'On my own', topic: 'skill', question: ELSE, answer, stance: 'have' }];
  });
}
/** The screen comes once. What was told carries over to a newer resume. */
export const remembered = (answers: readonly Answer[]): boolean => answers.some((a) => a.question === BOX || a.question === ELSE || a.question === MORE);
/** Every line that may change: weak ones, and all of a job there is something new to say about. */
export function linesToWork(lines: readonly Judged[], calls: Readonly<Record<string, string>>, facts: readonly Fact[]): Set<string> {
  const said = new Set(facts.map((f) => f.line)), rich = new Set(lines.filter((l) => said.has(l.id)).map((l) => l.entry));
  return new Set(lines.filter((l) => l.kind === 'bullet' && (rich.has(l.entry) || calls[l.id] === 'reword' || (calls[l.id] === 'ask' && l.verdict.flaws.length > 0))).map((l) => l.id));
}

/**
 * Their own lines that say what was done and not what came of it, or how much. All of them at once: picking a few to ask
 * about found no more than chance (10 of 19 on real resumes), and the person knows at a glance which had a result.
 */
export const linesToAsk = <T extends Pick<Judged, 'id' | 'text' | 'verdict'>>(lines: readonly T[]): T[] => lines.filter((l) => l.verdict.missing.includes('result') || l.verdict.missing.includes('size'));

/**
 * Asked after the rewrite, so the questions are few and worth it: a strong resume gets two
 * lines to add to, a middling one three, a weak one five. Best first: lines from recent and
 * current work, and weaker lines, gain most (`value`). Lines already answered are not asked again.
 */
export function askCount(lines: readonly Pick<Judged, 'kind' | 'verdict'>[]): number {
  const bullets = lines.filter((l) => l.kind === 'bullet'), weak = bullets.filter((l) => l.verdict.call !== 'good').length / Math.max(1, bullets.length);
  return weak >= 0.5 ? 5 : weak >= 0.25 ? 3 : 2;
}
export function bestToAsk<T extends Pick<Judged, 'id' | 'text' | 'verdict' | 'value' | 'kind'>>(lines: readonly T[], answered: ReadonlySet<string>): T[] {
  return linesToAsk(lines.filter((l) => l.kind === 'bullet' && !answered.has(l.id))).sort((a, b) => b.value - a.value);
}
