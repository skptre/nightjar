import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import type { Database } from '@/db/types';
import type { AskOptions, EngineState } from '@/studio/engine';
import { CHECK_SYSTEM, FITTING_SYSTEM, LETTER_CHECK_SYSTEM, LETTER_SYSTEM, REWRITE_SYSTEM } from '@/studio/prompts';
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
    if (system === LETTER_CHECK_SYSTEM) return { items: (data as unknown as { sentences: { id: string }[] }).sentences.map((s) => ({ id: s.id, ok: true, claim: '' })) };
    if (system === LETTER_SYSTEM) { const l = data as unknown as { reason: string; hardest_part: string }; return { paragraphs: [{ part: 'open', text: 'I built an app for shift swaps.' }, { part: 'story', text: l.hardest_part }, { part: 'why', text: l.reason }] }; }
    if (system === CHECK_SYSTEM) return { items: data.items!.map((i) => ({ id: i.id, ok: true, claim: '', better: true })) };
    type Jobs = { jobs: { id: string; true: { id: string; text: string }[]; bullets: { id: string; text: string }[] }[] };
    const w = data as unknown as Jobs, swap = /shift swap/;
    // Everything told about the app in its own line, as Claude would.
    if (system === REWRITE_SYSTEM) { const r = data as unknown as { jobs: { bullets: { id: string; text: string; told?: string[] }[]; told?: { id: string; text: string }[] }[] }; return { more: [], lines: r.jobs.flatMap((j) => j.bullets.map((b) => { const all = [...(b.told ?? []), ...(j.told ?? []).map((t) => t.text)].join(' '), mine = swap.test(b.text) && all; return { id: b.id, text: mine ? (/about 40/.test(all) ? 'Built a shift swap app that about 40 people used' : 'Built a shift swap app still used by the crew') : b.text, used: mine ? (j.told ?? []).map((t) => t.id) : [] }; })) }; }
    if (system === FITTING_SYSTEM) return { fit: w.jobs.flatMap((j) => j.bullets.map((b) => ({ id: b.id, worth: swap.test(b.text) ? 3 : 0 }))), reword: [], add: [], stories: [] };
    const jobs = (data as unknown as { jobs?: { lines: { line: string; text: string }[]; facts: { id: string; about: string }[] }[] }).jobs;
    const rows = data.lines ?? jobs!.flatMap((j) => j.lines.map((l) => ({ ...l, first_look: '', facts: j.facts.filter((f) => f.about === l.line) })));
    return { lines: rows.map((l) => ({ line: l.line, action: 'rewrite', words: /shift swaps/.test(l.text) ? `Built a shift-swap app that about 40 people used${l.facts.length > 1 ? ' at a dining hall' : ''}.` : l.text, safer: '', gap: /shift swaps/.test(l.text) && l.facts.length < 2 ? 'what kind of place it was, how many work there' : '', facts: l.facts.map((f) => f.id), reason: 'sharpen' })) };
  };
  return { ...real, claudeCode: { id: 'test', state: async () => state.engine as EngineState, ask } };
});

// Each of these walks a whole visit, which takes a few seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });
const { StudioView } = await import('./StudioView');
const { reviewMarks } = await import('./Review');
let db: Database;
const open = (at = '/studio', from?: string): ReturnType<typeof render> => { const [pathname, search = ''] = at.split('?'); return render(<MemoryRouter initialEntries={[{ pathname: pathname!, search: search && `?${search}`, state: from ? { from } : null }]}><Routes>
  <Route path="/studio" element={<StudioView />} /><Route path="*" element={<p>The jobs list</p>} /></Routes></MemoryRouter>); };
