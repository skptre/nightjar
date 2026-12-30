import { describe, expect, it } from 'vitest';
import type { Engine } from './engine';
import type { Fits } from './flow';
import { judgeResume } from './judge';
import { WEIGH_SYSTEM } from './prompts';
import type { ResumeLine } from './reader';
import type { Fact } from './verify';
import { tailorWhole } from './whole';

const line = (id: string, text: string): ResumeLine => ({ id, kind: 'bullet', section: 'experience', sectionName: 'Experience', entry: 'Crew, Cafe', entryIndex: 0, current: false, text, rows: 1, room: { min: 1, max: 100 } });
const LINES = judgeResume([line('b0', 'Took orders from customers'), line('b1', 'Closed the kitchen')]);
const FACTS: Fact[] = [{ id: 'a1', text: 'Wrote a checklist for closing: people kept forgetting steps, managers still use it.', source: 'answer', line: 'b1', topic: 'own' }];
type Seen = { jobs: { bullets: { id: string; text: string }[]; true: { id: string; text: string }[] }[]; needs: { id: string }[] };
const engine = (pages: (string[] | null)[], bad: RegExp = /$^/): Engine => { let n = 0; return { id: 'claude-code', state: () => Promise.resolve('ready'), ask: (o: { system: string; input: string }) => {
  if (o.system !== WEIGH_SYSTEM) { const p = pages[n++]; return p ? Promise.resolve({ jobs: [{ job: 'j0', bullets: p.map((words) => ({ words, from: [] })) }] }) : Promise.reject(new Error('busy')); }
  const { jobs, needs } = JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(o.input)![1]!) as Seen, story = jobs[0]!.true.find((t) => /checklist/.test(t.text))!.id;
  return Promise.resolve({ needs: needs.map((x) => ({ id: x.id, worth: 3 })), true: jobs[0]!.true.map((t) => ({ id: t.id, worth: t.id === story ? 3 : 0 })), bullets: jobs[0]!.bullets.map((b) => ({ id: b.id, ok: !bad.test(b.text), claim: '', tells: /managers/.test(b.text) ? [story] : [], hints: [], shows: /checklist/i.test(b.text) ? ['n0'] : [] })) });
} } as unknown as Engine; };
const run = (e: Engine, fits: Fits = () => Promise.resolve(true)): ReturnType<typeof tailorWhole> => tailorWhole({ engine: e }, LINES, new Map(), FACTS, { title: 'Intern', company: 'Ridgeline', text: 'Write documentation' }, [], fits);
const GOOD = 'Wrote a closing checklist that managers still use', all = async (p: ReturnType<typeof run>): Promise<string> => (await p).suggestions.map((s) => s.after).join('\n');

describe('whole pages from Claude, picked by us', () => {
  it('uses the best of what was written', async () => { expect(await all(run(engine([['Took orders from customers', 'Closed the kitchen'], [GOOD, 'Took orders from customers'], null])))).toContain(GOOD); });
  it('never lets an invented figure or tool through, whoever passes it', async () => {
    for (const lie of ['Wrote a closing checklist that 14 managers still use', 'Wrote a closing checklist in Excel that managers still use']) expect(await all(run(engine([[lie], [lie], [lie]])))).not.toMatch(/14|Excel/);
  });
  it('lets a true bullet through that says "down to" or replaces "worked on"', async () => {
    const lines = judgeResume([line('b0', 'Worked on broken toasters'), line('b1', 'Closed the kitchen')]), facts: Fact[] = [{ id: 'a', text: 'Traced faults to the failed part. Managers asked for me by name.', source: 'answer', line: 'b0', topic: 'own' }], say = 'Traced broken toasters down to the failed part, and managers asked for me by name';
    const e = engine([[say, 'Wrote a checklist'], null, null]), out = await tailorWhole({ engine: e }, lines, new Map(), [...facts, ...FACTS], { title: 'Intern', company: 'Ridgeline', text: 'Repair' }, [], () => Promise.resolve(true));
    expect(out.refused.map((x) => x.words)).not.toContain(say); expect(out.suggestions.map((x) => x.after).join('\n')).toContain(say);
  });
  it('drops what the second look fails', async () => { expect(await all(run(engine([[GOOD], [GOOD], [GOOD]], /managers/)))).not.toContain('managers'); });
  it('gives way when the page is full or a letter is missing', async () => {
    const full = (await run(engine([[GOOD, 'Took orders from customers', 'Closed the kitchen'], null, null]), (_, w) => Promise.resolve(w.includes('\n') ? 'page' : true))).suggestions;
    expect(full.every((s) => !s.after.includes('\n'))).toBe(true); expect(full.map((s) => s.after)).toContain(GOOD);
    expect(await all(run(engine([[GOOD], null, null]), (_, w) => Promise.resolve(w.includes('managers') ? 'letters' : true)))).not.toContain('managers');
  });
  it('says why when no page came back at all', async () => { await expect(run(engine([null, null, null]))).rejects.toThrow('busy'); });
});
