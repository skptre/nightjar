import { describe, expect, it } from 'vitest';
import { EngineError, readReply, type AskOptions, type Engine } from './engine';
import { askForJob, fixLine, sortLines, tailor, writeMain, type Fits } from './flow';
import { judgeResume } from './judge';
import { AGAIN_SYSTEM, CHECK_SYSTEM, MORE_SYSTEM, NEW_SYSTEM, SETUP_SYSTEM } from './prompts';
import type { ResumeLine } from './reader';
import type { Fact } from './verify';

const line = (id: string, text: string, entryIndex = 0): ResumeLine => ({ id, kind: 'bullet', section: 'experience', sectionName: 'Experience', entry: 'Student Developer', entryIndex, current: false, text, rows: 1, room: { min: 1, max: 110 } });
const LINES = judgeResume([line('b0', 'Made an app for shift swaps.'), line('b1', 'Worked on Python scripts for the robot’s sensor data.'), line('b2', 'Cut nightly build time from 42 to 9 minutes by caching Docker layers in GitHub Actions.')]);
const FACTS: Fact[] = [{ id: 'a1', text: 'about 40 people used it', source: 'answer', line: 'b0', question: 'Did people use it?', topic: 'result' }];
const fits: Fits = (_, words) => Promise.resolve(words.length <= 110 ? true : 'length');
interface Seen extends Engine { calls: AskOptions[] }
/** Plays back canned answers. The checker passes everything unless told otherwise. */
function engine(writer: unknown, checker?: (after: string) => boolean): Seen {
  const calls: AskOptions[] = [];
  return { id: 'test', calls, state: () => Promise.resolve('ready'), ask: <T,>(o: AskOptions): Promise<T> => {
    calls.push(o);
    if (o.system !== CHECK_SYSTEM) return Promise.resolve(writer as T);
    const items = (JSON.parse(o.input.replace(/<\/?data>/g, '')) as { items: { id: string; after: string }[] }).items;
    return Promise.resolve({ items: items.map((i) => ({ id: i.id, ok: checker?.(i.after) ?? true, claim: '' })) } as T);
  } };
}
const row = (line: string, words: string, safer = words, more = {}): object => ({ line, action: 'rewrite', words, safer, facts: ['a1'], ...more });

