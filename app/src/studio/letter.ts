/**
 * A cover letter: short, one true story, and the person's own reason for this company.
 * With no reason given, the letter has none. It is never made up.
 */
import type { Engine } from './engine';
import type { Judged } from './judge';
import type { Question } from './questions';
import { saysNothing } from './questions';
import { LETTER_CHECK_SCHEMA, LETTER_CHECK_SYSTEM, LETTER_SCHEMA, LETTER_SYSTEM, letterCheckInput, letterInput, type LetterCheck, type LetterReply } from './prompts';
import { check, tidyText, type Fact } from './verify';

export interface LetterJob { title: string; company: string; text: string }
export type Part = 'open' | 'story' | 'more' | 'why' | 'close';
export interface Letter { paragraphs: { part: Part; text: string }[]; /** Sentences taken out because nothing backs them. */ removed: string[] }

/** The line the story is about: the one this job cares about most, and among those the one that says the most. */
export function storyLine(lines: readonly Judged[], now: ReadonlyMap<string, string>, wanted: readonly { met: boolean; lines: readonly string[] }[]): Judged | undefined {
  const worth = (l: Judged): number => {
    const text = now.get(l.id) ?? l.text;
    return wanted.filter((a) => a.met && a.lines.includes(l.id)).length * 3 + (/\d/.test(text) ? 1.5 : 0) + Math.min(text.length, 160) / 160 + (l.current ? 0.3 : 0);
  };
  return lines.filter((l) => l.kind === 'bullet' && (l.section === 'experience' || l.section === 'projects')).reduce<Judged | undefined>((best, l) => (!best || worth(l) > worth(best) ? l : best), undefined);
}
/** What only this person knows. Each can be skipped, and the second is never asked twice about the same work. */
export const STORY_ASK = 'What was the hardest part of this?';
export const letterQuestions = (company: string, story: Judged | undefined): Question[] => [
  { id: 'letter-why', line: '', topic: 'what', ask: `Why ${company}?`, options: [], hint: 'something they make, someone you talked to, why this work matters to you' },
  ...(story ? [{ id: 'letter-story', line: story.id, topic: 'how' as const, ask: STORY_ASK, options: [], hint: 'what went wrong, what you tried, what worked in the end' }] : []),
];

