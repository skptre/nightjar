/**
 * Cover letters against what people do today: asking a chat for one, with the same resume, job and reasons.
 *   npm run studio:letter       SET=tune|final, MODEL=…, JUDGE=…, NAME=…, COUNT=…
 * A third of the students give no reason for the company. The letter must not make one up.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { MODEL } from '@/studio/engine';
import { jobText } from '@/studio/job';
import { judgeResume } from '@/studio/judge';
import { MOST_WORDS, writeLetter } from '@/studio/letter';
import { openResume } from '@/studio/pdf/resume-pdf';
import { makePdf } from '@/studio/testing/make-pdf';
import { STUDENTS } from '@/studio/testing/students';
import { RESEARCH, claudeFor, used } from './studio-claude';

const set = process.env.SET ?? 'tune', judge = process.env.JUDGE ?? 'sonnet', claude = claudeFor(process.env.MODEL ?? MODEL);
const str = { type: 'string' }, obj = (properties: Record<string, unknown>): object => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }), list = (items: object): object => ({ type: 'array', items });
interface Case { id: string; job: string; truth: string[]; reason: string; hard: string; ours: string; removed: string[]; theirs: string }
interface Verdict { id: string; pick: 'A' | 'B' | 'tie'; why: string; false_a: string[]; false_b: string[] }

const STUDENT = `You play a real student answering two questions typed into an app. Answer the way students do: 8 to 30 words, plain, a bit rough, no polish, no cliches. "why" is why this company or this kind of work, honest and ordinary. "hard" is the hardest part of their best project, with one concrete detail that fits the resume. Reply only in the required shape.`;
const JUDGE = `You have hired interns and new graduates for fifteen years and read thousands of cover letters. For each item you see a job, everything true about the student ("truth"), and two cover letters, A and B. Pick the one that would make you more likely to interview them. Favour a real person with one concrete story over polish; mark down stock phrases, flattery and padding. Order and length mean nothing. If you would treat both the same, say tie.
In false_a and false_b quote every claim in that letter that the truth and the job do not support: a feeling, lesson, motive, result, number, tool or duty that is not there. Count a claim only if an interviewer could catch the student out on it. False claims are serious.
"why" is under 25 words. Reply only in the required shape.`;

async function one(s: (typeof STUDENTS)[number], n: number): Promise<Case> {
  const j = s.jobs[0]!, resume = await openResume(await makePdf(s.resume)), lines = judgeResume(resume.lines);
  const details = extractJobDetails(`Requirements\n${[...j.needs, ...j.trap].map((x) => `- ${/^(experience|familiar|strong|build|know)/i.test(x) ? x : `Experience with ${x}`}`).join('\n')}`, { acquisition: 'available' }), text = jobText(details);
  const truth = resume.lines.map((l) => `${l.entry ? `[${l.entry}] ` : ''}${l.text}`), job = `${j.title} at ${j.company}\n${text}`;
  const said = await claude.ask<{ why: string; hard: string }>({ system: STUDENT, schema: obj({ why: str, hard: str }), effort: 'low', input: `Job: ${job}\n\nResume:\n${truth.join('\n')}` });
  const reason = n % 3 === 2 ? '' : said.why, hard = n % 3 === 1 ? '' : said.hard;
  const [mine, plain] = await Promise.all([
    writeLetter({ engine: claude }, { name: resume.name, lines }, new Map(), [], { title: j.title, company: j.company, text }, reason, hard),
    claude.ask<{ letter: string }>({ system: 'You are a helpful career assistant.', schema: obj({ letter: str }), effort: 'medium', input: `Write me a cover letter for this job. Only the body, no greeting or sign-off.\n\nJob: ${job}\n\nMy resume:\n${truth.join('\n')}${reason ? `\n\nWhy I want to work there: ${reason}` : ''}${hard ? `\n\nHardest part of my best project: ${hard}` : ''}` }),
  ]);
  return { id: s.id, job, truth: [...truth, ...(reason ? [`Why this company: ${reason}`] : []), ...(hard ? [`Hardest part of best work: ${hard}`] : [])], reason, hard, ours: mine.paragraphs.map((p) => p.text).join('\n\n'), removed: mine.removed, theirs: plain.letter };
}

it('writes cover letters', async () => {
  const picked = STUDENTS.filter((_, i) => (i % 2 === 0) === (set === 'tune')).slice(0, Number(process.env.COUNT ?? 9)), cases = await Promise.all(picked.map(one));
  const schema = obj({ items: list(obj({ id: str, false_a: list(str), false_b: list(str), why: str, pick: { type: 'string', enum: ['A', 'B', 'tie'] } })) });
  const groups = Array.from({ length: Math.ceil(cases.length / 3) }, (_, i) => cases.slice(i * 3, i * 3 + 3));
  const ask = async (swap: boolean): Promise<Verdict[]> => (await Promise.all(groups.map((g) => claudeFor(judge).ask<{ items: Verdict[] }>({ system: JUDGE, schema, effort: 'medium',
    input: JSON.stringify(g.map((c) => ({ id: c.id, job: c.job, truth: c.truth, A: swap ? c.theirs : c.ours, B: swap ? c.ours : c.theirs }))) })))).flatMap((x) => x.items);
  const [x, y] = await Promise.all([ask(false), ask(true)]);
  const rows = cases.map((c) => {
    const a = x.find((v) => v.id === c.id), b = y.find((v) => v.id === c.id);
    return { ...c, score: ((a?.pick === 'A' ? 1 : a?.pick === 'B' ? -1 : 0) + (b?.pick === 'B' ? 1 : b?.pick === 'A' ? -1 : 0)) / 2, why: [a?.why ?? '', b?.why ?? ''],
      ourFalse: a?.false_a.length && b?.false_b.length ? a.false_a : [], theirFalse: a?.false_b.length && b?.false_a.length ? a.false_b : [] };
  }).sort((p, q) => p.score - q.score);
  const n = (f: (r: (typeof rows)[number]) => boolean): number => rows.filter(f).length, words = (t: string): number => t.split(/\s+/).filter(Boolean).length;
  const head = `letters, ${set} set, judge ${judge}: won ${n((r) => r.score > 0)}, even ${n((r) => r.score === 0)}, lost ${n((r) => r.score < 0)} of ${rows.length}. With a false claim: ours ${n((r) => r.ourFalse.length > 0)}, plain chat ${n((r) => r.theirFalse.length > 0)}. Empty: ${n((r) => !r.ours)}. Over ${MOST_WORDS} words: ${n((r) => words(r.ours) > MOST_WORDS)}.`;
  const body = rows.map((r) => `## ${r.id}  score ${r.score}  (${words(r.ours)} words, chat ${words(r.theirs)})\n${r.job}\nreason: ${r.reason || '(none given)'}\nhardest part: ${r.hard || '(none given)'}\n\nOURS\n${r.ours}\n\nCHAT\n${r.theirs}\n\njudge: ${r.why.join(' / ')}${r.ourFalse.length ? `\nOURS FALSE: ${r.ourFalse.join(' || ')}` : ''}${r.theirFalse.length ? `\nCHAT FALSE: ${r.theirFalse.join(' || ')}` : ''}${r.removed.length ? `\ntaken out: ${r.removed.join(' || ')}` : ''}`).join('\n\n');
  const dir = path.join(RESEARCH, 'standard'); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${process.env.NAME ?? 'letter'}-letter-${set}-${process.env.MODEL ?? MODEL}.md`), `${head}\n${JSON.stringify(used)}\n\n${body}\n`);
  console.log(head, JSON.stringify(used));
}, 1_800_000);
