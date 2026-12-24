import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import type { Database } from '@/db/types';
import type { AskOptions, EngineState } from '@/studio/engine';
import { CHECK_SYSTEM, SETUP_SYSTEM } from '@/studio/prompts';
import { openResume } from '@/studio/pdf/resume-pdf';
import { currentResume, getAnswers, getFile, getVersion, listVersions, MAIN, wordsOf, type Edit } from '@/studio/store';
import { makePdf } from '@/studio/testing/make-pdf';
import { STUDENTS } from '@/studio/testing/students';

const state = vi.hoisted(() => ({ db: null as unknown, engine: 'ready' as string, saved: [] as { name: string; bytes: Uint8Array }[], calls: 0 }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: state.db }) }));
vi.mock('@/components/Toast', () => { const toast = vi.fn(); return { useToast: () => ({ toast }) }; });
vi.mock('./save-pdf', async (load) => ({ ...await load<object>(), savePdf: async (name: string, bytes: Uint8Array) => { state.saved.push({ name, bytes }); return name; } }));
// jsdom has no canvas: the pages are blank here, everything else is real.
vi.mock('@/studio/pdf/draw', () => ({ shrink: (c: HTMLCanvasElement) => c.cloneNode(), drawPdf: async () => [{ canvas: document.createElement('canvas'), width: 612, height: 792 }] }));
vi.mock('@/studio/engine', async (load) => {
  const real = await load<typeof import('@/studio/engine')>();
  const ask = async ({ system, input }: AskOptions): Promise<unknown> => {
    state.calls++;
    const data = JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(input)![1]!) as { lines?: { line: string; text: string; first_look: string; facts: { id: string }[] }[]; items?: { id: string }[] };
    if (system === CHECK_SYSTEM) return { items: data.items!.map((i) => ({ id: i.id, ok: true, claim: '' })) };
    if (system === SETUP_SYSTEM) return { lines: data.lines!.map((l) => ({ line: l.line, call: l.first_look, topic: 'none', question: '', options: [] })) };
    return { lines: data.lines!.map((l) => ({ line: l.line, action: 'rewrite', words: /shift swaps/.test(l.text) ? 'Built a shift-swap app that about 40 people used.' : l.text, safer: '', facts: l.facts.map((f) => f.id), reason: 'sharpen' })) };
  };
  return { ...real, claudeCode: { id: 'test', state: async () => state.engine as EngineState, ask } };
});

// Each of these walks a whole visit, which takes a few seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });
const { StudioView } = await import('./StudioView');
const { reviewMarks } = await import('./Review');
let db: Database;
const open = (at = '/studio'): ReturnType<typeof render> => render(<MemoryRouter initialEntries={[at]}><StudioView /></MemoryRouter>);
const tap = async (name: string | RegExp): Promise<void> => { const b = await screen.findByRole('button', { name }, { timeout: 10_000 }); await act(async () => { fireEvent.click(b); }); };
const give = async (bytes: Uint8Array, name = 'Resume.pdf'): Promise<void> => {
  const file = new File([bytes.slice()], name, { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  fireEvent.change(await screen.findByLabelText('Resume PDF'), { target: { files: [file] } });
};
const resume = STUDENTS.find((s) => s.id === 'sw-decent')!.resume;

beforeEach(async () => {
  localStorage.clear(); localStorage.setItem('nightjar_reduce_motion', 'true');
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => undefined, removeEventListener: () => undefined }));
  db = await NightjarDB.createInMemory(); Object.assign(state, { db, engine: 'ready', saved: [], calls: 0 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('goes from a dropped PDF to an improved one, asking only what it needs', async () => {
  open(); await give(await makePdf(resume, 'times'));
  await screen.findByText('2 lines could be stronger', {}, { timeout: 10_000 });
  await tap('Next');
  await screen.findByText(/about how many/);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'about 40 people used it' } });
  await tap('Next');
  await screen.findByText('Which part of this did you do yourself?');
  await tap('Skip');
  await screen.findByText('Adds the number you gave', {}, { timeout: 10_000 });
  expect(screen.getByText('about 40 people used it')).toBeTruthy();
  await tap('Keep');
  await screen.findByText('1 line improved', {}, { timeout: 10_000 });
  await tap('Save PDF');
  await waitFor(() => expect(state.saved).toHaveLength(1));
  expect(state.saved[0]!.name).toBe('Maya Torres Resume.pdf');
  const out = await openResume(state.saved[0]!.bytes);
  expect(out.lines.map((l) => l.text)).toContain('Built a shift-swap app that about 40 people used.');
  // The original is still what was dropped in, and the skipped question isn't a fact.
  const saved = (await currentResume(db))!;
  expect((await openResume((await getFile(db, saved.fileId))!)).lines.map((l) => l.text)).toContain('Made an app for shift swaps.');
  await waitFor(async () => expect((await currentResume(db))!.setup.step).toBe('done'));
  expect(wordsOf((await getVersion(db, saved.id, MAIN))!.edits).size).toBe(1);
  expect((await getAnswers(db)).map((a) => a.stance).sort()).toEqual(['have', 'skip']);
  expect(state.calls).toBe(3);
});

