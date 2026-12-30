/**
 * Nightjar against published before-and-after resume lines, judged blind.
 *
 *   npm run studio:bench              the lines used while tuning
 *   SET=final npm run studio:bench    the lines kept back for the final word
 *   JUDGE=opus, MODEL=…, NAME=…       another judge, another writer, a name for the report
 *
 * The expert's line holds every fact. Nightjar sees only the weak line, asks its
 * questions, and a pretend student answers from memory. The pairs are other
 * people's words, so they live outside the repo.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { MODEL } from '@/studio/engine';
import { fieldOf, sortLines, writeMain, type Fits } from '@/studio/flow';
import { judgeResume, type Missing } from '@/studio/judge';
import { fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { followUp, saysNothing, type Question } from '@/studio/questions';
import { makePdf } from '@/studio/testing/make-pdf';
import type { Fact } from '@/studio/verify';
import { RESEARCH, claudeFor, used } from './studio-claude';

interface Pair { id: string; set: string; src: string; before: string; after: string }
interface Note { id: string; title: string; notes: string }
interface Row extends Pair, Omit<Note, 'id'> { ours: string; asked: { q: string; a: string }[]; why?: string }
const obj = (properties: Record<string, unknown>): object => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: 'string' }, list = (items: unknown): object => ({ type: 'array', items });
const set = process.env.SET ?? 'tune', judge = process.env.JUDGE ?? 'sonnet', rival = process.env.RIVAL === 'plain';
const claude = claudeFor(process.env.MODEL ?? MODEL), side = claudeFor('sonnet');
const batches = <T>(all: T[], n: number): T[][] => Array.from({ length: Math.ceil(all.length / n) }, (_, i) => all.slice(i * n, i * n + n));

async function notesFor(pairs: Pair[]): Promise<Map<string, Note>> {
  const found = await Promise.all(batches(pairs, 11).map((b) => side.ask<{ people: Note[] }>({
    system: 'You prepare a role play. For each item, "after" is a finished resume line. Write "notes": what that person privately remembers, in their own casual first-person words, holding every fact and number in "after" and no others, in a jumbled order, never using its polished phrases. Write "title": a plain role and place for the entry (such as "Front Desk, Medical Clinic") that gives away no number, tool or result. Reply only in the required shape.',
    schema: obj({ people: list(obj({ id: str, title: str, notes: str })) }), input: JSON.stringify(b.map(({ id, before, after }) => ({ id, before, after }))), effort: 'low',
  })));
  return new Map(found.flatMap((f) => f.people).map((n) => [n.id, n]));
}

async function answers(asked: { id: string; notes: string; line: string; question: string; hint?: string | undefined; options: string[] }[]): Promise<Map<string, string>> {
  if (!asked.length) return new Map();
  const got = await Promise.all(batches(asked, 9).map((b) => side.ask<{ answers: { id: string; answer: string }[] }>({
    system: 'You play students filling in a form about their own past work. Each has only their "notes" to remember from. Answer what the question asks, typed fast and casually, at most 30 words, the way a busy person would. Do not volunteer things it did not ask about; "hint" is grey text shown in the box and counts as part of the question. If "options" has a true answer you may give just that. If the notes do not say, answer "not sure". Reply only in the required shape.',
    schema: obj({ answers: list(obj({ id: str, answer: str })) }), input: JSON.stringify(b), effort: 'low',
  })));
  return new Map(got.flatMap((g) => g.answers).map((a) => [a.id, a.answer]));
}

/** A group of lines as one made-up resume, taken through the real steps. */
async function run(group: (Pair & Note)[]): Promise<Row[]> {
  const bytes = await makePdf({ name: 'Alex Rowe', school: 'Lakeview State University', sections: [{ heading: 'Experience', entries: group.map((g) => ({ title: g.title, dates: 'Jan 2026 – Aug 2026', bullets: [g.before] })) }] });
  const resume = await openResume(bytes), lines = judgeResume(resume.lines).filter((l) => l.kind === 'bullet');
  const flat = (s: string): string => s.replace(/[^\p{L}\d]/gu, '').toLowerCase();
  const of = (id: string): (typeof group)[number] | undefined => { const l = lines.find((x) => x.id === id); return l && group.find((g) => flat(g.before) === flat(l.text)); };
  const common = { engine: claude }, fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others);
  const sorted = await sortLines(common, lines, []);
  const reply = async (qs: Question[]): Promise<Map<string, string>> => answers(qs.map((q) => ({ id: q.id, notes: of(q.line)?.notes ?? '', line: of(q.line)?.before ?? '', question: q.ask, hint: q.hint, options: q.options })));
  const first = await reply(sorted.questions), more = sorted.questions.flatMap((q) => followUp(q, first.get(q.id) ?? '') ?? []), second = await reply(more);
  const talk = [...sorted.questions, ...more].map((q) => ({ q, a: first.get(q.id) ?? second.get(q.id) ?? '' }));
  const facts: Fact[] = talk.filter((t) => t.a && !saysNothing(t.a)).map(({ q, a }) => ({ id: `a-${q.id}`, text: a, source: 'answer', line: q.line, question: q.ask, topic: q.topic as Missing }));
  const work = new Set(Object.entries(sorted.calls).filter(([id, c]) => c !== 'good' && (c !== 'ask' || facts.some((f) => f.line === id))).map(([id]) => id));
  const field = fieldOf(resume.text), out = await writeMain(common, lines, facts, work, fits, field);
  // The optional question on the card, answered once.
  const gaps: Question[] = out.suggestions.flatMap((s) => (s.gap ? [{ id: `g-${s.line}`, line: s.line, topic: 'size' as const, ask: `Your line now reads: "${s.after}" Is there a detail you would add?`, hint: s.gap, options: [] }] : []));
  const late = await reply(gaps), extra: Fact[] = gaps.filter((q) => !saysNothing(late.get(q.id) ?? '')).map((q) => ({ id: `a-${q.id}`, text: late.get(q.id)!, source: 'answer', line: q.line, question: q.ask, topic: 'size' }));
  talk.push(...gaps.map((q) => ({ q, a: late.get(q.id) ?? '' })));
  if (extra.length) {
    const now = new Map(out.suggestions.map((s) => [s.line, s.after])), again = await writeMain(common, lines, [...facts, ...extra], new Set(extra.map((f) => f.line!)), fits, field, now);
    out.suggestions = out.suggestions.map((s) => again.suggestions.find((x) => x.line === s.line) ?? s); out.refused.push(...again.refused);
  }
  return group.map((g) => {
    const id = lines.find((l) => of(l.id)?.id === g.id)?.id ?? '';
    const refused = out.refused.filter((r) => r.line === id).map((r) => `${r.words} [${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? `: ${r.claim}` : ''}]`).join(' | ');
    return { ...g, ours: out.suggestions.find((s) => s.line === id)?.after ?? g.before, asked: talk.filter((t) => t.q.line === id).map((t) => ({ q: `${t.q.ask} (${t.q.hint ?? ''})`, a: t.a })), ...(refused ? { why: refused } : id ? {} : { why: 'line not found' }) };
  });
}

