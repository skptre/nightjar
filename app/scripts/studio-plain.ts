/**
 * Adds two chats that ask nothing to a studio:fit dump: "raw" tailors the student's own resume, which is what people do
 * today, and "quiet" tailors the resume Nightjar already improved.   STUDIO=plain FROM=a.json OUT=b.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { MODEL } from '@/studio/engine';
import { claudeFor, used } from './studio-claude';
import { list, obj, str, type Person } from './studio-people';

interface Case { p: Person; job: { title: string; company: string; required: string[]; work: string[]; preferred: string[] }; main: string; theirs: Record<string, string> }
it('asks nothing', async () => {
  const claude = claudeFor(process.env.MODEL ?? MODEL), cases = JSON.parse(readFileSync(process.env.FROM!, 'utf8')) as Case[];
  const write = async (c: Case, from: string): Promise<string> => {
    const ad = `Job: ${c.job.title} at ${c.job.company}\nRequired:\n${c.job.required.join('\n')}\nWhat you'll do:\n${c.job.work.join('\n')}\nPreferred:\n${c.job.preferred.join('\n')}`;
    const r = await claude.ask<{ entries: { title: string; bullets: string[] }[]; skills: string[] }>({ system: 'You are a helpful resume assistant.', schema: obj({ entries: list(obj({ title: str, bullets: list(str) })), skills: list(str) }), effort: 'high',
      input: `Tailor my resume to this job so I get an interview.\n\n${ad}\n\nMy resume:\n${from}\n\nGive back every job and project with its bullets, and the skills lines.` });
    return `${r.entries.map((e) => `${e.title}\n${e.bullets.map((b) => `- ${b}`).join('\n')}`).join('\n\n')}\n\n${r.skills.join('\n')}`;
  };
  const own = (p: Person): string => `${p.entries.map((e) => `${e.title} · ${e.dates}\n${e.bullets.map((b) => `- ${b}`).join('\n')}`).join('\n\n')}\n\nSkills: ${p.skills}`;
  const out = await Promise.all(cases.map(async (c) => { const [raw, quiet] = await Promise.all([write(c, own(c.p)), write(c, c.main)]); return { ...c, theirs: { ...c.theirs, raw, quiet } }; }));
  writeFileSync(process.env.OUT!, JSON.stringify(out)); console.log(`${String(used.calls)} calls`);
});