const tap = async (name: string | RegExp): Promise<void> => { const b = await screen.findByRole('button', { name }, { timeout: 10_000 }); await act(async () => { fireEvent.click(b); }); };
const give = async (bytes: Uint8Array, name = 'Resume.pdf'): Promise<void> => {
  const file = new File([bytes.slice()], name, { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  fireEvent.change(await screen.findByLabelText('Resume PDF'), { target: { files: [file] } });
};
const PLACE = /^Student Developer/;
const resume = STUDENTS.find((s) => s.id === 'sw-decent')!.resume;

/** The one screen: tap it, tap where, say it. */
const remember = async (thing: string, where: string | RegExp, said: string): Promise<void> => {
  await tap(thing); await tap(where);
  fireEvent.change(screen.getByPlaceholderText('What was it, and what came of it?'), { target: { value: said } });
};

beforeEach(async () => {
  localStorage.clear(); localStorage.setItem('nightjar_reduce_motion', 'true');
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => undefined, removeEventListener: () => undefined }));
  db = await NightjarDB.createInMemory(); Object.assign(state, { db, engine: 'ready', saved: [], calls: 0 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('rewrites first, then asks only a few things, and adds what was said', async () => {
  open(); await give(await makePdf(resume, 'times'));
  // Nothing is asked before the rewrite; the few questions come after it.
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  expect(state.calls).toBe(1);
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  // The things people forget wait behind one button.
  await tap('Something else');
  // A tap alone says too little, so there is nothing to send yet.
  await tap('Taught or trained someone'); await tap('Somewhere else');
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  await tap('Taught or trained someone');
  await remember('Made something other people used', PLACE, 'shift swap app, about 40 people used it');
  await tap('Next');
  // The change waits for a yes. After that a click on the line shows where it came from, and puts it back.
  await screen.findByText('Adds the number you gave', {}, { timeout: 10_000 });
  expect(wordsOf((await getVersion(db, (await currentResume(db))!.id, MAIN))!.edits).size).toBe(0);
  await tap('Keep');
  await screen.findByText('1 line improved', {}, { timeout: 10_000 });
  const line = async (): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /shift/ })); }); };
  await line();
  await screen.findByText('Adds the number you gave');
  expect(document.querySelector('.st-src')?.textContent).toContain('Made an app for shift swaps.'); expect(screen.getByText('shift swap app, about 40 people used it')).toBeTruthy();
  await tap('Revert');
  await screen.findByText('Your resume stays as it was', {}, { timeout: 10_000 });
  await line(); await tap('Redo');
  await screen.findByText('1 line improved', {}, { timeout: 10_000 });
  await tap('Done');
  await tap('Save PDF');
  await waitFor(() => expect(state.saved).toHaveLength(1));
  expect(state.saved[0]!.name).toBe('Maya Torres Resume.pdf');
  const out = await openResume(state.saved[0]!.bytes);
  expect(out.lines.map((l) => l.text)).toContain('Built a shift swap app that about 40 people used.');
  // The original is still what was dropped in, and nothing was kept but what was told.
  const saved = (await currentResume(db))!;
  expect((await openResume((await getFile(db, saved.fileId))!)).lines.map((l) => l.text)).toContain('Made an app for shift swaps.');
  await waitFor(async () => expect((await currentResume(db))!.setup.step).toBe('done'));
  expect(wordsOf((await getVersion(db, saved.id, MAIN))!.edits).size).toBe(1);
  expect((await getAnswers(db)).map((a) => a.stance).sort()).toEqual(['have']);
  // One call for the whole resume, and one small one for what they added. Coming back later costs nothing.
  expect(state.calls).toBe(2); expect((await currentResume(db))!.setup.bank?.bullets).toHaveLength(1);
  expect((await currentResume(db))!.setup.asked).toBe(true);
});

it('waits for Claude before rewriting, then asks', async () => {
  state.engine = 'missing';
  open(); await give(await makePdf(resume, 'times'));
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  await tap('Check'); await screen.findByText('Not found yet.');
  await tap('Later');
  await screen.findByRole('heading', { name: 'Maya Torres' });
  expect(state.calls).toBe(0);
  state.engine = 'ready';
  await tap('Next');
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  // Nothing to add: skipped, and it doesn't come back.
  await tap('Skip');
  await screen.findByText('Your resume stays as it was', {}, { timeout: 10_000 });
  expect(state.calls).toBe(1);
  await waitFor(async () => expect((await currentResume(db))!.setup.asked).toBe(true));
});