/** Openings and endings that every hiring manager has read a thousand times. */
const WORN = /\b(I am writing to|I'm writing to|express my (strong |sincere )?interest|excited to apply|thrilled|passionate about|perfect (fit|candidate|match)|great fit|ideal candidate|strong candidate|unique (opportunity|blend|perspective)|dream (job|company)|align(s|ed)? (perfectly|well|closely)|resonat\w+|deeply (admire|inspired)|I believe (that )?my|make me (a|an) |hit the ground running|valuable (asset|addition)|look forward to (hearing|the opportunity)|thank you for (your time|considering)|proven track record|fast-paced|cutting-edge|innovative|leader in|at the forefront|honed my|skill ?set|esteemed|prestigious)\b/i;
const sentences = (text: string): string[] => text.replace(/([.!?]["”’)]?)\s+(?=["“‘(]?\p{Lu}|\d)/gu, '$1\u0000').split('\u0000').map((s) => s.trim()).filter(Boolean);
const count = (text: string): number => text.split(/\s+/).filter(Boolean).length;
export const MOST_WORDS = 240;

/** What the rules alone can see is wrong with one sentence. */
function wrong(sentence: string, known: string, job: LetterJob, hasReason: boolean, part: Part): string[] {
  const out = check(sentence, known, [], `${job.title} ${job.company} ${job.text}`).filter((i) => ['number', 'tool', 'name', 'lead', 'hype'].includes(i.kind))
    // A tool or a number from the posting can be named as theirs. Whether it is claimed as the person's own is for the second look.
    .filter((i) => !(i.kind === 'number' || i.kind === 'tool') || !job.text.toLowerCase().includes(i.what.toLowerCase())).map((i) => `"${i.what}" is not in the facts`);
  const worn = WORN.exec(sentence);
  if (worn) out.push(`"${worn[0]}" is worn out`);
  if (!hasReason && part === 'why') out.push('they gave no reason for this company, so there is nothing to say here');
  return out;
}

export async function writeLetter({ engine, signal }: { engine: Engine; signal?: AbortSignal | undefined }, resume: { name: string; lines: readonly Judged[] }, now: ReadonlyMap<string, string>, facts: readonly Fact[], job: LetterJob, reason: string, story: string): Promise<Letter> {
  const why = saysNothing(reason) || !reason.trim() ? '' : reason.trim(), more = saysNothing(story) || !story.trim() ? '' : story.trim();
  const lines = resume.lines.map((l) => ({ id: l.id, under: l.entry, text: now.get(l.id) ?? l.text }));
  const said = facts.filter((f) => f.source === 'answer').map((f) => ({ id: f.id, about: resume.lines.find((l) => l.id === f.line)?.text ?? '', asked: f.question ?? '', said: f.text }));
  const known = [resume.name, ...lines.map((l) => `${l.under} . ${l.text}`), ...said.map((s) => s.said), why, more].join(' . ');
  const input = { job, resume: lines, answers: said, reason: why, hardest_part: more };
  const read = (reply: LetterReply): { part: Part; text: string }[] => {
    const all = Array.isArray(reply.paragraphs) ? reply.paragraphs : [], out: { part: Part; text: string }[] = [];
    for (const part of ['open', 'story', 'more', 'why', 'close'] as const) {
      const text = all.filter((p) => p.part === part && typeof p.text === 'string').map((p) => tidyText(p.text)).join(' ').trim();
      if (text && (part !== 'why' || why)) out.push({ part, text });
    }
    return out;
  };
  const look = async (parts: { part: Part; text: string }[]): Promise<Map<string, string[]>> => {
    const rows = parts.flatMap((p) => sentences(p.text).map((s) => ({ part: p.part, text: s }))).map((r, i) => ({ ...r, id: `s${String(i)}` }));
    const reply = await engine.ask<LetterCheck>({ system: LETTER_CHECK_SYSTEM, schema: LETTER_CHECK_SCHEMA, input: letterCheckInput(input, rows.map(({ id, text }) => ({ id, text }))), effort: 'high', kind: 'letter', signal });
    const verdicts = new Map((Array.isArray(reply.items) ? reply.items : []).map((v) => [v.id, v])), bad = new Map<string, string[]>();
    for (const r of rows) {
      const v = verdicts.get(r.id), issues = wrong(r.text, known, job, Boolean(why), r.part);
      if (v?.ok !== true) issues.push(v?.claim ? `not supported: ${v.claim}` : 'nothing backs it');
      if (issues.length) bad.set(r.text, issues);
    }
    return bad;
  };
  const ask = async (fix?: { letter: { part: Part; text: string }[]; problems: { sentence: string; problem: string }[] }): Promise<{ part: Part; text: string }[]> =>
    read(await engine.ask<LetterReply>({ system: LETTER_SYSTEM, schema: LETTER_SCHEMA, input: letterInput(input, fix), effort: 'high', kind: 'letter', signal }));

  let parts = await ask(), bad = await look(parts);
  const long = count(parts.map((p) => p.text).join(' ')) - MOST_WORDS;
  if (bad.size || long > 0) {
    const problems = [...bad].map(([sentence, why2]) => ({ sentence, problem: why2.join('; ') }));
    if (long > 0) problems.push({ sentence: '', problem: `the letter is ${String(long)} words too long` });
    parts = await ask({ letter: parts, problems }); bad = await look(parts);
  }
  // Anything still unsupported is taken out rather than shown.
  const removed = [...bad.keys()], paragraphs = parts.map((p) => ({ part: p.part, text: sentences(p.text).filter((s) => !bad.has(s)).join(' ') })).filter((p) => p.text);
  // A few loose sentences are not a letter. Anything more is for the person to judge.
  if (count(paragraphs.map((p) => p.text).join(' ')) < 15) return { paragraphs: [], removed };
  return { paragraphs, removed };
}