describe('from a line to a suggestion', () => {
  it('shows honest wording, with what it came from', async () => {
    const e = engine({ lines: [row('b0', 'Built a shift-swap app that about 40 people used.')] });
    const out = await writeMain({ engine: e }, LINES, FACTS, new Set(['b0']), fits, 'software');
    expect(out.suggestions).toEqual([expect.objectContaining({ line: 'b0', after: 'Built a shift-swap app that about 40 people used.', facts: ['b0', 'a1'], by: 'claude' })]);
    expect(e.calls).toHaveLength(2);
  });
  it('never shows a made-up fact, and uses the safer wording instead', async () => {
    const out = await writeMain({ engine: engine({ lines: [row('b0', 'Built a React shift-swap app that saved managers 10 hours.', 'Built a shift-swap app that about 40 people used.')] }) }, LINES, FACTS, new Set(['b0']), fits, 'software');
    expect(out.suggestions.map((s) => s.after)).toEqual(['Built a shift-swap app that about 40 people used.']);
    expect(out.refused.map((r) => r.words + JSON.stringify(r.issues)).filter((r) => !r.includes('React'))).toEqual([]);
  });
  it('understands a reply that names the line by its words', async () => {
    const out = await writeMain({ engine: engine({ lines: [row('Made an app for shift swaps', 'Built a shift-swap app that about 40 people used.')] }) }, LINES, FACTS, new Set(['b0']), fits, '');
    expect(out.suggestions.map((s) => s.line)).toEqual(['b0']);
  });
  it('drops a hyphen the page’s font doesn’t have', async () => {
    const plain: Fits = (_, words) => Promise.resolve(words.includes('-') ? 'letters' : true);
    const out = await writeMain({ engine: engine({ lines: [row('b0', 'Built a shift-swap app that about 40 people used.')] }) }, LINES, FACTS, new Set(['b0']), plain, '');
    expect(out.suggestions[0]?.after).toBe('Built a shift swap app that about 40 people used.');
  });
  it('treats an empty wording as no wording', async () => {
    const out = await writeMain({ engine: engine({ lines: [row('b0', 'Built a shift-swap app that about 40 people used.', '', { other: ' ' })] }) }, LINES, FACTS, new Set(['b0']), fits, '');
    expect(out.suggestions).toHaveLength(1); expect(out.refused).toEqual([]);
  });
  it('gives the space on the page to one line at a time', async () => {
    // The page has room for only one of the two to grow.
    const seen: string[][] = [], one: Fits = (id, words, others) => { const grown = [...(others ?? [])].filter(([k, w]) => k !== id && w.length > 60).map(([k]) => k); seen.push(grown); return Promise.resolve(words.length > 60 && grown.length ? 'page' : true); };
    const facts: Fact[] = [...FACTS, { id: 'a9', text: 'i wrote scripts that clean the data before every test', source: 'answer', line: 'b1', topic: 'own' }];
    const out = await writeMain({ engine: engine({ lines: [row('b0', 'Built a shift-swap app that about 40 people on the dining team used.', undefined, { facts: ['a1'] }), row('b1', 'Wrote Python scripts that clean the robot’s sensor data before every test.', undefined, { facts: ['a9'] })] }) }, LINES, facts, new Set(['b0', 'b1']), one, 'software');
    expect(out.suggestions).toHaveLength(1);
    expect(out.refused.some((r) => r.issues === 'page')).toBe(true);
    expect(seen.at(-1)).toHaveLength(1);
  });
  it('says what was wrong and takes a better second try', async () => {
    const calls: AskOptions[] = [], bad = { lines: [row('b0', 'Built a React shift-swap app that about 40 people used.')] }, good = { lines: [row('b0', 'Built a shift-swap app that about 40 people used.')] };
    const e: Engine = { ...engine(bad), ask: <T,>(o: AskOptions): Promise<T> => { calls.push(o); return o.system === CHECK_SYSTEM ? engine(bad).ask<T>(o) : Promise.resolve((o.system === AGAIN_SYSTEM ? good : bad) as T); } };
    const out = await writeMain({ engine: e }, LINES, FACTS, new Set(['b0']), fits, '');
    expect(calls.find((c) => c.system === AGAIN_SYSTEM)!.input).toContain('React is not in the facts');
    expect(out.suggestions[0]!.after).toBe('Built a shift-swap app that about 40 people used.');
  });
  it('shows the wording the checker likes best', async () => {
    const reply = { lines: [row('b0', 'Built a shift-swap app that about 40 people used.', undefined, { other: 'Built an app that about 40 people used to swap shifts.' })] };
    const e: Engine = { ...engine(reply), ask: <T,>(o: AskOptions): Promise<T> => Promise.resolve((o.system === CHECK_SYSTEM ? { items: [{ id: 'i0', ok: true, claim: '', better: true }, { id: 'i1', ok: true, claim: '', better: true }], best: [{ line: 'b0', id: 'i1' }] } : reply) as T) };
    expect((await writeMain({ engine: e }, LINES, FACTS, new Set(['b0']), fits, '')).suggestions[0]!.after).toBe('Built an app that about 40 people used to swap shifts.');
  });
  it('drops what the second check fails, or forgets to answer', async () => {
    const reply = { lines: [row('b0', 'Built a shift-swap app that about 40 people used.')] };
    expect((await writeMain({ engine: engine(reply, () => false) }, LINES, FACTS, new Set(['b0']), fits, '')).suggestions).toEqual([]);
    const silent: Engine = { ...engine(reply), ask: <T,>(o: AskOptions): Promise<T> => Promise.resolve((o.system === CHECK_SYSTEM ? { items: [] } : reply) as T) };
    expect((await writeMain({ engine: silent }, LINES, FACTS, new Set(['b0']), fits, '')).suggestions).toEqual([]);
  });
  it('ignores lines it was not asked to change, and lines that do not exist', async () => {
    const out = await writeMain({ engine: engine({ lines: [row('b2', 'Built things.'), row('zz', 'Built things.')] }) }, LINES, FACTS, new Set(['b0']), fits, '');
    expect(out).toEqual({ suggestions: [], refused: [] });
  });
  it('makes no call when there is nothing to do', async () => {
    const e = engine({ lines: [] });
    await writeMain({ engine: e }, LINES, FACTS, new Set(), fits, '');
    expect(e.calls).toHaveLength(0);
  });
  it('survives a reply that is the wrong shape', async () => {
    for (const bad of [{}, { lines: null }, { lines: [null, 3, { line: 5 }] }, { lines: [{ line: 'b0', action: 'rewrite' }] }]) {
      expect((await writeMain({ engine: engine(bad) }, LINES, FACTS, new Set(['b0']), fits, '')).suggestions).toEqual([]);
    }
  });
});