it('keeps answers given while Claude was away, and adds them when it is back', async () => {
  open(); await give(await makePdf(resume, 'times'));
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  await tap('Something else');
  await remember('Made something other people used', PLACE, 'shift swap app, about 40 people used it');
  state.engine = 'missing';
  await tap('Next');
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  await tap('Later');
  await screen.findByRole('heading', { name: 'Maya Torres' });
  expect(state.calls).toBe(1);
  // Back with Claude: the answer is worked in with the small call, not a whole rewrite.
  state.engine = 'ready';
  await tap(/^(Next|Edit)$/);
  await screen.findByText('Adds the number you gave', {}, { timeout: 10_000 });
  expect(state.calls).toBe(2);
});

it('puts the same changes into the LaTeX file the PDF came from', async () => {
  const items = resume.sections.flatMap((x) => [...(x.entries ?? []).flatMap((e) => e.bullets), ...(x.lists ?? [])]);
  const tex = `\\documentclass{article}\n\\begin{document}\n${items.map((t) => `\\item ${t.replace(/([%&$#_])/g, '\\$1')}`).join('\n')}\n\\end{document}\n`;
  const add = async (text: string, name: string): Promise<void> => {
    const bytes = new TextEncoder().encode(text), file = new File([bytes], name);
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
    await act(async () => { fireEvent.change(screen.getByLabelText('Word or LaTeX file'), { target: { files: [file] } }); });
  };
  open(); await give(new TextEncoder().encode(tex), 'resume.tex');
  await screen.findByText(/Add the PDF first/);
  await give(await makePdf(resume, 'times'));
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  // Said under the line itself this time.
  await tap('Made an app for shift swaps.');
  fireEvent.change(await screen.findByLabelText('Made an app for shift swaps.'), { target: { value: 'about 40 people used it' } });
  await tap('Next'); await tap('Keep');
  await screen.findByText('1 line improved', {}, { timeout: 10_000 });
  await tap('Done');
  await screen.findByRole('heading', { name: 'Word or LaTeX' });
  expect(screen.queryByRole('button', { name: 'Save LaTeX' })).toBeNull();
  await add('\\begin{document}Another resume entirely.\\end{document}', 'other.tex');
  expect(screen.queryByRole('button', { name: 'Save LaTeX' })).toBeNull();
  await add(tex, 'resume.tex');
  const made: Blob[] = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { made.push(b); return 'blob:x'; }, revokeObjectURL: () => undefined }));
  await tap('Save LaTeX');
  await waitFor(() => expect(made).toHaveLength(1));
  const text = await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsText(made[0]!); });
  expect(text).toBe(tex.replace('Made an app for shift swaps.', 'Built a shift swap app that about 40 people used.'));
});

it('says plainly what is wrong with a file it can’t use', async () => {
  open(); await give(new TextEncoder().encode('hello, not a pdf'), 'notes.txt');
  await screen.findByText(/That isn’t a PDF/);
  expect(await currentResume(db)).toBeNull();
});

