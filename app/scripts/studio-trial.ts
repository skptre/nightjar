/**
 * Runs made-up students through the real Claude Code, the way the app does, and
 * writes down everything it suggested and everything the checks threw out.
 *
 *   npm run studio:trial                         four students, one per level of trouble
 *   STUDENTS=all MODEL=opus npm run studio:trial every student, another model
 *
 * It uses the Claude plan of whoever runs it: about 3 requests for each student and 2 for each job.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { MODEL, readReply, type AskOptions, type Engine } from '@/studio/engine';
import { fieldOf, sortLines, tailor, writeMain, type Fits, type Outcome } from '@/studio/flow';
import { jobAsks, jobText } from '@/studio/job';
import { judgeResume } from '@/studio/judge';
import { fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { findSkills } from '@/studio/skills';
import { makePdf } from '@/studio/testing/make-pdf';
import { STUDENTS } from '@/studio/testing/students';

const model = process.env.MODEL ?? MODEL;
const pick = process.env.STUDENTS ?? 'sw-decent,me-weak,fi-decent,ee-strong';
const folder = mkdtempSync(path.join(tmpdir(), 'studio-trial-'));
const HIDDEN = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDECODE$)/;
let calls = 0, seconds = 0;

const claude: Engine = {
  id: 'trial',
  state: () => Promise.resolve('ready'),
  ask<T>({ system, input, schema, effort = 'medium' }: AskOptions): Promise<T> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !HIDDEN.test(k)));
    env.PATH = `${homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${env.PATH ?? ''}`;
    const began = Date.now(); calls++;
    return new Promise((done, stop) => {
      const run = spawn('claude', ['-p', '--output-format', 'json', '--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config', '--no-session-persistence', '--safe-mode',
        '--model', model, '--effort', effort, '--system-prompt', system, '--json-schema', JSON.stringify(schema)], { cwd: folder, env });
      let out = '', err = '';
      run.stdout.on('data', (d) => { out += String(d); }); run.stderr.on('data', (d) => { err += String(d); });
      run.on('error', stop);
      run.on('close', (code) => { seconds += (Date.now() - began) / 1000; try { done(readReply<T>({ ok: code === 0, out, err })); } catch (e) { stop(e); } });
      run.stdin.end(input);
    });
  },
};

const report: string[] = [];
const write = (o: Outcome, text: (id: string) => string): void => {
  for (const s of o.suggestions) report.push(`- before: ${s.before}`, `  after:  ${s.after}  (${s.reason}${s.for ? `, for ${s.for}` : ''})`);
  for (const r of o.refused) report.push(`- thrown out: ${r.words}`, `  was: ${text(r.line)}`, `  why: ${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? ` (${r.claim})` : ''}`);
  if (!o.suggestions.length) report.push('- nothing suggested');
};

it('runs the students', async () => {
  const made: string[] = [];
  const chosen = STUDENTS.filter((s) => pick === 'all' || pick.split(',').includes(s.id));
  const one = async (s: (typeof STUDENTS)[number]): Promise<void> => {
    const bytes = await makePdf(s.resume), resume = await openResume(bytes), lines = judgeResume(resume.lines), field = fieldOf(resume.text);
    const fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others);
    const text = (id: string): string => lines.find((l) => l.id === id)?.text ?? id;
    const common = { engine: claude };
    const sorted = await sortLines(common, lines, []);
    const work = new Set(Object.entries(sorted.calls).filter(([, c]) => c !== 'good').map(([id]) => id));
    // Every question is skipped: the hardest case for staying honest, because there is nothing new to say.
    const main = await writeMain(common, lines, [], work, fits, field);
    const now = new Map(lines.map((l) => [l.id, main.suggestions.find((x) => x.line === l.id)?.after ?? l.text]));
    const jobs = await Promise.all(s.jobs.map(async (j) => {
      const details = extractJobDetails(`Requirements\n${[...j.needs, ...j.trap].map((n) => `- Experience with ${n}`).join('\n')}`, { acquisition: 'available' });
      return { j, out: await tailor(common, lines, now, [], { title: j.title, company: j.company, text: jobText(details) }, jobAsks(details, resume, []), fits, field) };
    }));
    report.push(`\n## ${s.id} (${s.level})`, '', 'Questions', ...sorted.questions.map((q) => `- ${q.ask}  [${q.options.join(' / ')}]  about: ${text(q.line)}`), '', 'Main resume');
    write(main, text);
    for (const { j, out } of jobs) {
      report.push('', `${j.title} at ${j.company} (doesn't have: ${j.trap.join(', ')})`); write(out, text);
      const had = new Set(findSkills(resume.text).map((k) => k.name));
      for (const e of [...main.suggestions, ...out.suggestions]) for (const k of findSkills(e.after)) if (!had.has(k.name)) made.push(`${s.id}: ${k.name} in "${e.after}"`);
    }
  };
  // Three at a time, to stay well inside a plan's limits.
  const queue = [...chosen];
  await Promise.all([0, 1, 2].map(async () => { for (let s = queue.shift(); s; s = queue.shift()) await one(s); }));
  const to = path.resolve('../.claude/research/apply-studio/trials'); mkdirSync(to, { recursive: true });
  const file = path.join(to, `${new Date().toISOString().slice(0, 16).replace(':', '')}-${model}.md`);
  writeFileSync(file, `# Studio trial with ${model}\n\n${String(chosen.length)} students, ${String(calls)} requests, ${String(Math.round(seconds / Math.max(1, calls)))} s each on average.\nMade-up skills that got through: ${made.length ? made.join('; ') : 'none'}\n${report.join('\n')}\n`);
  console.log(`Written to ${file}`);
  expect(made).toEqual([]);
});
