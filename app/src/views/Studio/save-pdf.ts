import type { Database } from '@/db/types';
import { isTauri } from '@/lib/platform';
import type { ResumeDocument } from '@/studio/document';
import { joinDeeds, partsOf } from '@/studio/split';
import { ENDINGS, writeSource } from '@/studio/source/source';
import { getFile, type SavedResume } from '@/studio/store';

const TYPES = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', tex: 'application/x-tex' };
/** Asks where to put the PDF. Returns the name it was saved under, or null when they changed their mind. */
export const savePdf = (name: string, bytes: Uint8Array): Promise<string | null> => saveFile(name, 'pdf', bytes);
async function saveFile(name: string, kind: keyof typeof TYPES, bytes: Uint8Array): Promise<string | null> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string | null>('studio_save_file', { name, kind, bytes: Array.from(bytes) });
  }
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: TYPES[kind] })), a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

/** Saves the Word or LaTeX file with the same changes in it. Returns what to tell the person, or null when they changed their mind. */
export async function saveSource(db: Database, saved: SavedResume, doc: ResumeDocument, words: ReadonlyMap<string, string>, company = ''): Promise<string | null> {
  const from = saved.setup.source, bytes = from && await getFile(db, from.fileId);
  if (!from || !bytes) throw new Error('missing');
  const ending = ENDINGS[from.kind] as 'docx' | 'tex', out = await writeSource(from.kind, bytes, doc.resume.lines, new Map([...words].map(([id, w]) => [id, joinDeeds(w)])));
  const name = await saveFile(pdfName(doc.resume.name, company).replace(/pdf$/, ending), ending, out.bytes);
  const order = `${doc.moved ? ' The parts keep their old order in this file.' : ''}${[...words.values()].some((w) => partsOf(w).some((p) => p.title)) ? ' The added project isn’t in it.' : ''}`;
  if (!name || !out.missed.length) return name && `Saved as ${name}${order && `.${order}`}`;
  const first = words.get(out.missed[0]!) ?? '', rest = out.missed.length - 1;
  return `Saved as ${name}. Change by hand: “${first.length > 60 ? `${first.slice(0, 58).trim()}…` : first}”${rest ? ` and ${String(rest)} more` : ''}${order && `.${order}`}`;
}

/** Recruiters see this name, so it leads with the person. */
export function pdfName(person: string, company = '', what = 'Resume'): string {
  const clean = (s: string): string => s.replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return `${[`${clean(person)} ${what}`.trim(), clean(company)].filter(Boolean).join(' - ').slice(0, 110)}.pdf`;
}