describe('sorting lines', () => {
  it('never touches a strong line, and replaces a poor question', async () => {
    const e = engine({ lines: [{ line: 'b0', call: 'ask', topic: 'result', question: 'What metrics show the impact?', options: [] }, { line: 'b1', call: 'ask', topic: 'own', question: 'Which scripts did you write yourself?', options: [] }, { line: 'b2', call: 'ask', topic: 'size', question: 'How many builds?', options: [] }] });
    const out = await sortLines({ engine: e }, LINES, []);
    expect(out.calls['b2']).toBe('good');
    expect(out.questions.map((q) => q.ask).sort()).toEqual(['What happened after? Did people use it, and about how many?', 'Which scripts did you write yourself?']);
    expect(e.calls[0]!.system).toBe(SETUP_SYSTEM);
  });
  it('does not ask again about a line already answered', async () => {
    const out = await sortLines({ engine: engine({ lines: [{ line: 'b0', call: 'ask', topic: 'size', question: 'How big was it?', options: [] }] }) }, LINES, FACTS);
    expect(out.calls['b0']).toBe('reword');
  });
});

describe('for one job', () => {
  const job = { title: 'Software Intern', company: 'Acme', text: 'You will write unit tests in Python.' };
  it('does not claim a skill the person said nothing about', async () => {
    const out = await tailor({ engine: engine({ lines: [row('b1', 'Worked on Python and Kubernetes scripts for the robot’s sensor data.', undefined, { reason: 'surface', for: 'Kubernetes' })] }) }, LINES, new Map(LINES.map((l) => [l.id, l.text])), FACTS, job, [], fits, '');
    expect(out.suggestions).toEqual([]);
    expect(out.refused[0]!.issues).toContainEqual({ kind: 'tool', what: 'Kubernetes' });
  });
  it('measures honesty against the original, not the last rewrite', async () => {
    const now = new Map([['b0', 'Built a shift-swap app that about 40 people used.']]);
    const out = await tailor({ engine: engine({ lines: [row('b0', 'Built a shift-swap app that 40 people used every week.', undefined, { reason: 'sharpen', for: '' })] }) }, LINES, now, FACTS, job, [], fits, '');
    expect(out.suggestions).toEqual([]);
  });
});

it('takes what someone types as something they said', async () => {
  const e = engine({ lines: [row('b0', 'Built a shift-swap app in React that about 40 people used.')] });
  const out = await fixLine({ engine: e }, LINES[0]!, LINES[0]!.text, 'say it was in React', FACTS, fits);
  expect(out.suggestions[0]).toMatchObject({ after: 'Built a shift-swap app in React that about 40 people used.', reason: 'wish' });
});

describe('reading what Claude Code prints', () => {
  const kind = (out: string, ok = true, err = ''): string => { try { readReply({ ok, out, err }); return 'fine'; } catch (e) { return (e as EngineError).kind; } };
  it.each([
    [JSON.stringify({ is_error: false, structured_output: { lines: [] } }), true, '', 'fine'],
    [JSON.stringify({ is_error: false, result: 'I cannot help' }), true, '', 'reply'],
    [JSON.stringify({ is_error: true, subtype: 'success', result: 'Claude AI usage limit reached' }), true, '', 'limit'],
    [JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }), false, '', 'signed-out'],
    ['', false, 'fetch failed: ENOTFOUND api.anthropic.com', 'offline'],
    ['not json', false, '', 'unknown'],
  ])('%s', (out, ok, err, expected) => expect(kind(out, ok, err)).toBe(expected));
});

