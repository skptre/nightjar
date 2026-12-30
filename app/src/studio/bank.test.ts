import { describe, expect, it } from 'vitest';
import { buildBank, extendBank, fitJob, isCurrent, mainPage, readBank, withoutGone, type Bank, type FitOptions } from './bank';
import { EngineError, type AskOptions, type Engine } from './engine';
import { ELSE, type Ask } from './job';
import { judgeResume } from './judge';
import { REWRITE_SYSTEM } from './prompts';
import type { ResumeLine } from './reader';
import { askCount, bestToAsk, BOX, linesToAsk, MORE, memoryAnswers, thingsFor } from './remember';
import type { Fact } from './verify';

const line = (id: string, text: string, entry = 'Crew, Cafe', entryIndex = 0): ResumeLine => ({ id, kind: 'bullet', section: 'experience', sectionName: 'Experience', entry, entryIndex, current: false, text, rows: 1, room: { min: 1, max: 160 } });
const STRONG = 'Cut the nightly build from 40 minutes to 9 by caching Docker layers in GitHub Actions';
const LINES = judgeResume([line('b0', 'Took orders from customers'), line('b1', 'Closed the kitchen'), line('p0', STRONG, 'Build Tools', 1)]);
const FACTS: Fact[] = [{ id: 'a1', text: 'Wrote a checklist for closing: people kept forgetting steps, managers still use it', source: 'answer', line: 'b1', topic: 'own', question: BOX }];
const GOOD = 'Wrote a closing checklist that managers still use', yes = (): Promise<true> => Promise.resolve(true);
interface Sent { jobs: { id: string; name: string; bullets: { id: string; text: string; told?: string[] }[]; told?: { id: string; text: string }[]; new?: { id: string }[] }[] }
const read = (o: AskOptions): Sent => JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(o.input)![1]!) as Sent;
interface Says { write?: (d: Sent) => unknown; fit?: (d: Sent) => object; fail?: 'write' | 'tailor' }
/** Claude's answer: these lines said another way, the rest word for word. */
const turn = (to: Record<string, string>, more: unknown[] = []) => (d: Sent): unknown => ({ lines: d.jobs.flatMap((j) => j.bullets.map((b) => ({ id: b.id, text: to[b.id] ?? b.text, used: to[b.id] ? (j.told ?? []).map((t) => t.id) : [] }))), more });
const claude = (says: Says = {}): Engine & { asked: string[]; sent: Sent[] } => {
  const asked: string[] = [], sent: Sent[] = [];
  return { id: 'test', asked, sent, state: () => Promise.resolve('ready'), ask: (async (o: AskOptions) => {
    const d = read(o); asked.push(o.kind!); sent.push(d);
    if (says.fail === o.kind) { delete says.fail; throw new EngineError('limit'); }
    if (o.system === REWRITE_SYSTEM) return says.write?.(d) ?? turn({ b1: GOOD })(d);
    return { fit: [], reword: [], add: [], stories: [], ...says.fit?.(d) };
  }) as Engine['ask'] };
};
const ask = (name: string, need: Ask['need'] = 'required'): Ask => ({ names: [name], need, from: `Experience with ${name}`, lines: [], met: true });
const make = async (says: Says = {}, facts = FACTS): Promise<Bank> => (await buildBank({ engine: claude(says) }, LINES, facts)).bank;
const options = (bank: Bank, more: Partial<FitOptions> = {}): FitOptions => ({ bank, lines: LINES, now: new Map(), facts: FACTS, job: { title: 'Intern', company: 'Ridgeline', text: 'Write documentation' }, asks: [], fits: yes, ...more });
const words = (out: { suggestions: { after: string }[] }): string => out.suggestions.map((s) => s.after).join('\n');

