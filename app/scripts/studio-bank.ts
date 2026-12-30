/**
 * The saved-bullets way on students whose answers, jobs and old pages are already kept, so only the new part costs anything:
 * two calls a student at most (write, one job).
 *   CALLS=12 FROM=cases.json ONLY=f0,f5 DUMP=out.json npm run studio:bank      then studio:count RUNS=old.json,out.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { buildBank, fitJob, mainPage } from '@/studio/bank';
import { MODEL } from '@/studio/engine';
import type { Fits } from '@/studio/flow';
import { jobAsks, jobText } from '@/studio/job';
import { judgeResume, type Judged } from '@/studio/judge';
import { listEdits } from '@/studio/lists';
import { orderForJob } from '@/studio/pdf/arrange';
import { arrangeResume, fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { thingsFor } from '@/studio/remember';
import type { Answer } from '@/studio/store';
import type { Fact } from '@/studio/verify';
import { claudeFor, used } from './studio-claude';
import { personPdf, type Person } from './studio-people';

interface Case { id: string; p: Person; job: { title: string; company: string; required: string[]; work: string[]; preferred: string[] }; facts: Fact[]; lines: Judged[]; main: string; ours: string; refused: string[]; theirs: Record<string, string>; truth: string[] }
export const page = (lines: readonly Judged[], now: ReadonlyMap<string, string>): string => {
  const out: string[] = []; let under = '';
  for (const l of lines) {
    if (l.kind !== 'bullet' && !(l.kind === 'list' && l.section === 'skills')) continue;
    const at = l.kind === 'list' ? '' : l.entry; if (at !== under) { out.push(`\n${at}`); under = at; }
    out.push(l.kind === 'list' ? `${out.at(-1)?.startsWith('Skills') ? '' : '\n'}${now.get(l.id) ?? l.text}` : (now.get(l.id) ?? l.text).split('\n').map((x, i) => (i && x.endsWith(':') ? `\n${x.slice(0, -1)}` : `- ${x}`)).join('\n'));
  }
  return out.join('\n').trim();
};
const claude = claudeFor(process.env.MODEL ?? MODEL);
it('fits resumes from saved bullets', async () => {
  const only = process.env.ONLY?.split(','), cases = (JSON.parse(readFileSync(process.env.FROM!, 'utf8')) as Case[]).filter((c) => !only || only.includes(c.id));
  const done = await Promise.allSettled(cases.map(async (c): Promise<Case> => {
    const bytes = await personPdf(c.p), resume = await openResume(bytes), lines = judgeResume(resume.lines), at = new Map(lines.map((l) => [l.id, l])), common = { engine: claude };
    if (lines.map((l) => l.id + l.text).join() !== c.lines.map((l) => l.id + l.text).join()) throw new Error(`${c.id} is read differently now, so its kept answers don't line up`);
    const fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others), first = c.facts.filter((f) => /^m\d/.test(f.id));
    const { bank, refused } = await buildBank(common, lines, first), main = await mainPage(bank, lines, fits), now = new Map(main.map((s) => [s.line, s.after]));
    const details = extractJobDetails(`Requirements\n${c.job.required.map((x) => `- ${x}`).join('\n')}\n\nResponsibilities\n${c.job.work.map((x) => `- ${x}`).join('\n')}\n\nPreferred qualifications\n${c.job.preferred.map((x) => `- ${x}`).join('\n')}`, { acquisition: 'available' }), wants = jobAsks(details, resume, c.facts);
    const answers = c.facts.flatMap((f): Pick<Answer, 'id' | 'topic' | 'stance' | 'about'>[] => { const m = f.topic === 'skill' ? /^Has used (.+?)\./.exec(f.text) : null; return m ? [{ id: f.id, topic: 'skill', stance: 'have', about: m[1]! }] : []; }), lists = await listEdits({ resume, fits }, now, wants, answers, c.facts);
    const out = await fitJob(common, { bank, lines, now, facts: c.facts, job: { title: c.job.title, company: c.job.company, text: jobText(details) }, asks: wants, host: lines.filter((l) => l.section === 'projects' && l.kind === 'bullet').at(-1)?.id ?? null, fits: (id, w, others) => fits(id, w, new Map([...(others ?? []), ...lists.map((e) => [e.line, e.after] as const)])) });
    const order = orderForJob(resume, c.job.title, wants, (id) => [now.get(id) ?? '', ...c.facts.filter((f) => f.line === id && f.source === 'answer').map((f) => f.text)].join('\n')), made = order.length ? await arrangeResume(bytes, order) : null;
    const stand = made ? (await openResume(made.bytes)).lines.map((l) => at.get(made.ids.get(l.id)!)!) : lines;
    console.log(`${c.id}: ${String(thingsFor(lines).length)} statements, ${String(bank.bullets.length)} saved bullets, ${String(bank.stories.length)} stories`);
    return { ...c, main: page(lines, now), ours: page(stand, new Map([...now, ...[...out.suggestions, ...lists].map((e) => [e.line, e.after] as const)])), refused: [...refused, ...out.refused].map((r) => `${r.words} [${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? `: ${r.claim}` : ''}]`) };
  }));
  for (const d of done) if (d.status === 'rejected') console.log(`left out: ${String(d.reason).slice(0, 260)}`);
  writeFileSync(process.env.DUMP!, JSON.stringify(done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []))));
  console.log(`${String(used.calls)} calls, ${String(used.kept)} kept, ${String(used.read)} tokens read, ${String(used.out)} written, ${String(Math.round(used.seconds))} s`);
});
