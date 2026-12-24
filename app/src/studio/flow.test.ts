import { describe, expect, it } from 'vitest';
import { EngineError, readReply, type AskOptions, type Engine } from './engine';
import { fixLine, sortLines, tailor, writeMain, type Fits } from './flow';
import { judgeResume } from './judge';
import { CHECK_SYSTEM, SETUP_SYSTEM } from './prompts';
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
    expect(out.suggestions[0]!.after).toBe('Built a shift-swap app that about 40 people used.');
    expect(out.refused).toHaveLength(1);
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
