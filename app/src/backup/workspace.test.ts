import { afterEach, beforeEach, expect, it } from 'vitest';
import { vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { createWorkspaceBackup, parseWorkspaceBackup, restoreWorkspace, finishPendingRestore } from './workspace';

let db: NightjarDB;
beforeEach(async () => {
  localStorage.clear();
  db = await NightjarDB.createInMemory();
  await db.run("INSERT INTO postings_cache(id,data,synced_at) VALUES ('job','{}','today')");
  await db.run("INSERT INTO applications(posting_id,status,notes,created_at,updated_at) VALUES ('job','applied','private note','today','today')");
});
afterEach(async () => { await db.close(); localStorage.clear(); });

it('round trips applications, history, preferences and watches without credentials', async () => {
  localStorage.setItem('nightjar_theme', 'light');
  localStorage.setItem('nightjar_watched_companies', '[{"slug":"acme","name":"Acme","since":"2026-09-15"}]');
  localStorage.setItem('nightjar_gmail_tokens', 'secret');
  const text = await createWorkspaceBackup(db);
  expect(text).not.toContain('secret');
  const backup = parseWorkspaceBackup(text);
  await db.run("UPDATE applications SET notes='changed'");
  localStorage.setItem('nightjar_theme', 'dark');
  await restoreWorkspace(db, backup);
  expect((await db.queryOne<{notes: string}>('SELECT notes FROM applications'))?.notes).toBe('private note');
  expect(localStorage.getItem('nightjar_theme')).toBe('light');
});

it('rejects unknown versions, columns, settings, broken relationships and invalid data before writing', async () => {
  const backup = JSON.parse(await createWorkspaceBackup(db));
  for (const mutate of [
    (b: typeof backup) => { b.version = 99; },
    (b: typeof backup) => { b.settings.nightjar_feed_url_override = 'https://evil.example'; },
    (b: typeof backup) => { b.tables.applications[0].injected = 'bad'; },
    (b: typeof backup) => { b.tables.applications[0].posting_id = 'missing'; },
    (b: typeof backup) => { b.tables.applications[0].status = '<script>'; },
  ]) {
    const copy = structuredClone(backup); mutate(copy);
    expect(() => parseWorkspaceBackup(JSON.stringify(copy))).toThrow();
  }
  expect((await db.queryOne<{notes:string}>('SELECT notes FROM applications'))?.notes).toBe('private note');
});

it('retains postings fetched since the backup and can finish preferences after interrupted restore', async () => {
  const backup = parseWorkspaceBackup(await createWorkspaceBackup(db));
  await db.run("INSERT INTO postings_cache(id,data,synced_at) VALUES ('newer','{}','today')");
  await restoreWorkspace(db, backup);
  expect(await db.queryOne("SELECT id FROM postings_cache WHERE id='newer'")).toBeTruthy();
  await db.run('INSERT OR REPLACE INTO workspace_restore_journal(id,settings) VALUES (1,?)', ['{"nightjar_theme":"light"}']);
  await finishPendingRestore(db);
  expect(localStorage.getItem('nightjar_theme')).toBe('light');
  expect(await db.queryOne('SELECT * FROM workspace_restore_journal')).toBeUndefined();
});

it('rolls back a failed database restore without changing the existing tracker or preferences', async () => {
  const backup = parseWorkspaceBackup(await createWorkspaceBackup(db));
  await db.run("UPDATE applications SET notes='current'");
  const original = db.transaction.bind(db);
  vi.spyOn(db,'transaction').mockImplementationOnce(fn => original(async tx => {
    await fn(tx); throw new Error('disk failure');
  }));
  await expect(restoreWorkspace(db,backup)).rejects.toThrow('disk failure');
  expect((await db.queryOne<{notes:string}>('SELECT notes FROM applications'))?.notes).toBe('current');
});

it('automatic recovery keeps tracked postings and notes without copying the public feed', async () => {
  await db.run("INSERT INTO postings_cache(id,data,description,synced_at) VALUES ('public','{}','Untracked public text','today')");
  const recovery = parseWorkspaceBackup(await createWorkspaceBackup(db, true));
  expect(recovery.tables.postings_cache.map(row => row.id)).toEqual(['job']);
  expect(recovery.tables.applications[0]?.notes).toBe('private note');
  expect(parseWorkspaceBackup(await createWorkspaceBackup(db)).tables.postings_cache).toHaveLength(2);
  await db.run("UPDATE applications SET notes='changed'");
  await restoreWorkspace(db, recovery);
  expect((await db.queryOne<{notes:string}>('SELECT notes FROM applications'))?.notes).toBe('private note');
});

it('leaves unreadable dates and listing fields blank instead of restoring nonsense or refusing the file', async () => {
  const backup = JSON.parse(await createWorkspaceBackup(db));
  backup.tables.applications[0].next_action_at = 'not-a-date';
  backup.tables.applications[0].deadline = '0007-03-01';
  backup.tables.applications[0].applied_at = '2026-12-18';
  backup.tables.postings_cache[0].data = JSON.stringify({ title: 'Intern', locations: 'Boston, MA', url: 5 });
  const parsed = parseWorkspaceBackup(JSON.stringify(backup));
  expect(parsed.repaired).toBe(4);
  expect(parsed.tables.applications[0]).toMatchObject({ next_action_at: null, deadline: null, applied_at: '2026-12-18', notes: 'private note' });
  expect(JSON.parse(parsed.tables.postings_cache[0]!.data as string)).toEqual({ title: 'Intern', locations: ['Boston, MA'], url: null });
});

it('still makes a backup when an old bug left a broken date in the tracker', async () => {
  await db.run("UPDATE applications SET next_action_at='0007-01-01'");
  expect(parseWorkspaceBackup(await createWorkspaceBackup(db)).tables.applications[0]!.next_action_at).toBeNull();
});

it('repairs impossible timestamps, in applications and in their history', async () => {
  const backup = JSON.parse(await createWorkspaceBackup(db));
  Object.assign(backup.tables.applications[0], { applied_at: '0007-03-01T00:00:00Z', next_action_at: '2026-02-31T12:00:00Z',
    outcome_at: '2026-12-01T09:30:00.000Z', created_at: '0007-03-01T00:00:00Z', updated_at: '2026-12-02T08:00:00.000Z' });
  backup.tables.application_outcome_events = [{ id: 1, posting_id: backup.tables.applications[0].posting_id, outcome: 'interview', occurred_at: '2026-02-31T12:00:00Z', interview_rounds: 1, notes: null }];
  const parsed = parseWorkspaceBackup(JSON.stringify(backup));
  expect(parsed.tables.applications[0]).toMatchObject({ applied_at: null, next_action_at: null, outcome_at: '2026-12-01T09:30:00.000Z',
    created_at: '2026-12-02T08:00:00.000Z', updated_at: '2026-12-02T08:00:00.000Z' });
  expect(parsed.tables.application_outcome_events[0]!.occurred_at).toBe(backup.created_at);
});
