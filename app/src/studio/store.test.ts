import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NightjarDB } from '@/db/database';
import { createWorkspaceBackup, parseWorkspaceBackup, restoreWorkspace } from '@/backup/workspace';
import { clearAllLocalData } from '@/db/clear-local-data';
import { addResume, currentResume, getAnswers, getFile, getVersion, keepFile, notMine, saveAnswer, saveSetup, saveVersion, settledSkills, toFacts, wordsOf } from './store';
import type { ResumeLine } from './reader';

let db: NightjarDB;
beforeEach(async () => { db = await NightjarDB.createInMemory(); });
afterEach(() => db.close());
const big = Uint8Array.from({ length: 1_300_000 }, (_, i) => (i * 31) % 256);
const same = (file: Uint8Array | null): boolean => file?.length === big.length && file.every((b, i) => b === big[i]);

describe('keeping a resume', () => {
  it('gives back the same file, byte for byte, even through a backup', async () => {
    const r = await addResume(db, 'me.pdf', big);
    expect(same(await getFile(db, r.fileId))).toBe(true);
    await saveAnswer(db, { about: 'Made an app.', topic: 'size', question: 'How many?', answer: 'about 40', stance: 'have' });
    const backup = parseWorkspaceBackup(await createWorkspaceBackup(db));
    await clearAllLocalData(db);
    expect(await currentResume(db)).toBeNull();
    expect(await getAnswers(db)).toEqual([]);
    await restoreWorkspace(db, backup);
    expect(same(await getFile(db, (await currentResume(db))!.fileId))).toBe(true);
    expect(await getAnswers(db)).toHaveLength(1);
  });
  it('still restores backups made before the Studio existed', async () => {
    const old = JSON.parse(await createWorkspaceBackup(db)) as { tables: Record<string, unknown> };
    for (const t of Object.keys(old.tables)) if (t.startsWith('studio_')) delete old.tables[t];
    await restoreWorkspace(db, parseWorkspaceBackup(JSON.stringify(old)));
    expect(await currentResume(db)).toBeNull();
  });
  it('remembers the step', async () => {
    const r = await addResume(db, 'me.pdf', big.slice(0, 10));
    await saveSetup(db, r.id, { step: 'ask', version: 1 });
    expect((await currentResume(db))!.setup).toEqual({ step: 'ask', version: 1 });
  });
  it('carries answers to an updated resume that still has the line', async () => {
    await saveAnswer(db, { about: 'Made an app.', topic: 'size', question: 'How many?', answer: 'about 40', stance: 'have' });
    await saveAnswer(db, { about: 'Docker', topic: 'skill', question: 'Used it?', answer: 'No', stance: 'not' });
    await saveAnswer(db, { about: 'Wrote tests.', topic: 'result', question: 'What changed?', answer: '', stance: 'skip' });
    const answers = await getAnswers(db), line = (id: string, text: string): ResumeLine => ({ id, text } as ResumeLine);
    expect(toFacts(answers, [line('p0b7', 'Made an app.')])).toMatchObject([{ line: 'p0b7', text: 'about 40' }]);
    expect(notMine(answers)).toEqual(['Docker']);
    expect(settledSkills(answers).has('docker')).toBe(true);
  });
  it('keeps each version and the exact file that was sent', async () => {
    const r = await addResume(db, 'me.pdf', big.slice(0, 10));
    const edit = { line: 'p0b0', before: 'a', after: 'b', facts: ['p0b0'], reason: 'sharpen' as const, by: 'claude' as const };
    let v = await saveVersion(db, { resumeId: r.id, postingId: 'j1', label: 'Acme', edits: [{ ...edit, state: 'kept' }, { ...edit, line: 'p0b1', state: 'open' }], fileId: null });
    v = await keepFile(db, v, big.slice(0, 20));
    v = await keepFile(db, v, big.slice(0, 30));
    const back = (await getVersion(db, r.id, 'j1'))!;
    expect(await getFile(db, back.fileId!)).toHaveLength(30);
    expect([...wordsOf(back.edits)]).toEqual([['p0b0', 'b']]);
    expect(await db.query('SELECT DISTINCT file_id FROM studio_files')).toHaveLength(2);
  });
});
