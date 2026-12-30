import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isTyping } from '@/lib/shortcuts';
import type { Question } from '@/studio/questions';
import { Say } from './Desk';

/** A card about one line: tap what is true. Typing is there for anything else, and never needed. */
export function Tap({ question, none = false, onSend, onSkip, children }: { question: Question; /** Nothing tapped is an answer too, and there is nothing to add in words. */ none?: boolean; onSend: (tapped: { text: string; said: string }[], typed: string) => void;
  /** Enter with nothing tapped or typed skips the card, so a run of cards can be gone through with the keyboard alone. */
  onSkip?: () => void; children: ReactNode; }): ReactNode {
  // What was tapped, and the detail given with it.
  const [on, setOn] = useState<ReadonlyMap<string, string>>(new Map());
  const [text, setText] = useState('');
  const { picks = [], options } = question;
  const flip = (p: string): void => setOn((s) => { const n = new Map(s); if (!n.delete(p)) n.set(p, ''); return n; });
  const only = (o: string): void => setOn((s) => (s.has(o) ? new Map() : new Map([[o, '']])));
  const ready = none || on.size > 0 || text.trim() !== '';
  const send = (): void => { if (ready) onSend([...on].map(([t, said]) => ({ text: t, said })), text); };
  const enter = (e: KeyboardEvent): void => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } };
  // 1 to 9 tap the chips in order; Enter sends what was tapped, or skips when nothing was.
  const form = useRef<HTMLFormElement>(null);
  const live = useRef({ picks, options, on, text, send, onSkip, flip, only }); live.current = { picks, options, on, text, send, onSkip, flip, only };
  const chips = picks.length || options.length;
  useEffect(() => {
    if (!chips) return;
    const key = (e: globalThis.KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || isTyping(e.target as Element | null)) return;
      const l = live.current, n = /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
      if (n >= 0) {
        const pick = l.picks[n]?.text, option = l.picks.length ? undefined : l.options[n];
        if (pick !== undefined) { e.preventDefault(); l.flip(pick); } else if (option !== undefined) { e.preventDefault(); l.only(option); }
        return;
      }
      // A focused button in the card answers Enter itself.
      if (e.key !== 'Enter' || (e.target instanceof HTMLButtonElement && form.current?.contains(e.target))) return;
      e.preventDefault();
      if (l.on.size > 0 || l.text.trim()) l.send(); else l.onSkip?.();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [chips]);
  if (!chips) return <Say label={question.ask} rows={2} {...(question.hint ? { placeholder: question.hint } : {})} action="Next" onSend={(t) => onSend([], t)}>{children}</Say>;
  return <form ref={form} onSubmit={(e) => { e.preventDefault(); send(); }}>
    <div className="st-chips">
      {picks.map((p, i) => <span key={p.text} className="st-tap">
        <button type="button" className="st-chip" aria-pressed={on.has(p.text)} aria-keyshortcuts={i < 9 ? String(i + 1) : undefined} onClick={() => flip(p.text)}>{p.text}</button>
        {p.more && on.has(p.text) && <input autoFocus aria-label={`${p.text}: ${p.more}`} placeholder={p.more} value={on.get(p.text)} maxLength={160} onChange={(e) => setOn((s) => new Map(s).set(p.text, e.target.value))} onKeyDown={enter} />}
      </span>)}
      {!picks.length && options.map((o, i) => <button key={o} type="button" className="st-chip" aria-pressed={on.has(o)} aria-keyshortcuts={i < 9 ? String(i + 1) : undefined} onClick={() => only(o)}>{o}</button>)}
    </div>
    {!none && <div className="st-ask box"><textarea aria-label="Anything else" rows={1} placeholder={question.hint} value={text} maxLength={600} onChange={(e) => setText(e.target.value)} onKeyDown={enter} /></div>}
    <div className="st-row"><button type="submit" className="solid" title="Next (Enter)" disabled={!ready}>Next</button>{children}</div>
  </form>;
}
