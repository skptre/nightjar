import type { ReactNode } from 'react';
import { useToast } from '@/components/Toast';
import { useDatabase } from '@/providers/DatabaseProvider';
import type { ResumeDocument } from '@/studio/document';
import { KIND_NAMES } from '@/studio/source/source';
import type { SavedResume } from '@/studio/store';
import { saveSource } from './save-pdf';

/** Saves the Word or LaTeX file with the same changes. Only there when one was added. */
export function SaveSource({ saved, doc, words, company = '' }: { saved: SavedResume; doc: ResumeDocument; words: ReadonlyMap<string, string> | (() => ReadonlyMap<string, string>); company?: string }): ReactNode {
  const { db } = useDatabase(), { toast } = useToast(), from = saved.setup.source;
  if (!from) return null;
  const name = KIND_NAMES[from.kind];
  return <button type="button" className="ghost" onClick={() => { void saveSource(db, saved, doc, typeof words === 'function' ? words() : words, company).then((said) => { if (said) toast(said); }).catch(() => toast(`Couldn’t save the ${name} file. Please try again.`, 'error')); }}>Save {name}</button>;
}
