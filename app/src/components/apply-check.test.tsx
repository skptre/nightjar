import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NightjarDB } from '@/db/database';
import { noteApplyOpened, noteReturn, resetApplyReturn } from '@/lib/apply-return';
import { stageHistory } from '@/outcomes/outcome-service';
import { ApplyCheck } from './ApplyCheck';

const state = vi.hoisted(() => ({ db: null as unknown, toast: vi.fn() }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: state.db }) }));
vi.mock('./Toast', () => ({ useToast: () => ({ toast: state.toast }) }));

let db: NightjarDB;
const job = { id: 'a', title: 'Test Intern', company: 'Acme' };
const minuteAgo = (): number => Date.now() - 60_000;
const status = async (): Promise<string | undefined> => (await db.queryOne<{ status: string }>("SELECT status FROM applications WHERE posting_id='a'"))?.status;
beforeEach(async () => {
  localStorage.clear(); resetApplyReturn(); state.toast.mockClear();
  db = await NightjarDB.createInMemory(); state.db = db;
  await db.run('INSERT INTO postings_cache (id,data,synced_at) VALUES (?,?,?)', ['a', JSON.stringify(job), '2026-12-01']);
});
afterEach(async () => { cleanup(); await db.close(); });

it('asks once after a real visit, and records nothing by itself', async () => {
  noteApplyOpened(job, minuteAgo());
  const view = render(<ApplyCheck />);
  expect(await screen.findByText('Did you apply?')).toBeTruthy();
  expect(await status()).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: /^No, / }));
  expect(screen.queryByText('Did you apply?')).toBeNull();
  view.unmount(); noteReturn(); render(<ApplyCheck />);
  expect(screen.queryByText('Did you apply?')).toBeNull();
  expect(await status()).toBeUndefined();
});
it('leaves a quick glance and an old visit alone', () => {
  noteApplyOpened(job); render(<ApplyCheck />);
  expect(screen.queryByText('Did you apply?')).toBeNull();
  cleanup(); localStorage.clear(); noteApplyOpened(job, Date.now() - 5 * 86400000); render(<ApplyCheck />);
  expect(screen.queryByText('Did you apply?')).toBeNull();
});
it('records a yes with its date, and undo takes it all back', async () => {
  noteApplyOpened(job, minuteAgo()); render(<ApplyCheck />);
  fireEvent.click(await screen.findByRole('button', { name: /^Yes, / }));
  await waitFor(() => expect(state.toast).toHaveBeenCalled());
  expect(await status()).toBe('applied');
  expect((await stageHistory(db, 'a')).map((event) => event.status)).toEqual(['applied']);
  (state.toast.mock.calls[0]![2] as { actions: { onClick: () => void }[] }).actions[0]!.onClick();
  await waitFor(async () => expect(await status()).toBeUndefined());
  expect(await stageHistory(db, 'a')).toEqual([]);
});
it('saves for later without saying it was sent', async () => {
  noteApplyOpened(job, minuteAgo()); render(<ApplyCheck />);
  fireEvent.click(await screen.findByRole('button', { name: /^Save / }));
  await waitFor(async () => expect(await status()).toBe('saved'));
});
it('doesn’t ask about one already marked applied', async () => {
  await db.run("INSERT INTO applications (posting_id,status,created_at,updated_at) VALUES ('a','applied','2026-12-01','2026-12-01')");
  noteApplyOpened(job, minuteAgo()); render(<ApplyCheck />);
  await waitFor(() => expect(screen.queryByText('Did you apply?')).toBeNull());
});
