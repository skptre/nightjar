import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NightjarDB } from '@/db/database';
import { exportApplicationsJSON } from '@/export/export-json';
import { ImportSheet } from './ImportSheet';

const state = vi.hoisted(() => ({ db: null as unknown, toast: vi.fn() }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: state.db }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: state.toast }) }));

let db: NightjarDB;
const count = async (): Promise<number> => (await db.queryOne<{ n: number }>('SELECT COUNT(*) n FROM applications'))!.n;
const pick = (text: string, name = 'jobs.csv'): void => {
  const bytes = new TextEncoder().encode(text);
  const file = Object.assign(new File([bytes], name), { arrayBuffer: () => Promise.resolve(bytes.buffer) });
  fireEvent.change(screen.getByLabelText('Tracker file'), { target: { files: [file] } });
};
const show = (): { onClose: ReturnType<typeof vi.fn>; onChanged: ReturnType<typeof vi.fn> } => {
  const onClose = vi.fn(), onChanged = vi.fn();
  render(<ImportSheet open onClose={onClose} onChanged={onChanged} />);
  return { onClose, onChanged };
};
beforeEach(async () => { state.toast.mockClear(); db = await NightjarDB.createInMemory(); state.db = db; });
afterEach(async () => { cleanup(); await db.close(); });

it('writes nothing until Add is pressed, then offers an undo that works', async () => {
  const { onClose, onChanged } = show();
  pick('Company,Role,Status\nAcme,Intern,Applied\nGlobex,Intern,Rejected');
  const add = await screen.findByRole('button', { name: 'Add 2' });
  expect(await count()).toBe(0);
  fireEvent.click(add);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await count()).toBe(2);
  const [message, , options] = state.toast.mock.calls[0] as [string, string, { actions: { onClick: () => void }[] }];
  expect(message).toBe('2 applications added to your tracker');
  options.actions[0]!.onClick();
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
  expect(await count()).toBe(0);
});

it('asks for the columns when it can’t recognise them', async () => {
  show(); pick('Firm,Gig\nAcme,Intern');
  const company = await screen.findByLabelText(/^Company/);
  expect(screen.getByRole('button', { name: 'Add' })).toHaveProperty('disabled', true);
  fireEvent.change(company, { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText(/^Role/), { target: { value: '1' } });
  await screen.findByRole('button', { name: 'Add 1' });
});

it('lets the user say what an unknown stage means', async () => {
  const { onClose } = show(); pick('Company,Title,List\nAcme,Intern,Coffee chat');
  fireEvent.change(await screen.findByLabelText(/Coffee chat/), { target: { value: 'phone' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Add 1' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await db.queryOne('SELECT status FROM applications')).toEqual({ status: 'phone' });
});

it.each([['tracker.xlsx', /save a copy as CSV/], ['huntr.zip', /zip file/], ['empty.csv', /no rows/]])('explains what to do with %s', async (name, message) => {
  show(); pick('Company,Role', name);
  expect((await screen.findByRole('alert')).textContent).toMatch(message);
});

it('says which dates it couldn’t read, takes a correction, and leaves the rest blank', async () => {
  const { onClose } = show();
  pick('Company,Role,Status,Date Applied,Next Step,Next Step Due\nAcme,Intern,Applied,2026-12-01,Call,sometime soon\nGlobex,Intern,Applied,2026-02-31T12:00:00Z,,\nInitech,Intern,Applied,2026-12-03,Email,2026-12-30');
  await screen.findByText('2 dates couldn’t be read');
  expect(screen.getByText('Next Step Due says “sometime soon”')).toBeTruthy();
  expect(screen.getByText('Due Dec 30, 2026')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Intern, Acme/), { target: { value: '2026-12-28' } });
  expect(screen.getByText('1 date couldn’t be read')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add 3' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await db.query(`SELECT json_extract(p.data,'$.company') c, a.applied_at, a.next_action_at FROM applications a JOIN postings_cache p ON p.id=a.posting_id ORDER BY c`)).toEqual([
    { c: 'Acme', applied_at: '2026-12-01', next_action_at: '2026-12-28' },
    { c: 'Globex', applied_at: null, next_action_at: null },
    { c: 'Initech', applied_at: '2026-12-03', next_action_at: '2026-12-30' },
  ]);
});

it('brings back Nightjar’s own JSON export as it was, and points a full backup to the right place', async () => {
  const { onClose } = show();
  pick('Company,Role,Status,Date Applied,Location,Link,Next Step,Next Step Due,Notes\nAcme,Intern,Online Assessment,2026-12-01,"Boston, MA",https://acme.com/jobs/12,Call,2026-12-28,Met Dana\nGlobex,Intern,Rejected,2026-11-02,,,,,');
  fireEvent.click(await screen.findByRole('button', { name: 'Add 2' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  const tracker = (): Promise<unknown[]> => db.query(`SELECT json_extract(p.data,'$.company') c, json_extract(p.data,'$.title') t, json_extract(p.data,'$.url') u, json_extract(p.data,'$.location') l,
    a.status, a.applied_at, a.next_action, a.next_action_at, a.notes, a.outcome, a.outcome_at FROM applications a JOIN postings_cache p ON p.id=a.posting_id ORDER BY c`);
  const before = await tracker(), file = await exportApplicationsJSON(db);
  await db.run('DELETE FROM application_outcome_events'); await db.run('DELETE FROM applications'); await db.run('DELETE FROM postings_cache');
  pick(file, 'nightjar-applications.json');
  fireEvent.click(await screen.findByRole('button', { name: 'Add 2' }));
  await waitFor(async () => expect(await count()).toBe(2));
  expect(await tracker()).toEqual(before);
  pick('{"format":"nightjar-workspace"}', 'backup.json');
  expect((await screen.findByRole('alert')).textContent).toMatch(/full backup/);
});

it('lets the whole file be searched, and leaves out what the user leaves out', async () => {
  const { onClose } = show();
  pick(`Company,Role,Status\n${Array.from({ length: 30 }, (_, i) => `Company ${String(i)},Intern,Applied`).join('\n')}`);
  fireEvent.click(await screen.findByRole('button', { name: 'Look through all 30' }));
  fireEvent.change(screen.getByLabelText('Find an application in the file'), { target: { value: 'company 27' } });
  fireEvent.click(screen.getByRole('button', { name: 'Leave out Intern at Company 27' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add 29' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await count()).toBe(29);
  expect(await db.queryOne("SELECT 1 AS found FROM postings_cache WHERE data LIKE '%Company 27%'")).toBeFalsy();
});

it('reads a file dropped on the window as if it were chosen', async () => {
  const bytes = new TextEncoder().encode('Company,Role,Status\nAcme,Intern,Applied');
  const file = Object.assign(new File([bytes], 'jobs.csv'), { arrayBuffer: () => Promise.resolve(bytes.buffer) });
  render(<ImportSheet open dropped={file} onClose={vi.fn()} onChanged={vi.fn()} />);
  await screen.findByRole('button', { name: 'Add 1' });
});