it('tailors for a job: asks about the gap, takes no for an answer, and keeps the file that was saved', async () => {
  const description = `Requirements\n- Experience with C++ or ROS\n- Python\n- Experience with Docker\n- Experience with Kubernetes\n${'We build robots that work underwater and look after them. '.repeat(5)}`;
  await db.run('INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at) VALUES (?, ?, ?, ?, ?)', ['job1', JSON.stringify({ id: 'job1', company: 'Northwind', title: 'Robotics Intern', url: 'https://example.com' }), description, '2026-12-01', '2026-12-01']);
  // Added but never rewritten: Claude wasn't there yet.
  state.engine = 'missing';
  const first = open(); await give(await makePdf(resume, 'times'));
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  first.unmount(); state.engine = 'ready';
  // Straight to a job without the main resume: the one screen comes here instead.
  const visit = open('/studio?job=job1', '/jobs');
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  await remember('Made something other people used', PLACE, 'shift swap app, still used by the crew');
  await tap('Next');
  await screen.findByText('Which of these have you used?', {}, { timeout: 10_000 });
  await tap('Docker');
  fireEvent.change(await screen.findByLabelText('Docker: where?'), { target: { value: 'containers for lab scripts' } });
  await tap('Next');
  await screen.findByRole('button', { name: 'Keep' }, { timeout: 10_000 });
  while (screen.queryByRole('button', { name: 'Keep' })) { await tap('Keep'); await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); }); }
  // Applying is one tap away whether or not the PDF was saved.
  expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy();
  await tap('Save PDF');
  // One for the rewrite, which this job had to make first, and one for the job.
  expect(state.calls).toBe(2);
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

  // The cover letter: their reason, the hard part, then the page itself is the text box.
  await tap('Cover letter');
  await screen.findByText(/^Why .+\?$/);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'I use their app at work.' } });
  await tap('Next');
  fireEvent.change(await screen.findByLabelText('What was the hardest part of this?'), { target: { value: 'Two people could take the same shift.' } });
  await tap('Next');
  const page = await screen.findByLabelText('Cover letter', {}, { timeout: 10_000 });
  expect((page as HTMLTextAreaElement).value).toBe('I built an app for shift swaps.\n\nTwo people could take the same shift.\n\nI use their app at work.');
  fireEvent.change(page, { target: { value: 'My own words.' } });
  // Leaving at once must not lose what was just typed.
  await tap('Resume');
  await screen.findByRole('button', { name: 'Cover letter' }, { timeout: 10_000 });
  await waitFor(async () => expect((await getVersion(db, mine[0]!.resumeId, 'job1'))?.letter).toEqual({ text: 'My own words.', reason: 'I use their app at work.' }));
  await tap('Cover letter');
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Cover letter')).value).toBe('My own words.');
  await tap('Save PDF');
  await waitFor(() => expect(state.saved.at(-1)!.name).toMatch(/Cover Letter - .+\.pdf$/));
  expect((await openResume(state.saved.at(-1)!.bytes)).text).toContain('My own words.');
  expect(await listVersions(db)).toHaveLength(1);

  // Finished, even after the letter: back to the list they came from.
  await tap('Done');
  await screen.findByText('The jobs list');
  visit.unmount();
  // The Studio keeps it, and says how far the application is.
  await db.run("INSERT INTO applications (posting_id, status, created_at, updated_at) VALUES ('job1', 'applied', '2026-12-02', '2026-12-02')");
  open();
  expect((await screen.findByRole('button', { name: /Robotics Intern/ }, { timeout: 10_000 })).textContent).toMatch(/Applied$/);
  expect(screen.getByRole('link', { name: 'Find jobs' }).getAttribute('href')).toBe('/jobs');
});