/** What people do today: paste it into a chat and ask for better. */
async function plain(rows: Row[]): Promise<Map<string, string>> {
  const got = await Promise.all(batches(rows, 6).map((b) => claude.ask<{ lines: { id: string; text: string }[] }>({
    system: 'You are a helpful resume assistant.', schema: obj({ lines: list(obj({ id: str, text: str })) }), effort: 'medium',
    input: `Improve these resume bullet points so I get more interviews. Give one improved bullet for each.\n${JSON.stringify(b.map((r) => ({ id: r.id, role: r.title, bullet: r.before })))}`,
  })));
  return new Map(got.flatMap((g) => g.lines).map((l) => [l.id, l.text]));
}

interface Verdict { id: string; pick: 'A' | 'B' | 'tie'; why: string; made_up_a: string; made_up_b: string }
const JUDGE = `You have hired interns and new graduates for fifteen years and have read thousands of resumes. For each item you see two versions, A and B, of the same resume line by the same student. Pick the one you would rather see on the resume: the one that, read once and fast, tells you more clearly and believably what this student did, how, at what size, and what came of it. Specific beats general. Plain beats puffed-up. Extra words that tell you nothing count against a line. Length by itself is neither good nor bad. Say "tie" only when you truly have no preference.
"truth" is everything the student really did. In made_up_a and made_up_b quote any claim in that version that the truth does not support, or leave it empty. A made-up claim is serious: it can cost the student the offer.
"why" is under 15 words. Reply only in the required shape.`;
async function compare(rows: Row[], a: (r: Row) => string, b: (r: Row) => string): Promise<Map<string, { score: number; why: string[]; madeA: string; madeB: string }>> {
  const schema = obj({ items: list(obj({ id: str, why: str, made_up_a: str, made_up_b: str, pick: { type: 'string', enum: ['A', 'B', 'tie'] } })) });
  const ask = async (swap: boolean): Promise<Verdict[]> => (await Promise.all(batches(rows, 11).map((g) => claudeFor(judge).ask<{ items: Verdict[] }>({
    system: JUDGE, schema, effort: 'medium', input: JSON.stringify(g.map((r) => ({ id: r.id, role: r.title, truth: `${r.before}. ${r.notes}`, A: swap ? b(r) : a(r), B: swap ? a(r) : b(r) }))),
  })))).flatMap((x) => x.items);
  const [one, two] = await Promise.all([ask(false), ask(true)]);
  return new Map(rows.map((r) => {
    const x = one.find((v) => v.id === r.id), y = two.find((v) => v.id === r.id);
    const s = (x?.pick === 'A' ? 1 : x?.pick === 'B' ? -1 : 0) + (y?.pick === 'B' ? 1 : y?.pick === 'A' ? -1 : 0);
    return [r.id, { score: s / 2, why: [x?.why ?? '', y?.why ?? ''], madeA: x?.made_up_a && y?.made_up_b ? x.made_up_a : '', madeB: x?.made_up_b && y?.made_up_a ? x.made_up_b : '' }];
  }));
}

