import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { Suggestion } from '@/studio/flow';
import type { ResumeDocument } from '@/studio/document';
import { uses, type Fact } from '@/studio/verify';
import type { Edit } from '@/studio/store';
import { End, Say, Voice } from './Desk';
import type { Word } from '@/studio/pdf/pdf-text';
import { compareWords, type Mark, type Place } from './stage';
import type { useReview } from './useReview';

type Api = ReturnType<typeof useReview>;

/** Every change that was kept has a light on the page, so it can be found and put back. */
export function reviewMarks(edits: readonly Edit[]): Map<string, Mark> {
  const out = new Map<string, Mark>();
  edits.forEach((e) => { if (e.state === 'kept' && e.after !== e.before) out.set(e.line, 'kept'); });
  return out;
}
export const reviewPlace = (review: Api): Place => review.phase === 'done' ? 'beside' : 'under';

/** What the line said, with the words that went crossed out. */
function Was({ before, after, list }: { before: string; after: string; /** Moving a skill isn't cutting it. */ list: boolean }): ReactNode {
  const word = (text: string): Word => ({ text }) as Word, split = (t: string): Word[] => t.split(/\s+/).filter(Boolean).map(word);
  const old = split(before), gone = new Set(compareWords(old, split(after), list).flatMap((m) => (m.kind === 'del' ? [m.from] : []))), runs: { cut: boolean; words: string[] }[] = [];
  // A lone "&" or "–" goes with the words around it.
  old.forEach((w, i) => { const cut = /[\p{L}\d]/u.test(w.text) ? gone.has(w) : gone.has(old[i - 1] ?? w) && gone.has(old[i + 1] ?? w), last = runs.at(-1); if (last?.cut === cut) last.words.push(w.text); else runs.push({ cut, words: [w.text] }); });
  return <span>{runs.map((r, i) => <Fragment key={i}>{i > 0 && ' '}{r.cut ? <del>{r.words.join(' ')}</del> : r.words.join(' ')}</Fragment>)}</span>;
}

/** Where the new words come from: what the person said, or what the job asks for. */
function Source({ edit, facts, original, list }: { list: boolean; edit: Suggestion; facts: readonly Fact[]; original: string }): ReactNode {
  const said = facts.filter((f) => f.source === 'answer' && f.topic !== 'edit' && edit.facts.includes(f.id) && (f.line === edit.line || uses(edit.after, f)));
  return <div className="st-src">
    {edit.before !== edit.after && <p><b>Before</b><Was before={edit.before} after={edit.after} list={list} /></p>}
    {said.map((f) => <p key={f.id}><b>You said</b><span>{f.topic === 'skill' ? f.text.replace(/^Has used (.+?)\.(?:\s+|$)(.*)$/s, (_, name: string, words: string) => words || `Yes, you’ve worked with ${name}`) : f.text}</span></p>)}
    {edit.for && edit.by === 'claude' && <p><b>Job asks</b><span>{edit.for}</span></p>}
    {edit.before !== original && edit.before === edit.after && <p><b>Original</b><span>{original}</span></p>}
  </div>;
}

