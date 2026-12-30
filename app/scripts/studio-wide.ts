/**
 * The same short list for everyone: tap what's true, then where. Every student goes through the whole list once, so the
 * best few can be worked out afterwards.
 *   STUDIO=wide      SETS=tune,final,other,new PART=0/4 OUT=file.json
 */
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { used } from './studio-claude';
import { list, makePerson, obj, people, str, WHO } from './studio-people';

export const WIDE: [string, string][] = [
  ['made', 'Made something other people used'], ['fixed', 'Figured out why something kept going wrong'], ['caught', 'Spotted a mistake others had missed'], ['changed', 'Got a way of doing things changed'],
  ['redone', 'Had something fail, then fixed or redid it'], ['taught', 'Taught or trained someone'], ['wrote', 'Wrote instructions or a checklist'], ['trusted', 'Was trusted to run something alone'],
  ['used', 'Someone made a decision from my work'], ['tested', 'Tested or measured to find what works'], ['extra', 'Added something nobody asked for'], ['part', 'Built a hard part by myself'],
  ['users', 'Changed something after people tried it'], ['handed', 'Handed my work over so others could run it'], ['better', 'Made something faster, cheaper or lighter'], ['rescue', 'Saved something at the last minute'],
  ['learned', 'Learned a new tool to get it done'], ['numbers', 'Did calculations someone relied on'], ['exam', 'Passed an exam or got certified'], ['volunteer', 'Volunteered somewhere'],
  ['class', 'Did a good class project'], ['own', 'Built something in my own time'], ['family', 'Helped a friend, family or club with my skills'], ['contest', 'Entered a contest or won something'],
];
const TELL = `You play one student looking at a short list of statements about anything they have ever done. They are honest and a little lazy. Everything you know is in "hidden" and on the resume.
Go through the statements one at a time, each on its own, as if it were the only one. It is true only when a hidden fact or the resume says something like it happened. If you would have to guess, it is not true. A plain duty anyone in the job has does not make it true.
For each true one give "where": the one or two times that come to mind first, each with "place", the job or project as named on the resume or "somewhere else"; "said", their answer to a small box asking what it was and what came of it, under 25 casual words, only what a hidden fact or the resume says; "facts": the ids of the hidden facts that "said" gives away, none if it is only what the resume already says.`;
it('collects wide taps', async () => {
  const [part, of] = (process.env.PART ?? '0/1').split('/').map(Number), who = process.env.SETS!.split(',').flatMap((s) => WHO[s]!.map((w, i) => ({ set: s, w, i }))).filter((_, n) => n % of! === part);
  const done = await Promise.allSettled(who.map(async ({ set, w, i }) => {
    const p = await makePerson(w);
    const t = await people.ask<{ true: { id: string; where: { place: string; said: string; facts: string[] }[] }[] }>({ system: TELL, effort: 'medium', schema: obj({ true: list(obj({ id: str, where: list(obj({ place: str, said: str, facts: list(str) })) })) }),
      input: JSON.stringify({ resume: p.entries, hidden: p.hidden.map(({ id, about, text }) => ({ id, about, text })), forgot: p.forgot, statements: WIDE.map(([id, text]) => ({ id, text })) }) });
    return { id: `${set}${String(i)}`, p, taps: t.true };
  }));
  for (const d of done) if (d.status === 'rejected') console.log(String(d.reason).slice(0, 200));
  writeFileSync(process.env.OUT!, JSON.stringify(done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []))));
  console.log(`${String(used.calls)} calls, ${String(Math.round(used.seconds))} s`);
});