it('goes through a run of jobs with the keyboard alone, straight from one to the next', async () => {
  const description = `Requirements\n- Experience with C++ or ROS\n- Python\n- Experience with Docker\n- Experience with Kubernetes\n${'We build robots that work underwater and look after them. '.repeat(5)}`;
  for (const [id, title] of [['job1', 'Robotics Intern'], ['job2', 'Controls Intern'], ['job3', 'Vision Intern']] as const) {
    await db.run('INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at) VALUES (?, ?, ?, ?, ?)', [id, JSON.stringify({ id, company: 'Northwind', title, url: 'https://example.com' }), description, '2026-12-01', '2026-12-01']);
  }
  state.engine = 'missing';
  const first = open(); await give(await makePdf(resume, 'times'));
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  first.unmount(); state.engine = 'ready';
  const Back = (): ReactNode => <p>The jobs list, back from {(useLocation().state as { tailored?: string } | null)?.tailored}</p>;
  render(<MemoryRouter initialEntries={[{ pathname: '/studio', search: '?job=job1', state: { from: '/jobs', next: ['job2', 'job3'] } }]}><Routes>
    <Route path="/studio" element={<StudioView />} /><Route path="*" element={<Back />} /></Routes></MemoryRouter>);
  const key = async (k: string): Promise<void> => { await act(async () => { fireEvent.keyDown(document.body, { key: k }); }); };
  /** Every card skipped with Enter, every change kept with A or K, until the PDF can be saved. */
  const through = async (): Promise<void> => {
    await waitFor(() => expect(document.querySelector('.st-chips, .st-things') ?? screen.queryByRole('button', { name: 'Keep' })).toBeTruthy(), { timeout: 10_000 });
    for (let n = 0; n < 40 && !screen.queryByRole('button', { name: 'Save PDF' }); n++) {
      if (document.querySelector('.st-things')) await tap('Skip');
      else if (document.querySelector('.st-chips')) await key('Enter');
      else if (screen.queryByRole('button', { name: 'Keep all' })) await key('a');
      else if (screen.queryByRole('button', { name: 'Keep' })) await key('k');
      await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    }
    await screen.findByRole('button', { name: 'Save PDF' }, { timeout: 10_000 });
  };
  await screen.findByText('Did anything come of these?', {}, { timeout: 10_000 });
  // A number taps a chip, Enter sends it; with nothing tapped Enter skips.
  await tap('Skip');
  await screen.findByText('Which of these have you used?', {}, { timeout: 10_000 });
  const chip = (): Element => document.querySelector('.st-chip')!;
  await key('1');
  expect(chip().getAttribute('aria-pressed')).toBe('true');
  await key('1');
  expect(chip().getAttribute('aria-pressed')).toBe('false');
  await key('Enter');
  await waitFor(() => expect(screen.queryByText('Which of these have you used?')).toBeNull());
  await through();
  // S saves the PDF; N goes on to the next job without the list.
  await key('s');
  await waitFor(() => expect(state.saved).toHaveLength(1));
  const calls = state.calls;
  expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
  await key('n');
  await screen.findByText('Controls Intern', {}, { timeout: 10_000 });
  // The one screen came once, before the first job; it isn't asked again.
  await through();
  expect(screen.queryByText('Did anything come of these?')).toBeNull();
  // At most the one call a job can make.
  expect(state.calls - calls).toBeLessThanOrEqual(1);
  // Finished partway: back to the list, at the last job tailored.
  await tap('Done');
  await screen.findByText('The jobs list, back from job2');
  expect((await listVersions(db)).map((v) => v.postingId).sort()).toEqual(['job1', 'job2']);
});

it('skips a job with no description on the way to the next', async () => {
  await db.run('INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at) VALUES (?, ?, ?, ?, ?)', ['bare', JSON.stringify({ id: 'bare', company: 'Northwind', title: 'Robotics Intern', url: 'https://example.com' }), '', '2026-12-01', '2026-12-01']);
  await db.run('INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at) VALUES (?, ?, ?, ?, ?)', ['job2', JSON.stringify({ id: 'job2', company: 'Southwind', title: 'Controls Intern', url: 'https://example.com' }), `Requirements\n- Python\n${'We build things. '.repeat(20)}`, '2026-12-01', '2026-12-01']);
  state.engine = 'missing';
  const first = open(); await give(await makePdf(resume, 'times'));
  await screen.findByText(/Install Claude Code/, {}, { timeout: 10_000 });
  first.unmount(); state.engine = 'ready';
  render(<MemoryRouter initialEntries={[{ pathname: '/studio', search: '?job=bare', state: { from: '/jobs', next: ['job2'] } }]}><Routes>
    <Route path="/studio" element={<StudioView />} /><Route path="*" element={<p>The jobs list</p>} /></Routes></MemoryRouter>);
  await screen.findByText('This job has no description here', {}, { timeout: 10_000 });
  await tap('Skip');
  await screen.findByText('Controls Intern', {}, { timeout: 10_000 });
  expect(state.calls).toBe(0);
});

it('keeps a light on every line that changed', () => {
  const edit = (line: string, state: Edit['state']): Edit => ({ line, before: 'a', after: 'b', facts: [], reason: 'sharpen', by: 'claude', state });
  const edits = [edit('a', 'kept'), edit('b', 'reverted'), edit('c', 'open'), edit('d', 'open')];
  expect([...reviewMarks(edits)]).toEqual([['a', 'kept']]);
});