describe('a whole job at once', () => {
  const at = (id: string, text: string): ResumeLine => ({ ...LINES[0]!, id, kind: 'bullet', text, entry: 'Drone Club', entryIndex: 0, current: false });
  const drone = judgeResume([at('d0', 'Designed and 3D printed parts for a competition quadcopter'), at('d1', 'Participated in weekly build meetings with the team')]);
  const said: Fact[] = [{ id: 'a1', text: 'Redesigned a part that kept breaking: motor arms, thicker root.', source: 'answer', line: 'd1', topic: 'own' }];
  const reply = (d0: string, d1: string): object => ({ lines: [{ line: 'd0', words: d0 }, { line: 'd1', words: d1 }].map((l) => ({ ...l, action: 'rewrite', point: '', other: '', safer: '', facts: [], gap: '' })) });
  const run = async (r: object, work = ['d0', 'd1']): Promise<string[]> => { const out = await writeMain({ engine: engine(r) }, drone, said, new Set(work), fits, ''); return drone.map((l) => out.suggestions.find((s) => s.line === l.id)?.after ?? l.text); };
  it('puts what was said about one line on another, even when the old one looked fine', async () => {
    const best = 'Redesigned motor arms that kept breaking on the competition quadcopter, giving them a thicker root', rest = 'Designed and 3D printed other parts with the team';
    expect(await run(reply(best, rest))).toEqual([best, rest]);
  });
  it('never tells the same thing twice', async () => {
    const twice = 'Redesigned motor arms that kept breaking, with a thicker root';
    expect((await run(reply(twice, `${twice} than before`))).filter((t) => /motor arms/.test(t))).toHaveLength(1);
  });
  it('still refuses what nobody said', async () => {
    expect(await run(reply('Cut motor arm failures by 80% for the competition quadcopter', 'Led the team’s weekly build meetings'))).toEqual(drone.map((l) => l.text));
  });
});

it('for a job, opens the line with what the job wants', async () => {
  const lines = judgeResume([{ ...LINES[0]!, id: 'k0', text: 'Designed a line following robot with an Arduino and a custom PCB in KiCad.' }]);
  const reply = { lines: [{ line: 'k0', action: 'rewrite', point: '', words: 'Designed a line-following robot with an Arduino and a custom PCB in KiCad.', other: 'Designed a custom PCB in KiCad for a line-following Arduino robot.', safer: '', facts: ['k0'], reason: 'surface', for: 'KiCad' }] };
  const out = await tailor({ engine: engine(reply) }, lines, new Map(), [], { title: 'PCB Intern', company: 'Junction', text: 'PCB layout in KiCad' }, [{ names: ['KiCad'], need: 'required', from: '', met: true, lines: ['k0'] }], fits, '');
  expect(out.suggestions[0]?.after).toBe('Designed a custom PCB in KiCad for a line-following Arduino robot.');
});

it('asks for one job only what can be tapped, about a line that exists, and names the need only in the posting’s words', async () => {
  const picks = ['Ran a test after every change', 'Wrote each test down', 'Found a fault before a demo'].map((text) => ({ text, more: '' }));
  const reply = { cards: [{ line: 'b1', need: 'test procedures', hint: '', picks }, { line: 'b1', need: 'test procedures', hint: '', picks }, { line: 'nope', need: '', hint: '', picks }, { line: 'b0', need: 'made up', hint: '', picks }, { line: 'b2', need: '', hint: '', picks: picks.slice(0, 2) }] };
  const out = await askForJob({ engine: engine(reply) }, LINES, new Map(), [], { title: 'Test Intern', company: 'Ridgeline', text: 'Write test procedures for robots' });
  expect(out.map((q) => [q.line, q.ask])).toEqual([['b1', 'They want test procedures. What’s true here?'], ['b0', 'What’s true here?']]);
});

