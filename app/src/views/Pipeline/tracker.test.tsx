import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { localDay } from '@/lib/dates';
import { NightjarDB } from '@/db/database';
import { clearUnsavedDrafts } from '@/hooks/useAutosave';
import { setTrackerQuery, trackerQuerySnapshot } from '@/lib/search';
import { PipelineView } from './PipelineView';
import { feedSnapshot, resetFeedStore } from '@/views/Feed/feed-store';
import { feedSignature, loadFeed } from '@/views/Feed/feed-load';

const state = vi.hoisted(() => ({ db: null as unknown, toast: vi.fn() }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: state.db }) }));
vi.mock('@/providers/ProfileProvider', () => ({ useProfile: () => ({ profile: null }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock('@/lib/platform', () => ({ openExternal: vi.fn(async () => true), isTauri: () => false }));

let db: NightjarDB;
const app = async <T,>(sql: string): Promise<T | undefined> => db.queryOne<T>(sql);
async function add(id: string, company: string, extra: Record<string, string | null> = {}, status = 'applied'): Promise<void> {
  await db.run('INSERT INTO postings_cache (id,data,description,synced_at) VALUES (?,?,?,?)', [id,
    JSON.stringify({ id, company, title: `${company} Intern`, url: 'https://example.com' }), extra.description ?? null, '2026-09-01']);
  await db.run('INSERT INTO applications (posting_id,status,notes,next_action,next_action_at,applied_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    [id, status, extra.notes ?? null, extra.next_action ?? null, extra.next_action_at ?? null, extra.applied_at ?? null, '2026-09-01', '2026-09-01']);
}
const open = async (company: string): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${company} Intern at ${company}`) }));
};
const view = (): ReturnType<typeof render> => render(<MemoryRouter><PipelineView /></MemoryRouter>);

beforeEach(async () => {
  window.history.replaceState(null, '', '/'); setTrackerQuery(''); clearUnsavedDrafts(); state.toast.mockClear();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  db = await NightjarDB.createInMemory(); state.db = db;
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await db.close(); });

it('never stores the half-typed years a date input reports while typing 2027', async () => {
  await add('a', 'Acme', { next_action_at: '2026-12-20' });
  const run = vi.spyOn(db, 'run');
  view(); await open('Acme');
  const due = await screen.findByLabelText('Remind me on for Acme') as HTMLInputElement;
  for (const value of ['0002-12-20', '0020-12-20', '0202-12-20', '2027-12-20']) fireEvent.change(due, { target: { value } });
  expect(due.value).toBe('2027-12-20');
  fireEvent.blur(due);
  await waitFor(async () => expect((await app<{ d: string }>('SELECT next_action_at d FROM applications'))?.d).toBe('2027-12-20'));
  expect(run.mock.calls.filter(([sql]) => sql.startsWith('UPDATE applications'))).toHaveLength(1);
});

it('puts back the saved date when an unfinished one is left behind, and clears it when emptied', async () => {
  await add('a', 'Acme', { applied_at: '2026-12-01' });
  view(); await open('Acme');
  const applied = await screen.findByLabelText('Applied date for Acme') as HTMLInputElement;
  fireEvent.change(applied, { target: { value: '0002-12-01' } }); fireEvent.blur(applied);
  expect(applied.value).toBe('2026-12-01');
  expect(screen.getByText(/Use a full date/)).toBeTruthy();
  fireEvent.change(applied, { target: { value: '' } }); fireEvent.blur(applied);
  await waitFor(async () => expect((await app<{ d: string | null }>('SELECT applied_at d FROM applications'))?.d).toBeNull());
});

it('shows the applied date in the user’s own timezone', async () => {
  await add('a', 'Acme', { applied_at: new Date(2026, 11, 18, 23, 30).toISOString() });
  view(); await open('Acme');
  expect((await screen.findByLabelText('Applied date for Acme') as HTMLInputElement).value).toBe('2026-12-18');
});

it('keeps notes when the row closes or the page is left without pressing anything', async () => {
  await add('a', 'Acme');
  const page = view(); await open('Acme');
  fireEvent.change(await screen.findByLabelText('Notes for Acme'), { target: { value: 'Met Dana at the fair' } });
  await open('Acme');
  await waitFor(async () => expect((await app<{ notes: string }>('SELECT notes FROM applications'))?.notes).toBe('Met Dana at the fair'));
  await open('Acme');
  const notes = await screen.findByLabelText('Notes for Acme') as HTMLTextAreaElement;
  expect(notes.value).toBe('Met Dana at the fair');
  fireEvent.change(notes, { target: { value: 'Met Dana at the fair. Send resume.' } });
  page.unmount();
  await waitFor(async () => expect((await app<{ notes: string }>('SELECT notes FROM applications'))?.notes).toBe('Met Dana at the fair. Send resume.'));
});

it('keeps the draft and says so when notes can’t be saved', async () => {
  await add('a', 'Acme');
  view(); await open('Acme');
  const failing = vi.spyOn(db, 'run').mockRejectedValue(new Error('disk full'));
  const notes = await screen.findByLabelText('Notes for Acme');
  fireEvent.change(notes, { target: { value: 'Do not lose me' } }); fireEvent.blur(notes);
  await screen.findByText(/Couldn’t save/);
  await open('Acme'); await open('Acme');
  expect((await screen.findByLabelText('Notes for Acme') as HTMLTextAreaElement).value).toBe('Do not lose me');
  failing.mockRestore();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(async () => expect((await app<{ notes: string }>('SELECT notes FROM applications'))?.notes).toBe('Do not lose me'));
});

it('removes an application with its notes and history, and Undo brings all of it back', async () => {
  await add('a', 'Acme', { notes: 'keep me' });
  await db.run("INSERT INTO application_outcome_events (posting_id,outcome,occurred_at,interview_rounds) VALUES ('a','interview','2026-10-01',1)");
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: /Remove Acme Intern/ }));
  await waitFor(async () => expect(await app('SELECT 1 x FROM applications')).toBeUndefined());
  expect(await app("SELECT id FROM postings_cache WHERE id='a'")).toBeTruthy();
  const undo = (state.toast.mock.calls.at(-1)![2] as { actions: { onClick: () => void }[] }).actions[0]!;
  act(() => undo.onClick());
  await waitFor(async () => expect((await app<{ notes: string }>('SELECT notes FROM applications'))?.notes).toBe('keep me'));
  expect((await app<{ n: number }>('SELECT COUNT(*) n FROM application_outcome_events'))?.n).toBe(1);
});

it('lets a hand-added application be corrected', async () => {
  await add('local-1', 'Acmee');
  view(); await open('Acmee');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit application' });
  fireEvent.change(within(dialog).getByLabelText('Company'), { target: { value: 'Acme' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(async () => expect(JSON.parse((await app<{ data: string }>('SELECT data FROM postings_cache'))!.data)).toMatchObject({ company: 'Acme', title: 'Acmee Intern' }));
});

it('moves through the stage menu with the keyboard and closes on Escape', async () => {
  await add('a', 'Acme');
  view();
  const pill = await screen.findByRole('button', { name: 'Stage for Acme: Applied' });
  fireEvent.click(pill);
  const menu = await screen.findByRole('menu');
  expect(document.activeElement?.textContent).toContain('Applied');
  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toContain('Assessment');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(pill);
});

it('opens an Up next card even when the current tab and search hide it', async () => {
  await add('a', 'Acme', { next_action_at: '2027-01-05', next_action: 'Prep' });
  await add('b', 'Beta', {}, 'saved');
  view();
  fireEvent.click((await screen.findAllByRole('button', { name: /^Saved/ }))[0]!);
  act(() => setTrackerQuery('beta'));
  fireEvent.click(screen.getByRole('button', { name: /Prep/ }));
  expect(await screen.findByLabelText('Notes for Acme')).toBeTruthy();
  expect(trackerQuerySnapshot()).toBe('');
});

it('clears the search from an empty result', async () => {
  await add('a', 'Acme');
  view(); await screen.findByRole('button', { name: /Acme Intern at/ });
  act(() => setTrackerQuery('zzz'));
  fireEvent.click(await screen.findByRole('button', { name: 'Clear search' }));
  expect(await screen.findByRole('button', { name: /Acme Intern at/ })).toBeTruthy();
});

it('keeps Tab inside the Add application dialog', async () => {
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add an application' });
  const last = within(dialog).getByRole('button', { name: 'Cancel' });
  last.focus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
});

it('reads a saved description in the tracker', async () => {
  await add('a', 'Acme', { description: 'Responsibilities\nBuild flight simulation tools.\n\nRequirements\nExperience with Python.' });
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: 'Read description' }));
  expect(await screen.findByText(/Build flight simulation tools/)).toBeTruthy();
});

it('draws a long tracker a page at a time', async () => {
  await db.batch(Array.from({ length: 400 }, (_, i) => [
    { sql: 'INSERT INTO postings_cache (id,data,synced_at) VALUES (?,?,?)', params: [`p${String(i)}`, JSON.stringify({ company: `Co${String(i)}`, title: 'Intern' }), 'x'] },
    { sql: "INSERT INTO applications (posting_id,status,created_at,updated_at) VALUES (?,'saved',?,?)", params: [`p${String(i)}`, 'x', 'x'] }]).flat());
  const { container } = view();
  await waitFor(() => expect(container.querySelectorAll('.trow').length).toBe(120));
});

it('keeps Jobs in step when an application is removed, brought back or moved', async () => {
  resetFeedStore();
  await add('a', 'Acme', {}, 'saved');
  await loadFeed(db, feedSignature(0, feedSnapshot().reloadKey));
  const inJobs = (): string | null | undefined => feedSnapshot().rawRows.find((row) => row.id === 'a')?.application_status;
  expect(inJobs()).toBe('saved');
  const before = feedSnapshot().reloadKey;
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: /^Remove Acme Intern/ }));
  await waitFor(() => expect(inJobs()).toBeNull());
  // And the list is reread from the database, which agrees.
  expect(feedSnapshot().reloadKey).toBeGreaterThan(before);
  await loadFeed(db, feedSignature(0, feedSnapshot().reloadKey));
  expect(inJobs()).toBeNull();
  const [, , options] = state.toast.mock.calls.at(-1) as [string, string, { actions: { onClick: () => void }[] }];
  act(() => options.actions[0]!.onClick());
  await waitFor(() => expect(inJobs()).toBe('saved'));
  fireEvent.click(await screen.findByRole('button', { name: 'Stage for Acme: Saved' }));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Applied' }));
  await waitFor(() => expect(inJobs()).toBe('applied'));
});

it('keeps the closing date and the reminder apart, and shows the stages with their dates', async () => {
  await add('a', 'Acme', { next_action_at: '2027-01-10' }, 'saved');
  await db.run("UPDATE applications SET deadline='2027-01-20'");
  view(); await open('Acme');
  const deadline = await screen.findByLabelText('Application deadline for Acme') as HTMLInputElement;
  expect(deadline.value).toBe('2027-01-20');
  fireEvent.change(deadline, { target: { value: '2027-02-01' } }); fireEvent.blur(deadline);
  await waitFor(async () => expect(await app('SELECT deadline d, next_action_at n FROM applications')).toEqual({ d: '2027-02-01', n: '2027-01-10' }));
  cleanup();
  await db.run("UPDATE applications SET status='oa', applied_at='2026-12-03'");
  await db.run("INSERT INTO application_stage_events (posting_id,status,at) VALUES ('a','applied','2026-12-05'),('a','oa','2026-12-09')");
  view(); await open('Acme');
  const history = await screen.findByRole('list', { name: /^History of/ });
  // The applied date is the one the user can correct.
  expect(within(history).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['AppliedDec 3', 'AssessmentDec 9']);
  expect(screen.getByLabelText('Assessment due for Acme')).toBeTruthy();
  expect(screen.queryByLabelText('Application deadline for Acme')).toBeNull();
});

it('puts a reminder off with one click', async () => {
  await add('a', 'Acme');
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: 'In 3 days' }));
  const day = localDay(new Date(Date.now() + 3 * 86400000));
  await waitFor(async () => expect((await app<{ d: string }>('SELECT next_action_at d FROM applications'))?.d).toBe(day));
});

it('keeps interview examples per line, through removal and Undo', async () => {
  await add('a', 'Acme', {}, 'phone');
  await db.run("UPDATE postings_cache SET data = json_set(data, '$.highlights', json('{\"looks_for\":[\"Python experience\"]}'))");
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: 'Prepare for the interview' }));
  const line = await screen.findByLabelText('Python experience');
  fireEvent.change(line, { target: { value: 'Built the parser' } }); fireEvent.blur(line);
  await waitFor(async () => expect((await app<{ note: string }>("SELECT note FROM prep_notes WHERE line='Python experience'"))?.note).toBe('Built the parser'));
  expect(screen.getByLabelText('Questions to ask them')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Remove Acme Intern/ }));
  await waitFor(async () => expect(await app('SELECT 1 x FROM prep_notes')).toBeUndefined());
  act(() => (state.toast.mock.calls.at(-1)![2] as { actions: { onClick: () => void }[] }).actions[0]!.onClick());
  await waitFor(async () => expect((await app<{ note: string }>('SELECT note FROM prep_notes'))?.note).toBe('Built the parser'));
});

it('compares saved jobs side by side, and says when a posting leaves something out', async () => {
  for (const id of ['Acme', 'Beta', 'Gone']) await add(id, id, {}, 'saved');
  await db.run("UPDATE postings_cache SET closed_at='2026-12-01' WHERE id='Gone'");
  await db.run("UPDATE postings_cache SET data = json_set(data, '$.highlights', json('{\"pay\":{\"min\":40,\"max\":45,\"unit\":\"hour\"}}')) WHERE id='Acme'");
  view(); await open('Acme');
  fireEvent.click(await screen.findByRole('button', { name: 'Compare' }));
  const dialog = await screen.findByRole('dialog', { name: 'Compare' });
  const pay = await within(dialog).findByRole('row', { name: /^Pay/ });
  expect(within(pay).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['$40–45 an hour', 'Not stated']);
  expect(within(dialog).queryByText(/Gone Intern/)).toBeNull();
});
