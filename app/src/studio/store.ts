/** Keeps the resume, what its owner said about it, and every version, on this computer only. */
import type { Bank } from './bank';
import { ELSE } from './job';
import type { Database } from '@/db/types';
import type { Sorted, Suggestion } from './flow';
import type { ResumeLine } from './reader';
import type { SourceKind } from './source/source';
import { alike, type Fact } from './verify';

const PART = 600_000;
/** The job match listens for this to read the resume again. */
export const RESUME_CHANGED = 'nightjar:resume-changed';
const changed = (): void => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(RESUME_CHANGED)); };
/** Files about their work came or went: the job match reads them again. */
export const workChanged = changed;
const id = (kind: string): string => `${kind}-${crypto.randomUUID().slice(0, 13)}`;
const now = (): string => new Date().toISOString();

function toText(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x6000) out += btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000)));
  return out;
}
const toBytes = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export interface SavedResume { id: string; fileName: string; fileId: string; setup: Setup; createdAt: string }
export interface Setup {
  /** Which step the person is on, so leaving halfway loses nothing. */
  step: 'read' | 'ask' | 'review' | 'done';
  sorted?: Sorted;
  /** The rules or wording it was sorted with. */
  version?: number;
  /** Every bullet written and checked for this resume, used for each job. */
  bank?: Bank;
  /** The Word or LaTeX file the PDF was made from. */
  source?: { kind: SourceKind; fileId: string; fileName: string };
  /** The few questions after the rewrite were shown (answered or skipped), so they don't come back. */
  asked?: boolean;
}
/** A line's wording in one version. `open` still waits for a decision. */
export interface Edit extends Suggestion { state: 'kept' | 'open' | 'reverted' }
export interface Version { id: string; resumeId: string; postingId: string; label: string; edits: Edit[]; fileId: string | null; createdAt: string; updatedAt: string; letter?: SavedLetter; /** Sections and projects in this job's own order. */ parts?: string[][] }
/** The cover letter for a job, as it reads now, and why they said they want this company. */
export interface SavedLetter { text: string; reason: string }
export interface Answer { id: string; about: string; topic: string; question: string; answer: string; stance: 'have' | 'not' | 'skip' }

export async function putFile(db: Database, bytes: Uint8Array, prefix = ''): Promise<string> {
  const fileId = prefix ? `${prefix}${crypto.randomUUID().slice(0, 13)}` : id('file'), text = toText(bytes);
  await db.transaction(async (tx) => {
    for (let part = 0; part * PART < text.length; part++) {
      await tx.run('INSERT INTO studio_files (id, file_id, part, data) VALUES (?, ?, ?, ?)', [`${fileId}-${String(part)}`, fileId, part, text.slice(part * PART, (part + 1) * PART)]);
    }
  });
  return fileId;
}
export async function removeFile(db: Database, fileId: string): Promise<void> { await db.run('DELETE FROM studio_files WHERE file_id = ?', [fileId]); }
export async function getFile(db: Database, fileId: string): Promise<Uint8Array | null> {
  const parts = await db.query<{ data: string }>('SELECT data FROM studio_files WHERE file_id = ? ORDER BY part', [fileId]);
  if (!parts.length) return null;
  try { return toBytes(parts.map((p) => p.data).join('')); } catch { return null; }
}