describe('a story with no job or project to sit under', () => {
  const said: Fact = { id: 'k', text: 'Has used SQL. In a class: library app, wrote most of the queries for our group', source: 'answer', question: 'Where did you use SQL?', topic: 'skill' };
  const asks = [{ names: ['SQL'], need: 'required' as const, from: 'SQL', lines: [], met: true }], job = { title: 'Data Intern', company: 'Ridgeline', text: 'SQL queries' };
  const run = (entry: object, fits: Fits = () => Promise.resolve(true)): ReturnType<typeof tailor> => tailor({ engine: { id: 'claude-code', state: () => Promise.resolve('ready'), ask: (o: { system: string; input: string }) => Promise.resolve((o.system === NEW_SYSTEM ? { entries: [{ story: 'k-0', keep: true, safer: '', facts: ['k'], ...entry }] }
    : o.system === CHECK_SYSTEM ? { items: [...o.input.matchAll(/"id": "(i\d+)"/g)].map((m) => ({ id: m[1], ok: true, claim: '', better: true })), best: [] } : { lines: [] }) as never) } as unknown as Engine }, LINES, new Map(), [said], job, asks, fits, 'software', 'b2');
  const good = { title: 'Library App (class project)', words: 'Wrote most of the SQL queries for a group’s library app' };
  it('gets a small project of its own, after the last one', async () => {
    const [s] = (await run(good)).suggestions;
    expect(s).toMatchObject({ line: 'b2', reason: 'added', for: 'SQL' });
    expect(s!.after.split('\n').slice(-2)).toEqual(['Library App (class project):', expect.stringMatching(/^Wrote most of the SQL queries/)]);
  });
  it('is left out when its name or its line claims more than was said, or the page is full', async () => {
    expect((await run({ ...good, title: 'Production Platform' })).suggestions).toEqual([]);
    expect((await run({ ...good, words: 'Wrote SQL queries that served 400 users for a group’s library app' })).suggestions).toEqual([]);
    expect((await run(good, (_, w) => Promise.resolve(w.includes('\n') ? 'page' : true))).suggestions).toEqual([]);
  });
});

describe('what was told and reached no line', () => {
  const facts: Fact[] = [{ id: 'a1', text: 'Wrote a checklist for closing the kitchen: people kept forgetting steps, managers still use it.', source: 'answer', line: 'b0', topic: 'own' }];
  const run = (bullets: object[], fits: Fits = () => Promise.resolve(true)): ReturnType<typeof tailor> => tailor({ engine: { id: 'claude-code', state: () => Promise.resolve('ready'), ask: (o: { system: string; input: string }) => Promise.resolve((o.system === MORE_SYSTEM ? { bullets } : o.system === CHECK_SYSTEM ? { items: [...o.input.matchAll(/"id": "(i\d+)"/g)].map((m) => ({ id: m[1], ok: true, claim: '', better: true })), best: [] } : { lines: [] }) as never) } as unknown as Engine }, LINES, new Map(), facts, { title: 'Intern', company: 'Ridgeline', text: 'documentation' }, [], fits, 'software');
  const b = { line: 'b0', worth: 3, words: 'Wrote a checklist for closing the kitchen that managers still use', safer: '', facts: ['a1'] };
  it('gets a bullet of its own', async () => { expect((await run([b])).suggestions).toMatchObject([{ line: 'b0', reason: 'added', after: expect.stringMatching(/shift swaps\.\nWrote a checklist/) }]); });
  it('stays off when it is filler, invented, or has no room', async () => {
    expect((await run([{ ...b, worth: 1 }])).suggestions).toEqual([]);
    expect((await run([{ ...b, words: 'Wrote a checklist that 14 managers still use' }])).suggestions).toEqual([]);
    expect((await run([b], (_, w) => Promise.resolve(w.includes('\n') ? 'page' : true))).suggestions).toEqual([]);
  });
  it('takes the place of a plain duty when the page is full', async () => {
    const full: Fits = (_, w) => Promise.resolve(w.includes('\n') ? 'page' : true), duty = judgeResume([line('b0', 'Made an app for shift swaps.'), line('b1', 'Helped with tasks')]);
    const engine = { id: 'claude-code', state: () => Promise.resolve('ready'), ask: (o: { system: string; input: string }) => Promise.resolve((o.system === MORE_SYSTEM ? { bullets: [b] } : o.system === CHECK_SYSTEM ? { items: [...o.input.matchAll(/"id": "(i\d+)"/g)].map((m) => ({ id: m[1], ok: true, claim: '', better: true })), best: [] } : { lines: [] }) as never) } as unknown as Engine;
    const out = await tailor({ engine }, duty, new Map(), facts, { title: 'Intern', company: 'Ridgeline', text: 'documentation' }, [], full, 'software');
    expect(out.suggestions).toMatchObject([{ line: 'b1', after: expect.stringMatching(/^Wrote a checklist/) }]);
  });
});
