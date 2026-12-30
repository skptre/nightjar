import { useRef, useState, type ReactNode } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { addMaterial, placeMaterial, readLink, readMaterial, removeMaterial, UNREAD, type Material, type Unread } from '@/studio/materials';
import { guessEntry } from '@/studio/passages';

const ACCEPT = '.pdf,.docx,.pptx,.txt,.md,application/pdf';

/**
 * Old resumes, reports, papers, slides, a GitHub project: what someone adds so the questions
 * about their lines come with answers to pick. Each says which job or project it is about.
 */
export function Materials({ materials, entries, onChange }: {
  materials: readonly Material[];
  /** Each job and project on the resume, with its lines, for guessing and for saying which. */
  entries: readonly { entry: string; lines: readonly string[] }[];
  onChange: (materials: Material[]) => void;
}): ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'link' | 'paste'>('none');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const keep = async (m: Omit<Material, 'id' | 'added' | 'entry'>): Promise<void> => {
    const saved = await addMaterial(db, { ...m, entry: guessEntry(m.text, entries) });
    onChange([...materials, saved]);
  };
  const fail = (why: Unread): void => { setNote(UNREAD[why]); if (why === 'scan') setMode('paste'); };
  const files = async (list: FileList | null): Promise<void> => {
    if (!list?.length) return;
    setBusy(true); setNote(null);
    try {
      for (const file of Array.from(list)) {
        const read = await readMaterial(file.name, new Uint8Array(await file.arrayBuffer()));
        if ('unread' in read) { fail(read.unread); continue; }
        await keep({ name: file.name, kind: read.kind, text: read.text });
      }
    } catch { toast('Couldn’t add that file. Please try again.', 'error'); } finally { setBusy(false); }
  };
  const link = async (): Promise<void> => {
    setBusy(true); setNote(null);
    try {
      const read = await readLink(value);
      if ('unread' in read) { fail(read.unread); return; }
      await keep({ name: read.name, kind: /github\.com/i.test(read.url) ? 'github' : 'page', url: read.url, text: read.text }); setValue(''); setMode('none');
    } finally { setBusy(false); }
  };
  const paste = async (): Promise<void> => {
    if (value.trim().length < 40) return;
    await keep({ name: 'Pasted text', kind: 'text', text: value.trim() }); setValue(''); setMode('none'); setNote(null);
  };
  const place = async (m: Material, entry: string): Promise<void> => { const moved = await placeMaterial(db, m, entry); onChange(materials.map((x) => (x.id === m.id ? moved : x))); };
  const drop = async (m: Material): Promise<void> => { await removeMaterial(db, m.id); onChange(materials.filter((x) => x.id !== m.id)); };
  return <div className="st-mats">
    {materials.length > 0 && <ul className="st-mat-list">{materials.map((m) => <li key={m.id}>
      <span className="st-mat-name" title={m.url ?? m.name}>{m.name}</span>
      <select aria-label={`What ${m.name} is about`} value={m.entry} onChange={(e) => void place(m, e.target.value)}>
        <option value="">Not sure</option>
        {entries.map((e) => <option key={e.entry} value={e.entry}>{e.entry.split(/ · |\s+\|\s+/)[0]}</option>)}
      </select>
      <button type="button" className="txt" aria-label={`Remove ${m.name}`} onClick={() => void drop(m)}>Remove</button>
    </li>)}</ul>}
    <div className="st-row">
      <button type="button" className="ghost" disabled={busy} onClick={() => input.current?.click()}>Add a file</button>
      <button type="button" className="ghost" disabled={busy} aria-pressed={mode === 'link'} onClick={() => { setMode(mode === 'link' ? 'none' : 'link'); setValue(''); setNote(null); }}>Add a link</button>
      <input ref={input} type="file" accept={ACCEPT} multiple hidden aria-label="Files about your work" onChange={(e) => { void files(e.target.files); e.target.value = ''; }} />
    </div>
    {mode === 'link' && <form className="st-row" onSubmit={(e) => { e.preventDefault(); void link(); }}>
      <input className="st-input" autoFocus aria-label="Link" placeholder="github.com/you/project, or your portfolio" value={value} onChange={(e) => setValue(e.target.value)} />
      <button type="submit" className="solid" disabled={busy || !value.trim()}>Add</button>
    </form>}
    {mode === 'link' && <p className="st-small">Nightjar opens that one page and reads its text. Nothing else is opened or sent.</p>}
    {mode === 'paste' && <form onSubmit={(e) => { e.preventDefault(); void paste(); }}>
      <textarea className="st-input" rows={4} autoFocus aria-label="Pasted text" placeholder="Paste the text here" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="st-row"><button type="submit" className="solid" disabled={value.trim().length < 40}>Add</button><button type="button" className="ghost" onClick={() => { setMode('none'); setValue(''); }}>Cancel</button></div>
    </form>}
    {note && <p className="st-p" role="status">{note}</p>}
    <p className="st-small">Files stay on this Mac. Only a sentence you choose to use goes to Claude.</p>
  </div>;
}