export async function addResume(db: Database, fileName: string, bytes: Uint8Array): Promise<SavedResume> {
  const resume: SavedResume = { id: id('resume'), fileName: fileName.slice(0, 200), fileId: await putFile(db, bytes), setup: { step: 'read' }, createdAt: now() };
  await db.run('INSERT INTO studio_resumes (id, file_name, file_id, setup, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [resume.id, resume.fileName, resume.fileId, JSON.stringify(resume.setup), resume.createdAt, resume.createdAt]);
  changed();
  return resume;
}
/** The resume in use: the one added last. Older ones stay, because versions already sent were made from them. */
export async function currentResume(db: Database): Promise<SavedResume | null> {
  const row = await db.queryOne<{ id: string; file_name: string; file_id: string; setup: string; created_at: string }>('SELECT id, file_name, file_id, setup, created_at FROM studio_resumes ORDER BY created_at DESC, id DESC LIMIT 1');
  if (!row) return null;
  let setup: Setup = { step: 'read' };
  try { setup = JSON.parse(row.setup) as Setup; } catch { /* starts over */ }
  return { id: row.id, fileName: row.file_name, fileId: row.file_id, setup, createdAt: row.created_at };
}
/** Whether what was saved is about these lines. A better reader can number them differently, and then an old change would land on the wrong one. */
export function stillFits(resume: SavedResume, main: Version | null, lines: readonly ResumeLine[]): boolean {
  const at = new Map(lines.map((l) => [l.id, l.text])), same = (id: string, ...said: string[]): boolean => said.some((s) => s === at.get(id) || (at.has(id) && alike(s, at.get(id)!) >= 0.5));
  return Object.keys(resume.setup.sorted?.calls ?? {}).every((id) => at.has(id))
    && (main?.edits ?? []).every((e) => same(e.line, e.before, e.after))
    && (resume.setup.bank?.told ?? []).every((t) => !/^p\d+[bt]\d+$/.test(t.fact) || same(t.fact, t.text));
}
/** The same file, read again from the start. What was sent for a job stays as it was. Asked twice at once, it still happens once. */
export async function readAgain(db: Database, resume: SavedResume): Promise<SavedResume> {
  const setup: Setup = { step: 'read', ...(resume.setup.source ? { source: resume.setup.source } : {}) }, at = now();
  await db.run('INSERT OR IGNORE INTO studio_resumes (id, file_name, file_id, setup, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [`${resume.id}-again`, resume.fileName, resume.fileId, JSON.stringify(setup), at, at]);
  changed();
  return (await currentResume(db))!;
}
export async function saveSetup(db: Database, resumeId: string, setup: Setup): Promise<void> {
  await db.run('UPDATE studio_resumes SET setup = ?, updated_at = ? WHERE id = ?', [JSON.stringify(setup), now(), resumeId]);
}

/** Keeps the file the PDF was made from, in place of any added before. */
export async function addSource(db: Database, resume: SavedResume, kind: SourceKind, fileName: string, bytes: Uint8Array): Promise<SavedResume> {
  const old = resume.setup.source?.fileId, setup: Setup = { ...resume.setup, source: { kind, fileId: await putFile(db, bytes), fileName: fileName.slice(0, 200) } };
  await saveSetup(db, resume.id, setup);
  if (old) await db.run('DELETE FROM studio_files WHERE file_id = ?', [old]);
  return { ...resume, setup };
}

export async function getAnswers(db: Database): Promise<Answer[]> {
  return db.query<Answer>('SELECT id, about, topic, question, answer, stance FROM studio_facts ORDER BY created_at, id');
}
export async function saveAnswer(db: Database, answer: Omit<Answer, 'id'> & { id?: string }): Promise<Answer> {
  const saved: Answer = { ...answer, id: answer.id ?? id('a') };
  await db.run('INSERT INTO studio_facts (id, about, topic, question, answer, stance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET answer = excluded.answer, stance = excluded.stance, question = excluded.question',
    [saved.id, saved.about, saved.topic, saved.question, saved.answer, saved.stance, now()]);
  return saved;
}
export async function removeAnswer(db: Database, answerId: string): Promise<void> { await db.run('DELETE FROM studio_facts WHERE id = ?', [answerId]); }

/** Answers are kept with the words they were about, so they carry over to an updated resume that still has the line. */
export function toFacts(answers: readonly Answer[], lines: readonly ResumeLine[]): Fact[] {
  const at = new Map(lines.map((l) => [l.text, l.id]));
  // Something done elsewhere, tapped without a word about it, says nothing yet.
  return answers.filter((a) => a.stance === 'have' && (a.question !== ELSE || a.answer.trim())).map((a) => {
    const line = a.topic === 'skill' ? undefined : at.get(a.about);
    return { id: a.id, text: a.question === ELSE ? `${a.about}: ${a.answer}` : a.topic === 'skill' ? `Has used ${a.about}. ${a.answer}`.trim() : a.answer, source: 'answer', ...(line ? { line } : {}), question: a.question, topic: a.topic as NonNullable<Fact['topic']> };
  });
}
export const notMine = (answers: readonly Answer[]): string[] => answers.filter((a) => a.topic === 'skill' && a.stance === 'not').map((a) => a.about);
/** Skills already asked about, whatever the answer was. */
export const settledSkills = (answers: readonly Answer[]): Set<string> => new Set(answers.filter((a) => a.topic === 'skill').map((a) => a.about.toLowerCase()));

/** The main resume is the version without a job. */
export const MAIN = '';
interface VersionRow { id: string; resume_id: string; posting_id: string; label: string; edits: string; file_id: string | null; created_at: string; updated_at: string; letter: string | null; parts: string | null }
function toVersion(row: VersionRow): Version {
  let edits: Edit[] = [];
  try { const parsed: unknown = JSON.parse(row.edits); if (Array.isArray(parsed)) edits = parsed as Edit[]; } catch { /* nothing kept */ }
  let letter: SavedLetter | undefined;
  try { const l = row.letter ? JSON.parse(row.letter) as SavedLetter : null; if (l && typeof l.text === 'string') letter = { text: l.text, reason: typeof l.reason === 'string' ? l.reason : '' }; } catch { /* none */ }
  let parts: string[][] | undefined;
  try { const p: unknown = row.parts ? JSON.parse(row.parts) : null; if (Array.isArray(p) && p.length && p.every((x) => Array.isArray(x) && x.every((i) => typeof i === 'string'))) parts = p as string[][]; } catch { /* the original order */ }
  return { id: row.id, resumeId: row.resume_id, postingId: row.posting_id, label: row.label, edits, fileId: row.file_id, createdAt: row.created_at, updatedAt: row.updated_at, ...(letter ? { letter } : {}), ...(parts ? { parts } : {}) };
}
const COLUMNS = 'id, resume_id, posting_id, label, edits, file_id, created_at, updated_at, parts';
export async function getVersion(db: Database, resumeId: string, postingId: string): Promise<Version | null> {
  const row = await db.queryOne<VersionRow>(`SELECT ${COLUMNS}, letter FROM studio_versions WHERE resume_id = ? AND posting_id = ? ORDER BY updated_at DESC LIMIT 1`, [resumeId, postingId]);
  return row ? toVersion(row) : null;
}
export async function listVersions(db: Database): Promise<Version[]> {
  return (await db.query<VersionRow>(`SELECT ${COLUMNS}, letter FROM studio_versions WHERE posting_id != '' ORDER BY updated_at DESC, id`)).map(toVersion);
}
export async function saveVersion(db: Database, version: Omit<Version, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }): Promise<Version> {
  const at = now(), saved: Version = { ...version, id: version.id ?? id('v'), createdAt: version.createdAt ?? at, updatedAt: at };
  await db.run(`INSERT INTO studio_versions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label, parts = excluded.parts, edits = excluded.edits, file_id = excluded.file_id, updated_at = excluded.updated_at`,
    [saved.id, saved.resumeId, saved.postingId, saved.label, JSON.stringify(saved.edits), saved.fileId, saved.createdAt, saved.updatedAt, saved.parts?.length ? JSON.stringify(saved.parts) : null]);
  // The main resume's wording is what the job match reads.
  if (saved.postingId === MAIN) changed();
  return saved;
}
export async function saveLetter(db: Database, version: Version, letter: SavedLetter): Promise<Version> {
  await db.run('UPDATE studio_versions SET letter = ? WHERE id = ?', [JSON.stringify(letter), version.id]);
  return { ...version, letter };
}
/** Keeps the exact file that was saved for a job, so what was sent can always be opened again. */
export async function keepFile(db: Database, version: Version, bytes: Uint8Array): Promise<Version> {
  const fileId = await putFile(db, bytes), old = version.fileId;
  const saved = await saveVersion(db, { ...version, fileId });
  if (old) await db.run('DELETE FROM studio_files WHERE file_id = ?', [old]);
  return saved;
}

/** What each changed line says once a version's edits are applied. Undecided ones don't count. */
export function wordsOf(edits: readonly Edit[]): Map<string, string> {
  return new Map(edits.filter((e) => e.state === 'kept').map((e) => [e.line, e.after]));
}