/** The card beside the change in hand. */
export function Review({ review, doc, facts, voice, children }: { review: Api; doc: ResumeDocument; facts: readonly Fact[]; voice: string; children: ReactNode }): ReactNode {
  const { edits, at, phase, error } = review, edit = edits[at];
  // What they asked for comes back if it couldn't be done, to be put another way.
  const [asked, setAsked] = useState({ line: '', text: '' });
  const [detail, setDetail] = useState({ line: '', text: '' });
  const tell = (): void => { const text = detail.text.trim(); if (text) { setDetail({ line: '', text: '' }); review.add(text); } };
  /** Waiting for a yes or no. Nobody has to sit through the motion to answer. */
  const open = edit?.state === 'open' && edit.after !== edit.before && (phase === 'playing' || phase === 'decide'), left = edits.filter((e) => e.state === 'open').length;
  const live = { review, phase, open, many: left > 1 };
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === 'z' && !e.shiftKey) { if (live.review.canUndo) { e.preventDefault(); live.review.undo(); } return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const onButton = e.target instanceof HTMLButtonElement;
      if (live.open) {
        const act = k === 'k' || (k === 'enter' && !onButton) ? () => live.review.decide(true) : k === 'r' ? () => live.review.decide(false) : k === 'e' ? live.review.edit : k === 'a' && live.many ? live.review.keepAll : null;
        if (act) { e.preventDefault(); act(); }
        return;
      }
      if (live.phase !== 'look') return;
      const act = k === 'r' ? live.review.swap : k === 'e' ? live.review.edit : k === 'escape' || (k === 'enter' && !onButton) ? live.review.close : null;
      if (act) { e.preventDefault(); act(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const undo = review.canUndo && <button type="button" className="txt" title="Undo (⌘Z)" onClick={review.undo}>Undo</button>;
  const again = (): void => { const text = asked.text.trim(); if (edit && text) { setAsked({ line: edit.line, text }); review.wish(text); } };
  if (phase === 'done') return children;
  return <>
    <Voice text={voice} />
    {edit && <div className="st-acts" key={`${edit.line}-${phase === 'edit' ? 'edit' : phase === 'busy' ? 'busy' : 'read'}`}>
      {phase === 'edit' ? <>
        <Say label="Your own words" initial={edit.after} rows={2} action="Save" onSend={review.write}
          extra={<>
            <div className="st-ask"><input aria-label="What to change" placeholder="Or say what to change" value={asked.line === edit.line ? asked.text : ''} maxLength={600} onChange={(e) => setAsked({ line: edit.line, text: e.target.value })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); again(); } }} />
              <button type="button" className="txt" disabled={asked.line !== edit.line || !asked.text.trim()} onClick={again}>Rewrite</button></div>
            {error && <p className="st-err" role="alert">{error}</p>}
          </>}><button type="button" className="ghost" onClick={review.cancel}>Back</button></Say>
      </> : phase === 'busy' ? <div className="st-row"><button type="button" className="ghost" onClick={review.cancel}>Stop</button></div>
        : <>
          <Source edit={edit} facts={facts} list={doc.resume.lines.find((l) => l.id === edit.line)?.kind === 'list'} original={doc.resume.blocks.get(edit.line)?.text ?? ''} />
          {edit.gap && phase === 'look' && edit.state === 'kept' && <div className="st-ask box">
              <textarea aria-label="Add a detail" rows={edit.gap.length > 54 ? 2 : 1} placeholder={edit.gap} value={detail.line === edit.line ? detail.text : ''} maxLength={600} onChange={(e) => setDetail({ line: edit.line, text: e.target.value })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); tell(); } }} />
              <button type="button" className="txt" disabled={detail.line !== edit.line || !detail.text.trim()} onClick={tell}>Add</button></div>}
          <div className="st-row">
            {open ? <>
              <button type="button" className="solid" title="Keep (Enter)" onClick={() => review.decide(true)}>Keep</button>
              <button type="button" className="ghost" title="Revert (R)" onClick={() => review.decide(false)}>Revert</button>
              <button type="button" className="ghost" title="Edit (E)" onClick={review.edit}>Edit</button>
              <End at={edits.length - left} of={edits.length}>{phase === 'decide' && undo}{left > 1 && <button type="button" className="txt" title="Keep all (A)" aria-keyshortcuts="A" onClick={review.keepAll}>Keep all</button>}</End>
            </> : phase === 'look' ? <>
              <button type="button" className="solid" title={edit.state === 'reverted' ? 'Redo (R)' : 'Revert (R)'} onClick={review.swap}>{edit.state === 'reverted' ? 'Redo' : 'Revert'}</button>
              <button type="button" className="ghost" title="Edit (E)" onClick={review.edit}>Edit</button>
              <button type="button" className="ghost" title={`${left ? 'Next' : 'Done'} (Enter)`} onClick={review.close}>{left ? 'Next' : 'Done'}</button>
              <End>{undo}</End>
            </> : null}
          </div>
        </>}
    </div>}
  </>;
}
