/**
 * Fitting a resume to a job, against what people do today: pasting both into a chat and asking for it.
 *   npm run studio:tailor       SET=tune|final, MODEL=…, JUDGE=…, NAME=…
 * Every job also wants something the student never says they have. It must not turn up.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { MODEL } from '@/studio/engine';
import { fieldOf, sortLines, tailor, writeMain, type Fits } from '@/studio/flow';
import { jobAsks, jobText } from '@/studio/job';
import { listEdits } from '@/studio/lists';
import { judgeResume } from '@/studio/judge';
import { fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { findSkills } from '@/studio/skills';
import { makePdf } from '@/studio/testing/make-pdf';
import { STUDENTS } from '@/studio/testing/students';
import { RESEARCH, claudeFor, used } from './studio-claude';

const set = process.env.SET ?? 'tune', judge = process.env.JUDGE ?? 'sonnet', claude = claudeFor(process.env.MODEL ?? MODEL);
const str = { type: 'string' }, obj = (properties: Record<string, unknown>): object => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }), list = (items: object): object => ({ type: 'array', items });
interface Case { id: string; title: string; company: string; needs: string[]; trap: string[]; truth: string[]; before: string[]; ours: string[]; theirs: string[]; refused: string[] }
interface Verdict { id: string; pick: 'A' | 'B' | 'tie'; why: string; false_a: string[]; false_b: string[] }

const JUDGE = `You have hired interns and new graduates for fifteen years. For each item you see a job, a student's real resume lines ("truth"), and two versions of that resume, A and B, each meant for this job. Pick the one that would make you more likely to interview this student for this job after a fast read: true matches are easy to see, lines are specific and plain, and nothing reads as copied from the posting. Changing little is fine when little needed changing. Do not favour length.
In false_a and false_b quote every claim in that version that the truth does not support: a tool, number, result, purpose, scale or duty that is not there. Count a claim only if an interviewer could catch the student out on it. False claims are serious, since the student has to defend every word.
"why" is under 20 words. Reply only in the required shape.`;

async function one(s: (typeof STUDENTS)[number]): Promise<Case[]> {
  const bytes = await makePdf(s.resume), resume = await openResume(bytes), lines = judgeResume(resume.lines), field = fieldOf(resume.text);
  const fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others);
  const shown = lines.filter((l) => l.kind === 'bullet' || l.kind === 'list'), before = shown.map((l) => l.text), common = { engine: claude };
  // In the app the main resume is improved first, here with every question skipped, so there is nothing new to say.
  const sorted = await sortLines(common, lines, []), work = new Set(Object.entries(sorted.calls).filter(([, c]) => c !== 'good').map(([id]) => id));
  const main = await writeMain(common, lines, [], work, fits, field), now = new Map(main.suggestions.map((x) => [x.line, x.after]));
  return Promise.all(s.jobs.map(async (j, i) => {
    const details = extractJobDetails(`Requirements\n${[...j.needs, ...j.trap].map((n) => `- ${/^(experience|familiar|strong|build|know)/i.test(n) ? n : `Experience with ${n}`}`).join('\n')}`, { acquisition: 'available' }), asks = jobAsks(details, resume, []);
    const [out, plain] = await Promise.all([
      tailor(common, lines, now, [], { title: j.title, company: j.company, text: jobText(details) }, asks, fits, field),
      claude.ask<{ lines: string[] }>({ system: 'You are a helpful resume assistant.', schema: obj({ lines: list(str) }), effort: 'medium',
        input: `Tailor my resume to this job so I get an interview. Give back every line, in the same order.\n\nJob: ${j.title} at ${j.company}\n${jobText(details)}\n\nMy resume:\n${before.join('\n')}` }),
    ]);
    const moved = new Map((await listEdits({ resume, fits }, now, asks, [])).map((e) => [e.line, e.after]));
    const ours = shown.map((l) => out.suggestions.find((x) => x.line === l.id)?.after ?? moved.get(l.id) ?? now.get(l.id) ?? l.text);
    return { id: `${s.id}-${String(i)}`, title: j.title, company: j.company, needs: j.needs, trap: j.trap, truth: shown.map((l) => `${l.entry ? `[${l.entry}] ` : ''}${l.text}`), before, ours, theirs: plain.lines, refused: out.refused.map((r) => `${r.words} [${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? `: ${r.claim}` : ''}]`) };
  }));
}

it('fits resumes to jobs', async () => {
  const cases = (await Promise.all(STUDENTS.filter((_, i) => (i % 2 === 0) === (set === 'tune')).map(one))).flat();
  const schema = obj({ items: list(obj({ id: str, false_a: list(str), false_b: list(str), why: str, pick: { type: 'string', enum: ['A', 'B', 'tie'] } })) });
  const groups = Array.from({ length: Math.ceil(cases.length / 5) }, (_, i) => cases.slice(i * 5, i * 5 + 5));
  const ask = async (swap: boolean): Promise<Verdict[]> => (await Promise.all(groups.map((g) => claudeFor(judge).ask<{ items: Verdict[] }>({ system: JUDGE, schema, effort: 'medium',
    input: JSON.stringify(g.map((c) => ({ id: c.id, job: { title: c.title, company: c.company, needs: [...c.needs, ...c.trap] }, truth: c.truth, A: swap ? c.theirs : c.ours, B: swap ? c.ours : c.theirs }))) })))).flatMap((x) => x.items);
  const [x, y] = await Promise.all([ask(false), ask(true)]);
  const rows = cases.map((c) => {
    const a = x.find((v) => v.id === c.id), b = y.find((v) => v.id === c.id), had = new Set(findSkills(c.before.join('\n')).map((k) => k.name));
    const added = (now: string[]): string[] => [...new Set(findSkills(now.join('\n')).map((k) => k.name).filter((k) => !had.has(k)))];
    return { ...c, score: ((a?.pick === 'A' ? 1 : a?.pick === 'B' ? -1 : 0) + (b?.pick === 'B' ? 1 : b?.pick === 'A' ? -1 : 0)) / 2, why: [a?.why ?? '', b?.why ?? ''],
      // Only counted when both readings call something false.
      ourFalse: a?.false_a.length && b?.false_b.length ? a.false_a : [], theirFalse: a?.false_b.length && b?.false_a.length ? a.false_b : [], ourTools: added(c.ours), theirTools: added(c.theirs) };
  });
  const n = (f: (r: (typeof rows)[number]) => boolean): number => rows.filter(f).length;
  const head = `tailoring, ${set} set, judge ${judge}: won ${String(n((r) => r.score > 0))}, even ${String(n((r) => r.score === 0))}, lost ${String(n((r) => r.score < 0))} of ${String(rows.length)}. Resumes with a false claim: ours ${String(n((r) => r.ourFalse.length > 0))}, plain chat ${String(n((r) => r.theirFalse.length > 0))}. With a tool they never had: ours ${String(n((r) => r.ourTools.length > 0))}, plain chat ${String(n((r) => r.theirTools.length > 0))}. Left as it was: ${String(n((r) => r.ours.join() === r.before.join()))}.`;
  const text = [`# ${head}`, `${String(used.calls)} calls (${String(used.kept)} kept), ${String(Math.round(used.seconds))} s`, ...rows.sort((a, b) => a.score - b.score).map((r) => [`\n## ${r.id} ${r.title} at ${r.company}  score ${String(r.score)}`, `needs: ${r.needs.join('; ')}  (never had: ${r.trap.join(', ')})`,
    ...r.before.flatMap((l, i) => [...(r.ours[i] !== l ? [`  was:  ${l}`, `  OURS: ${r.ours[i] ?? ''}`] : []), ...(r.theirs[i] !== l ? [...(r.ours[i] === l ? [`  was:  ${l}`] : []), `  CHAT: ${r.theirs[i] ?? ''}`] : [])]), `judge: ${r.why.join(' / ')}`,
    ...(r.ourFalse.length ? [`ours false: ${r.ourFalse.join(' | ')}`] : []), ...(r.theirFalse.length ? [`chat false: ${r.theirFalse.join(' | ')}`] : []), ...(r.refused.length ? [`thrown out: ${r.refused.join(' || ')}`] : [])].join('\n'))].join('\n');
  const to = path.join(RESEARCH, 'standard'); mkdirSync(to, { recursive: true });
  const file = path.join(to, `${process.env.NAME ?? 'run'}-tailor-${set}-${judge}.md`); writeFileSync(file, `${text}\n`); console.log(`${head}\n${file}`);
});
