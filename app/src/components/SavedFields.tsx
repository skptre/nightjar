import { useEffect, useRef, useState } from 'react';
import { isDay, laterChoices } from '@/lib/dates';
import { useAutosave, type SaveStatus } from '@/hooks/useAutosave';

type Save = (value: string) => Promise<boolean>;

/** On a Mac an empty date field shows today's date, which reads as an answer. This says "No date" until it's being filled in. */
export function DateBox({ empty, children }: { empty: boolean; children: React.ReactNode }): React.ReactNode {
  return <span className={`date-box ${empty ? 'undated' : ''}`}>{children}</span>;
}

/** The same quiet confirmation next to every field that saves itself. */
export function SaveNote({ status, onRetry }: { status: SaveStatus; onRetry?: () => void }): React.ReactNode {
  return <span className={`save-note ${status}`} role="status">
    {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : status === 'error'
      ? <>Couldn’t save{onRetry && <> · <button type="button" onClick={onRetry}>Try again</button></>}</> : ''}
  </span>;
}

/** One line of text. Saves when you pause, press Enter or leave; Escape puts back the last saved text. */
export function TextField({ id, name, label, value, placeholder, onSave, wide }: {
  id: string; name: string; label: string; value: string | null; placeholder: string; onSave: Save; wide?: boolean;
}): React.ReactNode {
  const field = useAutosave({ id, value: value ?? '', save: onSave });
  return <div className={`field ${wide ? 'full' : ''}`}>
    <div className="field-top"><label className="flab" htmlFor={id}>{name}</label><SaveNote status={field.status} onRetry={field.flush} /></div>
    <input id={id} className="fld sm" aria-label={label} value={field.draft} placeholder={placeholder} autoComplete="off"
      onChange={e => field.setDraft(e.target.value)} onBlur={field.flush}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); field.revert(); } }} />
  </div>;
}

export function NotesField({ id, label, value, onSave }: { id: string; label: string; value: string | null; onSave: Save }): React.ReactNode {
  const field = useAutosave({ id, value: value ?? '', save: onSave });
  return <div className="field full">
    <div className="field-top"><label className="flab" htmlFor={id}>Notes</label><SaveNote status={field.status} onRetry={field.flush} /></div>
    <textarea id={id} className="fld notes" aria-label={label} value={field.draft} onChange={e => field.setDraft(e.target.value)} onBlur={field.flush}
      placeholder="People you spoke with, questions to ask, things to remember…" />
  </div>;
}

/**
 * A date the user can type. Date inputs report every keystroke, so typing 2027
 * passes through the years 0002, 0020 and 0202. The draft stays here until it is
 * a whole, sensible day; anything else goes back to the last saved date on blur.
 */
export function DateField({ id, name, label, value, onSave, className = '', quick = false }: {
  id: string; name: string; label: string; value: string; onSave: Save; className?: string;
  /** Offer tomorrow, in 3 days and next week. */
  quick?: boolean;
}): React.ReactNode {
  const [draft, setDraft] = useState(value);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [problem, setProblem] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  const stored = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saver = useRef(onSave);
  saver.current = onSave;
  useEffect(() => {
    if (value === stored.current) return;
    if (latest.current === stored.current) { latest.current = value; setDraft(value); }
    stored.current = value;
  }, [value]);

  const commit = (): void => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const next = latest.current;
    if (next === stored.current || (next && !isDay(next))) return;
    const before = stored.current;
    stored.current = next;
    setStatus('saving');
    void saver.current(next).catch(() => false).then(ok => {
      if (!ok) stored.current = before;
      setStatus(ok ? 'saved' : 'error');
    });
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);

  const change = (next: string): void => {
    // An empty value while typing means "not a whole date yet", not "clear it".
    setDraft(next);
    latest.current = next || stored.current;
    setProblem(false);
    setStatus('idle');
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (isDay(next)) timer.current = setTimeout(() => commitRef.current(), 700);
  };
  const leave = (): void => {
    const el = input.current;
    if (el && el.value === '' && !el.validity.badInput) latest.current = '';
    else if (el && (el.validity.badInput || !isDay(el.value))) {
      latest.current = stored.current;
      if (el.validity.badInput) el.value = '';
      setDraft(stored.current);
      setProblem(true);
      return;
    }
    commit();
  };
  const jump = (day: string): void => { latest.current = day; setDraft(day); setProblem(false); commit(); };
  return <div className={`field ${className}`}>
    <div className="field-top"><label className="flab" htmlFor={id}>{name}</label>
      {problem ? <span className="save-note error" role="status">Use a full date, like 12/30/2026</span> : <SaveNote status={status} onRetry={commit} />}</div>
    <DateBox empty={!draft}><input ref={input} id={id} className="fld sm" type="date" min="2000-01-01" max="2100-12-31" aria-label={label} value={draft}
      onChange={e => change(e.target.value)} onBlur={leave} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></DateBox>
    {quick && <div className="date-quick" role="group" aria-label={`Quick dates for ${label}`}>{laterChoices().map(([when, day]) =>
      <button key={when} type="button" className="txt" aria-pressed={draft === day} onClick={() => jump(day)}>{when}</button>)}</div>}
  </div>;
}
