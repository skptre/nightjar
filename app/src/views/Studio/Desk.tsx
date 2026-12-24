import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Panel } from '@/motion/Panel';
import { Stage, type Mark, type Place } from './stage';

/** What is going on. The desk takes its colour: blue while reading, amber while deciding, green once it's done. */
export type Mood = 'rest' | 'read' | 'choose' | 'done';

/** The page has the whole desk. One card goes with it, next to whatever it is about. */
export function Desk({ children, about, action, onReady, onLine, label, mood, place, marks, pick = false }: {
  children: ReactNode; about?: ReactNode; action?: ReactNode; onReady: (stage: Stage) => void; onLine: (id: string) => void; label: string; mood: Mood; place: Place;
  marks: ReadonlyMap<string, Mark>; pick?: boolean;
}): ReactNode {
  const host = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const line = useRef(onLine); line.current = onLine;
  const ready = useRef(onReady); ready.current = onReady;
  useLayoutEffect(() => {
    const made = new Stage(host.current!, (id) => line.current(id));
    made.hold(card.current!, inner.current!);
    setStage(made); ready.current(made);
    return () => made.destroy();
  }, []);
  useLayoutEffect(() => { stage?.stand(place); }, [stage, place]);
  useEffect(() => { stage?.paint(marks); }, [stage, marks]);
  useEffect(() => { stage?.pickable(pick); }, [stage, pick]);
  return <Panel className="st-panel" aria-label={label}>
    <div ref={host} className={`st-left st-room ${mood}`} />
    {about && place !== 'beside' && <div className={`st-about ${place}`}>{about}</div>}
    {action && <div className="st-corner">{action}</div>}
    <div ref={card} className={`st-card ${place}`}><div ref={inner}>{about && place === 'beside' && <div className="st-about">{about}</div>}{children}</div></div>
  </Panel>;
}

export function Voice({ text }: { text: string }): ReactNode {
  return <p className="st-voice" role="status"><span key={text}>{text}</span></p>;
}

/** The far end of the card's bottom edge: how far along, and the way back. */
export function End({ at = 0, of = 0, children }: { at?: number; of?: number; children?: ReactNode }): ReactNode {
  return <span className="st-end">{children}{of > 1 && <span className="tnum">{Math.min(at + 1, of)} of {of}</span>}</span>;
}

/** A text box that starts focused and sends on Enter. */
export function Say({ label, focus = true, initial = '', placeholder, rows = 1, long = false, onSend, action, busy = false, extra, children }: { label: string; focus?: boolean; initial?: string; placeholder?: string; rows?: number; long?: boolean; onSend: (text: string) => void; action: string; busy?: boolean; extra?: ReactNode; children?: ReactNode }): ReactNode {
  const [text, setText] = useState(initial);
  const field = useCallback((el: HTMLTextAreaElement | null) => { if (!el || !focus) return; el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }, [focus]);
  const send = (): void => { const t = text.trim(); if (t && !busy) onSend(t); };
  return <form onSubmit={(e) => { e.preventDefault(); send(); }}>
    <textarea ref={field} className="st-field" rows={rows} value={text} aria-label={label} placeholder={placeholder} maxLength={long ? 40_000 : 600} disabled={busy}
      onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
    {extra}
    <div className="st-row"><button type="submit" className="solid" disabled={busy || !text.trim()}>{action}</button>{children}</div>
  </form>;
}