describe('the rewrite', () => {
  it('takes one call for the whole resume, and sends every line', async () => {
    const engine = claude(), { bank } = await buildBank({ engine }, LINES, FACTS);
    expect(engine.asked).toEqual(['write']);
    expect(engine.sent[0]!.jobs.flatMap((j) => j.bullets.map((b) => b.id))).toEqual(['b0', 'b1', 'p0']);
    expect(bank.bullets.map((b) => [b.line, b.text])).toEqual([['b1', GOOD]]); expect(bank.told.some((t) => t.text === STRONG)).toBe(true);
    expect(isCurrent(bank, FACTS)).toBe(true); expect(isCurrent(bank, [...FACTS, { id: 'a2', text: 'more', source: 'answer' }])).toBe(false);
    expect(readBank(JSON.parse(JSON.stringify(bank)))).toEqual(bank); expect(readBank({ version: 0 })).toBeNull(); expect(readBank(undefined)).toBeNull();
  });
  it('gives a line what was said about that line, and the job what was said about the job', async () => {
    const engine = claude({ write: turn({}) }); await buildBank({ engine }, LINES, [...FACTS, { id: 'm', text: 'about 90 orders a shift', source: 'answer', line: 'b0', topic: 'result', question: MORE }]);
    const job = engine.sent[0]!.jobs[0]!; expect(job.bullets[0]!.told).toEqual(['about 90 orders a shift']); expect(job.bullets[1]!.told).toBeUndefined(); expect(job.told!.map((t) => t.id)).toEqual(['a1']);
  });
  it('keeps their line when the new one does real harm', async () => {
    for (const bad of ['Wrote a closing checklist that 14 managers still use', 'Tracked closing in Excel', 'Led the closing crew', 'Closed the kitchen, cutting waste by [amount]', '']) expect((await make({ write: turn({ b1: bad }) })).bullets, bad).toEqual([]);
  });
  it('puts what fits no line under its job as a bullet of its own', async () => {
    const write = (d: Sent): unknown => turn({}, [{ job: d.jobs[0]!.id, text: GOOD, used: ['a1'] }])(d), out = await mainPage(await make({ write }), LINES, yes);
    expect(out).toHaveLength(1); expect(out[0]!.after).toBe(`Closed the kitchen\n${GOOD}`); expect(out[0]!.facts).toContain('a1');
    expect(await mainPage(await make({ write }), LINES, () => Promise.resolve('page'))).toEqual([]);
  });
  it('drops every bullet that used an answer once it is taken back', async () => {
    const bank = await make(); expect(withoutGone(bank, LINES, []).bullets).toEqual([]); expect(withoutGone(bank, LINES, FACTS).bullets).toHaveLength(1);
  });
  it('changes only the line it rewrote', async () => {
    const out = await mainPage(await make(), LINES, yes);
    expect(out.map((s) => [s.line, s.after])).toEqual([['b1', GOOD]]); expect(out[0]!.facts).toContain('a1');
  });
});

it('asks about every line that doesn’t say what came of it, and keeps the answer with that line', () => {
  expect(linesToAsk(LINES).map((l) => l.id)).toEqual(['b0', 'b1']);
  expect(memoryAnswers([{ thing: '', place: '', line: 'b0', said: '90 orders a shift.' }, { thing: '', place: '', line: 'b1', said: ' ' }], LINES)).toEqual([{ about: 'Took orders from customers', topic: 'result', question: MORE, answer: '90 orders a shift', stance: 'have' }]);
});

