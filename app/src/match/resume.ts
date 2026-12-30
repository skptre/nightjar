/** The person's resume as the job match reads it: the one in Studio, with the rewrites they kept. */
import type { Database } from '@/db/types';
import { currentResume, getFile, getVersion, MAIN } from '@/studio/store';
import { listMaterials } from '@/studio/materials';
import { findSkills, withMeant } from '@/studio/skills';
import { evidenceFromResume, evidenceKey } from './evidence';
import { evidenceFromText } from './fit-score';
import type { Evidence } from './fit-score';

export interface MatchResume {
  id: string; name: string; key: string; lines: Evidence[];
  /** Everything on the page, in reading order. */
  text: string;
  /** Tools their own files show that the resume doesn't name, with the file that shows each. */
  fileTools: ReadonlyMap<string, string>;
}

/** Null when there is no resume yet, or its file can't be read. */
export async function loadMatchResume(db: Database): Promise<MatchResume | null> {
  const saved = await currentResume(db);
  if (!saved) return null;
  const bytes = await getFile(db, saved.fileId);
  if (!bytes) return null;
  try {
    const { openResume } = await import('@/studio/pdf/resume-pdf');
    const resume = await openResume(bytes);
    const main = await getVersion(db, saved.id, MAIN);
    const words = new Map((main?.edits ?? []).filter((e) => e.state === 'kept').map((e) => [e.line, e.after]));
    // A page whose layout hides its bullets is still read, from its plain text.
    let lines = evidenceFromResume(resume, words);
    if (lines.filter((l) => l.where === 'work').length < 3) { const plain = evidenceFromText(resume.text); if (plain.length > lines.length) lines = plain; }
    if (!lines.length) return null;
    const named = withMeant(lines.flatMap((l) => findSkills(l.text).map((s) => s.name))), fileTools = new Map<string, string>();
    for (const m of await listMaterials(db).catch(() => [])) for (const s of findSkills(m.text)) if (!named.has(s.name) && !fileTools.has(s.name)) fileTools.set(s.name, m.name);
    return { id: saved.id, name: saved.fileName, key: evidenceKey(lines), lines, text: resume.text, fileTools };
  } catch {
    return null;
  }
}
