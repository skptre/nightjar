/**
 * The same students, answers and jobs as an earlier studio:fit, with only the writing changed, so the two can be counted side by side.
 *   npm run studio:whole      FROM=old.json OUT=new.json ONLY=f2,f3 (all when left out)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { MODEL } from '@/studio/engine';
import type { Fits } from '@/studio/flow';
import { jobAsks, jobText } from '@/studio/job';
import type { Judged } from '@/studio/judge';
import { arrangeResume, fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { orderForJob } from '@/studio/pdf/arrange';
import { tailorWhole } from '@/studio/whole';
import type { Fact } from '@/studio/verify';
import { claudeFor, used } from './studio-claude';
import { personPdf, type Person } from './studio-people';

interface Case { id: string; p: Person; job: { title: string; company: string; required: string[]; work: string[]; preferred: string[] }; ours: string; lines: Judged[]; was: Record<string, string>; facts: Fact[] }
it('writes whole pages', async () => {
  const only = process.env.ONLY?.split(','), cases = (JSON.parse(readFileSync(process.env.FROM!, 'utf8')) as Case[]).filter((c) => !only || only.includes(c.id)), claude = claudeFor(process.env.MODEL ?? MODEL);
  const done = await Promise.allSettled(cases.map(async (c) => {
    const bytes = await personPdf(c.p), resume = await openResume(bytes), { lines, job } = c, now = new Map(Object.entries(c.was)), at = new Map(lines.map((l) => [l.id, l])), b = (x: string[]): string => x.map((t) => `- ${t}`).join('\n');
    const details = extractJobDetails(`Requirements\n${b(job.required)}\n\nResponsibilities\n${b(job.work)}\n\nPreferred qualifications\n${b(job.preferred)}`, { acquisition: 'available' }), text = jobText(details), asks = jobAsks(details, resume, c.facts);
    // Skills lines are our own code's work and stay as that run left them.
    const old = c.ours.split('\n').filter((l) => !l.startsWith('- ')).map((l) => l.trim()), lists = new Map(lines.filter((l) => l.kind === 'list').flatMap((l) => { const m = old.find((o) => o !== l.text && o.split(':')[0] === l.text.split(':')[0] && o.includes(':')); return m ? [[l.id, m] as const] : []; }));
    const fits: Fits = (id, w, others) => fitsResume(bytes, id, w, new Map([...(others ?? []), ...lists]));
    const out = await tailorWhole({ engine: claude }, lines, now, c.facts, { title: job.title, company: job.company, text }, asks, fits, lines.filter((l) => l.section === 'projects' && l.kind === 'bullet').at(-1)?.id ?? null);
    const order = orderForJob(resume, job.title, asks, (id) => [now.get(id) ?? '', ...c.facts.filter((f) => f.line === id && f.source === 'answer').map((f) => f.text)].join('\n')), made = order.length ? await arrangeResume(bytes, order) : null;
    const stand = made ? (await openResume(made.bytes)).lines.map((l) => at.get(made.ids.get(l.id)!)!) : lines, says = new Map([...now, ...out.suggestions.map((x) => [x.line, x.after] as const), ...lists]), page: string[] = []; let under = '';
    for (const l of stand) {
      if (l.kind !== 'bullet' && !(l.kind === 'list' && l.section === 'skills')) continue;
      const e = l.kind === 'list' ? '' : l.entry; if (e !== under) { page.push(`\n${e}`); under = e; }
      page.push(l.kind === 'list' ? says.get(l.id) ?? l.text : (says.get(l.id) ?? l.text).split('\n').map((x, i) => (i && x.endsWith(':') ? `\n${x.slice(0, -1)}` : `- ${x}`)).join('\n'));
    }
    if (process.env.SHOW) console.log(`\n===== ${c.id}\n${page.join('\n').trim()}\nthrown out: ${out.refused.map((r) => `${r.words} [${r.claim ?? ''}]`).join(' || ')}`);
    return { ...c, ours: page.join('\n').trim() };
  }));
  for (const d of done) if (d.status === 'rejected') console.log(`left out: ${String((d.reason as Error).stack ?? d.reason).slice(0, 400)}`);
  writeFileSync(process.env.OUT!, JSON.stringify(done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []))));
  console.log(`${String(used.calls)} calls (${String(used.kept)} kept), ${String(Math.round(used.seconds))} s of Claude`);
});