it('still asks and saves answers without Claude, then waits for it', async () => {
  state.engine = 'missing';
  open(); await give(await makePdf(resume, 'times'));
  await screen.findByText('2 lines could be stronger', {}, { timeout: 10_000 });
  await tap('Next'); await tap('Skip'); await tap('Skip');
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  await tap('Check'); await screen.findByText('Not found yet.');
  await tap('Later');
  await screen.findByRole('heading', { name: 'Maya Torres' });
  expect(state.calls).toBe(0);
  state.engine = 'ready';
  await tap('Next');
  await screen.findByText('Your resume stays as it was', {}, { timeout: 10_000 });
});

it('says plainly what is wrong with a file it can’t use', async () => {
  open(); await give(new TextEncoder().encode('hello, not a pdf'), 'notes.txt');
  await screen.findByText(/That isn’t a PDF/);
  expect(await currentResume(db)).toBeNull();
});

it('tailors for a job: asks about the gap, takes no for an answer, and keeps the file that was saved', async () => {
  const description = `Requirements\n- Experience with C++ or ROS\n- Python\n- Experience with Docker\n- Experience with Kubernetes\n${'We build robots that work underwater and look after them. '.repeat(5)}`;
  await db.run('INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at) VALUES (?, ?, ?, ?, ?)', ['job1', JSON.stringify({ id: 'job1', company: 'Northwind', title: 'Robotics Intern', url: 'https://example.com' }), description, '2026-12-01', '2026-12-01']);
  const first = open(); await give(await makePdf(resume, 'times'));
  await screen.findByText('2 lines could be stronger', {}, { timeout: 10_000 });
  first.unmount();
  open('/studio?job=job1');
  await screen.findByText('This job asks for Docker. Have you worked with it?', {}, { timeout: 10_000 });
  await tap('Yes');
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'containers for lab scripts' } });
  await tap('Next');
  await screen.findByText('This job asks for Kubernetes. Have you worked with it?');
  await tap('No');
  for (let i = 0; i < 6; i++) {
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep' }) ?? screen.queryByRole('button', { name: 'Save PDF' })).toBeTruthy(), { timeout: 10_000 });
    const keep = screen.queryByRole('button', { name: 'Keep' });
    if (!keep) break;
    await act(async () => { fireEvent.click(keep); });
  }
  await tap('Save PDF');
  await waitFor(() => expect(state.saved).toHaveLength(1));
  const words = (await openResume(state.saved[0]!.bytes)).text;
  expect(state.saved[0]!.name).toBe('Maya Torres Resume - Northwind.pdf');
  expect(words).toContain('Docker'); expect(words).not.toContain('Kubernetes');
  expect(screen.getByText(/ask for Kubernetes/)).toBeTruthy();
  const saved = (await currentResume(db))!;
  await waitFor(async () => { const v = await getVersion(db, saved.id, 'job1'); expect(v?.fileId).toBeTruthy(); expect(await getFile(db, v!.fileId!)).toEqual(state.saved[0]!.bytes); });
  // However many decisions there were, the job has one saved resume, with nothing left open.
  const mine = (await listVersions(db)).filter((v) => v.postingId === 'job1');
  expect(mine).toHaveLength(1);
  expect(mine[0]!.edits.every((e) => e.state !== 'open')).toBe(true);
});

it('says on the page itself which lines are done and which are still to come', () => {
  const edit = (line: string, state: Edit['state']): Edit => ({ line, before: 'a', after: 'b', facts: [], reason: 'sharpen', by: 'claude', state });
  const edits = [edit('a', 'kept'), edit('b', 'reverted'), edit('c', 'open'), edit('d', 'open')];
  expect([...reviewMarks(edits, 2, false)]).toEqual([['a', 'kept'], ['d', 'wait']]);
  expect([...reviewMarks(edits, 4, true)]).toEqual([['a', 'kept'], ['c', 'wait'], ['d', 'wait']]);
});
