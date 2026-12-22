import { useCallback, useEffect, useRef, useState } from 'react';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// Drafts that couldn't be written, kept for the session so closing the row or
// leaving the page never throws away what someone typed.
const unsaved = new Map<string, string>();
/** Tests share one module instance. */
export function clearUnsavedDrafts(): void { unsaved.clear(); }

interface AutosaveOptions {
  /** Identifies the field, e.g. "notes:<id>". */
  id: string;
  value: string;
  /** Resolves true once the value is stored. */
  save: (value: string) => Promise<boolean>;
  delay?: number;
}

/**
 * A text draft that saves itself: shortly after typing stops, on blur, when the
 * field goes away, and when the window is hidden. Writes run one at a time, in order.
 */
export function useAutosave({ id, value, save, delay = 600 }: AutosaveOptions): {
  draft: string; setDraft: (value: string) => void; status: SaveStatus; flush: () => void; revert: () => void;
} {
  const [draft, setShown] = useState(() => unsaved.get(id) ?? value);
  const [status, setStatus] = useState<SaveStatus>(() => unsaved.has(id) ? 'error' : 'idle');
  const latest = useRef(draft);
  const stored = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const saver = useRef(save);
  saver.current = save;

  const flush = useCallback((): void => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    chain.current = chain.current.then(async () => {
      const next = latest.current;
      if (next === stored.current) return;
      setStatus('saving');
      let ok = false;
      try { ok = await saver.current(next); } catch { /* reported below */ }
      if (ok) {
        stored.current = next;
        unsaved.delete(id);
        if (latest.current === next) setStatus('saved');
      } else {
        unsaved.set(id, latest.current);
        setStatus('error');
      }
    });
  }, [id]);

  const setDraft = useCallback((next: string): void => {
    latest.current = next;
    setShown(next);
    setStatus(current => current === 'error' ? current : 'idle');
    if (unsaved.has(id)) unsaved.set(id, next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, delay);
  }, [delay, flush, id]);

  const revert = useCallback((): void => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    latest.current = stored.current;
    unsaved.delete(id);
    setShown(stored.current);
    setStatus('idle');
  }, [id]);

  // A value changed elsewhere replaces the draft only when nothing is being typed.
  useEffect(() => {
    if (value === stored.current) return;
    if (latest.current === stored.current) { latest.current = value; setShown(value); }
    stored.current = value;
  }, [value]);

  useEffect(() => {
    const onHide = (): void => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  return { draft, setDraft, status, flush, revert };
}
