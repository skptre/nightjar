import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { BOX, MORE, shortPlace, THINGS, type Memory } from '@/studio/remember';
import type { Passage } from '@/studio/passages';

/** The one screen: their own lines that don't say what came of them, then things people forget. Tap one and say it in a few words. All of it can be left alone. */
export function Remember({ lines: first = [], more = [], things = THINGS, folded = false, hints, places, onSend, children }: {
  lines?: readonly { id: string; text: string }[];
  /** Further lines, shown only when asked for. */
  more?: readonly { id: string; text: string }[];
  things?: typeof THINGS;
  /** The things people forget wait behind one button instead of filling the screen. */
  folded?: boolean;
  /** Sentences from their own files that may say what came of a line, by line. */
  hints?: ReadonlyMap<string, readonly Passage[]>;
  places: readonly string[]; onSend: (told: Memory[]) => void; children: ReactNode;
}): ReactNode {
  const [all, setAll] = useState(false), [open, setOpen] = useState(!folded);
  const lines = all ? [...first, ...more] : first;
  // Each line of theirs tapped, with the words for it.
  const [own, setOwn] = useState<ReadonlyMap<string, string>>(new Map());
  const say = (id: string, said: string | null): void => setOwn((s) => { const n = new Map(s); if (said === null) n.delete(id); else n.set(id, said); return n; });
  // Each thing tapped, with every place it happened and the words for it.
  const [on, setOn] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  const put = (thing: string, at: ReadonlyMap<string, string> | null): void => setOn((s) => { const n = new Map(s); if (at) n.set(thing, at); else n.delete(thing); return n; });
  // Once it has a place the others step aside, until another is wanted.
  const [wide, setWide] = useState<string | null>(null);
  const told = [...[...own].map(([line, said]): Memory => ({ thing: '', place: '', line, said: said.trim() })), ...[...on].flatMap(([thing, at]) => [...at].map(([place, said]): Memory => ({ thing, place, said: said.trim() })))].filter((m) => m.said);
  const enter = (e: KeyboardEvent): void => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (told.length) onSend(told); } };
  return <form onSubmit={(e) => { e.preventDefault(); if (told.length) onSend(told); }}>
    <ul className="st-things">
      {lines.map(({ id, text }) => { const said = own.get(id); return <li key={id} className="st-own">
        <button type="button" className="st-line" aria-pressed={said !== undefined} onClick={() => say(id, said === undefined ? '' : null)}>{text}</button>
        {said === undefined && hints?.get(id)?.map((p) => <button key={p.text} type="button" className="st-hint" title={`From ${p.from}. Use it only if it was your work.`} onClick={() => say(id, p.text.length > 240 ? `${p.text.slice(0, 237)}…` : p.text)}>
          <small>From {p.from}</small><span>{p.text.length > 170 ? `${p.text.slice(0, 167)}…` : p.text}</span><em>Use</em>
        </button>)}
        {said !== undefined && <div className="st-where"><textarea rows={1} autoFocus aria-label={text} placeholder={MORE} value={said} maxLength={240} onChange={(e) => say(id, e.target.value)} onKeyDown={enter} /></div>}
      </li>; })}
      {!all && more.length > 0 && <li><button type="button" className="txt" onClick={() => setAll(true)}>{`${String(more.length)} more`}</button></li>}
      {lines.length > 0 && things.length > 0 && (open ? <li className="st-else">Anything not on here?</li> : <li><button type="button" className="txt" onClick={() => setOpen(true)}>Something else</button></li>)}
      {(open ? things : []).map(({ id, text }) => {
        const at = on.get(id);
        return <li key={id}>
          <button type="button" className="st-chip" aria-pressed={Boolean(at)} onClick={() => put(id, at ? null : new Map())}>{text}</button>
          {at && <div className="st-where" role="group" aria-label={`Where: ${text}`}>
            {places.filter((p) => !at.size || wide === id || at.has(p)).map((p) => <button key={p} type="button" className="st-place" aria-pressed={at.has(p)} title={p} onClick={() => { const n = new Map(at); if (!n.delete(p)) n.set(p, ''); put(id, n); setWide(null); }}>{shortPlace(p, places)}</button>)}
            {at.size > 0 && wide !== id && at.size < places.length && <button type="button" className="st-place" aria-label={`Add a place: ${text}`} onClick={() => setWide(id)}>Add</button>}
            {[...at].map(([p, said]) => <textarea key={p} rows={1} autoFocus aria-label={`${text}, ${p}`} placeholder={at.size > 1 ? `${shortPlace(p, places)}: ${BOX.toLowerCase()}` : BOX} value={said} maxLength={240} onChange={(e) => put(id, new Map(at).set(p, e.target.value))} onKeyDown={enter} />)}
          </div>}
        </li>;
      })}
    </ul>
    <div className="st-row"><button type="submit" className="solid" disabled={!told.length}>Next</button>{children}</div>
  </form>;
}