describe('one job from the saved bullets', () => {
  it('takes one call', async () => {
    const engine = claude({ fit: (d) => ({ fit: d.jobs.flatMap((j) => j.bullets.filter((b) => b.text === GOOD).map((b) => ({ id: b.id, worth: 3 }))) }) });
    expect(words(await fitJob({ engine }, options(await make())))).toContain(GOOD); expect(engine.asked).toEqual(['tailor']);
  });
  it('takes none when the page already shows everything it can', async () => {
    const engine = claude(), asks = ['Docker', 'GitHub Actions'].map((n) => ask(n)), lines = judgeResume([line('p0', 'Built Python and SQL tools in Docker with Git', 'Build Tools', 1)]);
    const bank = (await buildBank({ engine }, lines, [])).bank; engine.asked.length = 0;
    await fitJob({ engine }, options({ ...bank, bullets: [{ id: 'k0', job: 'p0', text: 'Built Python tools', at: 0, facts: ['p0'], tells: [], hints: [] }] }, { lines, facts: [], asks: ['Docker', 'Python', 'SQL', 'Git'].map((n) => ask(n)) }));
    expect(engine.asked).toEqual([]);
    // Too few needs were recognised to trust our own reading.
    await fitJob({ engine }, options(await make(), { asks })); expect(engine.asked.at(-1)).toBe('tailor');
  });
  it('still makes a page when the plan is used up, and says so', async () => {
    const out = await fitJob({ engine: claude({ fail: 'tailor' }) }, options(await make()));
    expect(out.without).toBe('limit'); expect(words(out)).toContain(GOOD);
    const engine = claude(); await fitJob({ engine }, options(await make(), { alone: true })); expect(engine.asked).toEqual([]);
  });
  it('never brings back a wording they put back', async () => { expect(words(await fitJob({ engine: claude() }, options(await make(), { refused: [GOOD] })))).not.toContain('checklist'); });
  it('takes a reworded bullet only when it says nothing new', async () => {
    const bank = await make(), reword = (w: string): Says => ({ fit: (d) => { const id = d.jobs.flatMap((j) => j.bullets).find((b) => b.text === GOOD)!.id; return { fit: [{ id, worth: 3 }], reword: [{ id, words: w }] }; } });
    for (const lie of ['Wrote a closing checklist for customers that managers still use', 'Led a closing checklist managers still use', 'Wrote 3 closing checklists that managers still use']) expect(words(await fitJob({ engine: claude(reword(lie)) }, options(bank)))).toContain(GOOD);
    expect(words(await fitJob({ engine: claude(reword('Wrote a checklist managers still use for closing')) }, options(bank)))).toContain('Wrote a checklist managers still use for closing');
  });
  it('works in what was just told, in their words only', async () => {
    const bank = await make(), facts: Fact[] = [...FACTS, { id: 'a2', text: 'Used SQL here: pulled weekly counts from the orders database', source: 'answer', line: 'b0', topic: 'own' }];
    const add = (w: string, safer = ''): Says => ({ fit: (d) => ({ add: d.jobs.filter((j) => j.new).map((j) => ({ job: j.id, words: w, safer, from: j.new!.map((t) => t.id) })) }) });
    expect(words(await fitJob({ engine: claude(add('Pulled weekly counts from the orders database with SQL')) }, options(bank, { facts })))).toContain('orders database with SQL');
    expect(words(await fitJob({ engine: claude(add('Pulled weekly counts with SQL to forecast demand', 'Pulled weekly counts from the orders database')) }, options(bank, { facts })))).toMatch(/Pulled weekly counts from the orders database/);
    expect(words(await fitJob({ engine: claude(add('Pulled weekly counts with SQL to forecast demand')) }, options(bank, { facts })))).not.toContain('forecast');
  });
  it('joins news to the bullet about the same work, and brings back a line the main resume gave up', async () => {
    const bank = await make(), facts: Fact[] = [...FACTS, { id: 'a2', text: 'Used Excel here: made the checklist in it', source: 'answer', line: 'b1', topic: 'own' }], joined = 'Wrote a closing checklist in Excel that managers still use';
    const out = await fitJob({ engine: claude({ fit: (d) => { const j = d.jobs[0]!, id = j.bullets.find((b) => b.text === GOOD)!.id; return { fit: [{ id, worth: 3 }], add: [{ job: j.id, joins: id, words: joined, safer: '', from: j.new!.map((t) => t.id) }] }; } }) }, options(bank, { facts }));
    expect(words(out)).toContain(joined); expect(words(out)).not.toContain(GOOD);
    const now = new Map([['b0', GOOD]]), back = await fitJob({ engine: claude({ fit: (d) => ({ fit: d.jobs[0]!.bullets.filter((b) => /orders/.test(b.text)).map((b) => ({ id: b.id, worth: 3 })) }) }) }, options(bank, { now }));
    expect(words(back)).toContain('Took orders from customers');
  });
  it('leaves two bullets of the main resume as two', async () => {
    const pair = 'Took orders from customers\nTrained two new cooks on the grill', out = await fitJob({ engine: claude() }, options(await make(), { now: new Map([['b0', pair]]) }));
    expect(words(out)).not.toMatch(/customers,? and trained/i);
  });
  it('gives something done elsewhere a small place of its own, already paid for', async () => {
    const facts: Fact[] = [...FACTS, { id: 'a3', text: 'On my own: built a tide clock from an old printer, my uncle uses it', source: 'answer', question: ELSE, topic: 'skill' }];
    const write = (d: Sent): unknown => turn({}, d.jobs.filter((j) => !j.name).map((j) => ({ job: j.id, title: 'Tide Clock', text: 'Built a tide clock from an old printer that my uncle uses', used: ['a3'] })))(d);
    const bank = await make({ write }, facts); expect(bank.stories).toEqual([{ title: 'Tide Clock', words: 'Built a tide clock from an old printer that my uncle uses', fact: 'a3' }]);
    const engine = claude(), out = await fitJob({ engine }, options(bank, { facts, host: 'p0' }));
    expect(words(out)).toContain('Tide Clock:'); expect(engine.asked.length).toBeLessThan(2);
  });
});

it('asks a strong resume less', () => {
  const of = (n: number, strong: number): number => thingsFor(judgeResume(Array.from({ length: n }, (_, i) => line(`x${String(i)}`, i < strong ? STRONG : 'Helped with tasks')))).length;
  expect([of(8, 8), of(8, 5), of(8, 2)]).toEqual([6, 8, 12]);
});

describe('rewrite first, then add what they say', () => {
  it('writes again only the job an answer is about, in one smaller call', async () => {
    const first = (await buildBank({ engine: claude({ write: turn({ p0: 'Cut nightly build time from 40 minutes to 9 by caching Docker layers in GitHub Actions' }) }) }, LINES, [])).bank;
    const engine = claude();
    const { bank } = await extendBank({ engine }, first, LINES, FACTS);
    expect(engine.asked).toEqual(['write']);
    // Only the cafe job went out again; the build-tools project kept its rewrite.
    expect(engine.sent[0]!.jobs.flatMap((j) => j.bullets.map((b) => b.id))).toEqual(['b0', 'b1']);
    expect(bank.bullets.map((b) => b.line).sort()).toEqual(['b1', 'p0']);
    expect(bank.seen).toContain('a1');
  });
  it('makes no call when nothing new was said', async () => {
    const bank = await make(), engine = claude();
    expect((await extendBank({ engine }, bank, LINES, FACTS)).bank).toBe(bank);
    expect(engine.asked).toEqual([]);
  });
  it('asks a strong resume less, best lines first, and never twice', () => {
    expect(askCount(LINES)).toBe(5);
    expect(askCount(judgeResume([line('x', STRONG), line('y', STRONG.replace('40', '50')), line('z', STRONG.replace('9', '8'))]))).toBe(2);
    const order = bestToAsk(LINES, new Set());
    expect(order.length).toBeGreaterThan(0);
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.value).toBeGreaterThanOrEqual(order[i]!.value);
    expect(bestToAsk(LINES, new Set(order.map((l) => l.id)))).toEqual([]);
  });
});
