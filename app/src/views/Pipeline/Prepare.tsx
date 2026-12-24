import { useEffect, useMemo, useState } from 'react';
import { parseHighlights } from '@/details/highlights';
import { useAutosave } from '@/hooks/useAutosave';
import { SaveNote } from '@/components/SavedFields';
import { useDatabase } from '@/providers/DatabaseProvider';

const QUESTIONS = 'Questions to ask them';

function PrepLine({ postingId, line, value, onSave }: { postingId: string; line: string; value: string; onSave: (line: string, note: string) => Promise<boolean> }): React.ReactNode {
  const id = `prep-${postingId}-${line}`;
  const field = useAutosave({ id, value, save: (note) => onSave(line, note) });
  return <li>
    <div className="field-top"><label htmlFor={id}>{line}</label><SaveNote status={field.status} onRetry={field.flush} /></div>
    <textarea id={id} className="fld notes" value={field.draft} onChange={(e) => field.setDraft(e.target.value)} onBlur={field.flush}
      placeholder={line === QUESTIONS ? 'What would you want to know before saying yes?' : 'A time you did this…'} />
  </li>;
}

/** What the posting asks for, each with room for the user's own example. */
export function Prepare({ row }: { row: { id: string; company: string; data: string } }): React.ReactNode {
  const { db } = useDatabase();
  const [notes, setNotes] = useState<Map<string, string> | null>(null);
  const asked = useMemo(() => {
    try { const h = parseHighlights((JSON.parse(row.data) as { highlights?: unknown }).highlights); const wants = h?.looks_for ?? []; return wants.length > 2 ? wants : [...wants, ...h?.responsibilities ?? []]; } catch { return []; }
  }, [row.data]);
  useEffect(() => {
    let left = false;
    void db.query<{ line: string; note: string }>('SELECT line, note FROM prep_notes WHERE posting_id = ? ORDER BY id', [row.id])
      .then((found) => { if (!left) setNotes(new Map(found.map((item) => [item.line, item.note]))); }).catch(() => { if (!left) setNotes(new Map()); });
    return () => { left = true; };
  }, [db, row.id]);
  const save = async (line: string, note: string): Promise<boolean> => {
    try {
      if (note.trim()) await db.run('INSERT INTO prep_notes (posting_id, line, note) VALUES (?, ?, ?) ON CONFLICT(posting_id, line) DO UPDATE SET note = excluded.note', [row.id, line, note]);
      else await db.run('DELETE FROM prep_notes WHERE posting_id = ? AND line = ?', [row.id, line]);
      return true;
    } catch { return false; }
  };
  if (!notes) return null;
  // What was written stays, even when the posting's wording has moved on.
  const lines = [...new Set([...asked, ...[...notes.keys()].filter((line) => line !== QUESTIONS), QUESTIONS])];
  return <section className="full prep" aria-label={`Interview notes for ${row.company}`}>
    <h3 className="flab">{asked.length ? 'What they asked for, and your example of each' : 'Interview notes'}</h3>
    <ul>{lines.map((line) => <PrepLine key={line} postingId={row.id} line={line} value={notes.get(line) ?? ''} onSave={save} />)}</ul>
  </section>;
}
