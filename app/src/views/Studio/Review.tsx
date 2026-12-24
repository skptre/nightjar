import { useEffect, useState, type ReactNode } from 'react';
import type { Suggestion } from '@/studio/flow';
import type { ResumeDocument } from '@/studio/document';
import { uses, type Fact } from '@/studio/verify';
import type { Edit } from '@/studio/store';
import { End, Say, Voice } from './Desk';
import type { Mark, Place } from './stage';
import type { useReview } from './useReview';

type Api = ReturnType<typeof useReview>;

/** The page keeps count: what is improved, and what is still to come. The line in hand has its own light. */
export function reviewMarks(edits: readonly Edit[], at: number, done: boolean): Map<string, Mark> {
  const out = new Map<string, Mark>();
  for (const e of edits) if (e.state !== 'reverted') out.set(e.line, e.state === 'kept' ? 'kept' : 'wait');
  if (!done && edits[at]) out.delete(edits[at].line);
  return out;
}
export const reviewPlace = (review: Api): Place => review.phase === 'done' ? 'beside' : 'under';

/** Where the new words come from: what the person said, or what the job asks for. */
function Source({ edit, facts, original }: { edit: Suggestion; facts: readonly Fact[]; original: string }): ReactNode {
  const said = facts.filter((f) => f.source === 'answer' && f.topic !== 'edit' && edit.facts.includes(f.id) && (f.line === edit.line || uses(edit.after, f)));
  return <div className="st-src">
    {edit.before !== edit.after && <p><b>Before</b><span>{edit.before}</span></p>}
    {said.map((f) => <p key={f.id}><b>You said</b><span>{f.topic === 'skill' ? f.text.replace(/^Has used (.+?)\.(?:\s+|$)(.*)$/s, (_, name: string, words: string) => words || `Yes, you’ve worked with ${name}`) : f.text}</span></p>)}
    {edit.for && edit.by === 'claude' && <p><b>Job asks</b><span>{edit.for}</span></p>}
    {edit.before !== original && edit.before === edit.after && <p><b>Original</b><span>{original}</span></p>}
  </div>;
}

/** The card while changes play on the page. */
export function Review({ review, doc, facts, voice, children }: { review: Api; doc: ResumeDocument; facts: readonly Fact[]; voice: string; children: ReactNode }): ReactNode {
  const { edits, at, phase, error } = review, edit = edits[at];
  // What they asked for comes back if it couldn't be done, to be put another way.
  const [asked, setAsked] = useState({ line: '', text: '' });
  const live = { review, phase };
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === 'z' && !e.shiftKey) { if (live.review.canUndo) { e.preventDefault(); live.review.undo(); } return; }
      if (e.metaKey || e.ctrlKey || e.altKey || live.phase !== 'choose') return;
      const act = k === 'r' ? live.review.revert : k === 'e' ? () => live.review.edit() : k === 'enter' && !(e.target instanceof HTMLButtonElement) ? live.review.keep : null;
      if (act) { e.preventDefault(); act(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const own = edit?.by === 'you' && edit.before === edit.after;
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
          <Source edit={edit} facts={facts} original={doc.resume.blocks.get(edit.line)?.text ?? ''} />
          <div className="st-row">
            <span className="st-choice" style={phase === 'choose' ? undefined : { visibility: 'hidden', opacity: 0 }}>
              <button type="button" className="solid" title="Keep (Enter)" onClick={review.keep}>Keep</button>
              <button type="button" className="ghost" title="Revert (R)" onClick={review.revert}>Revert</button>
              <button type="button" className="ghost" title="Edit (E)" onClick={() => review.edit()}>Edit</button>
            </span>
            <End at={at} of={own ? 0 : edits.length}>{undo}</End>
          </div>
        </>}
    </div>}
  </>;
}