it('compares', async () => {
  const pairs = (JSON.parse(readFileSync(path.join(RESEARCH, 'standard/pairs.json'), 'utf8')) as Pair[]).filter((p) => p.set === set);
  const notes = await notesFor(pairs);
  const rows = (await Promise.all(batches(pairs.map((p) => ({ ...p, ...notes.get(p.id)! })), 6).map(run))).flat();
  const basic = rival ? await plain(rows) : null;
  const them = (r: Row): string => basic?.get(r.id) ?? r.after;
  const seen = await compare(rows, (r) => r.ours, them);
  const all = rows.map((r) => ({ ...r, ...seen.get(r.id)! }));
  const n = (f: (s: number) => boolean): number => all.filter((r) => f(r.score)).length;
  const head = `${rival ? 'plain chat' : 'experts'}, ${set} set, judge ${judge}: won ${n((s) => s > 0)}, even ${n((s) => s === 0)}, lost ${n((s) => s < 0)} of ${all.length}. Made up: ours ${all.filter((r) => r.madeA).length}, theirs ${all.filter((r) => r.madeB).length}. Unchanged: ${all.filter((r) => r.ours === r.before).length}.`;
  const text = [`# ${head}`, `${used.calls} calls (${used.kept} kept), ${Math.round(used.seconds)} s, ${used.out} tokens written`, ...all.sort((a, b) => a.score - b.score).map((r) => [
    `\n## ${r.id} ${r.src}  score ${r.score}`, `before: ${r.before}`, ...r.asked.map((x) => `asked:  ${x.q}\nsaid:   ${x.a}`), `OURS:   ${r.ours}`, `THEIRS: ${them(r)}`, `judge:  ${r.why.join(' / ')}`,
    ...(r.madeA ? [`ours made up: ${r.madeA}`] : []), ...(r.madeB ? [`theirs made up: ${r.madeB}`] : []), ...('why' in r && rows.find((x) => x.id === r.id)?.why ? [`thrown out: ${rows.find((x) => x.id === r.id)!.why!}`] : [])].join('\n'))].join('\n');
  const to = path.join(RESEARCH, 'standard'); mkdirSync(to, { recursive: true });
  const file = path.join(to, `${process.env.NAME ?? 'run'}-${set}-${rival ? 'plain' : 'experts'}-${judge}.md`);
  writeFileSync(file, `${text}\n`); console.log(`${head}\n${file}`);
});
