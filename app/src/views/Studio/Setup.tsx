import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { ENGINE_ERRORS, EngineError, type Engine, type EngineState } from '@/studio/engine';
import { fieldOf, sortByRule, sortLines, writeMain, type Sorted } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import { PROMPT_VERSION } from '@/studio/prompts';
import { saysNothing } from '@/studio/questions';
import type { ResumeDocument } from '@/studio/document';
import { MAIN, removeAnswer, saveAnswer, saveSetup, saveVersion, toFacts, wordsOf, type Answer, type Edit, type SavedResume, type Version } from '@/studio/store';
import { Connect } from './Connect';
import { Desk, End, Say, Voice } from './Desk';
import { Review, reviewMarks, reviewPlace } from './Review';
import { pdfName, savePdf } from './save-pdf';
import type { Mark, Place, Stage } from './stage';
import { useReview } from './useReview';

type Step = 'scan' | 'found' | 'ask' | 'connect' | 'write' | 'failed' | 'review';
const EMPTY: ReadonlyMap<string, string> = new Map();
const many = (n: number, one: string, more = `${one}s`): string => `${String(n)} ${n === 1 ? one : more}`;

/** Reads the resume, asks what only its owner knows, then improves it line by line. */
export function Setup({ doc, saved, main, answers, engine, onSaved, onAnswers, onVersion, onLeave }: {
  doc: ResumeDocument; saved: SavedResume; main: Version | null; answers: Answer[]; engine: Engine;
  onSaved: (saved: SavedResume) => void; onAnswers: (answers: Answer[]) => void; onVersion: (version: Version) => void; onLeave: () => void;
}): ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const [stage, setStage] = useState<Stage | null>(null);
  const [step, setStep] = useState<Step>(() => main ? 'review' : saved.setup.step === 'read' || !saved.setup.sorted ? 'scan' : saved.setup.step === 'ask' ? 'ask' : 'write');
  const [voice, setVoice] = useState('Reading your resume');
  const [sorted, setSorted] = useState<Sorted | null>(saved.setup.sorted ?? null);
  const [at, setAt] = useState(0);
  const [state, setState] = useState<EngineState>('ready');
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  const lines = useMemo(() => judgeResume(doc.resume.lines), [doc]);
  const facts = useMemo(() => toFacts(answers, doc.resume.lines), [answers, doc]);
  const latest = useRef({ saved, main, answers, facts, sorted }); latest.current = { saved, main, answers, facts, sorted };

  const setup = useCallback((next: SavedResume['setup']): void => {
    const now = { ...latest.current.saved, setup: next };
    latest.current.saved = now; onSaved(now);
    saveSetup(db, now.id, next).catch(() => toast('Couldn’t save your place. Please try again.', 'error'));
  }, [db, onSaved, toast]);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const saveEdits = useCallback((edits: Edit[]): void => {
    // One after another, so an older list can't land on top of a newer one.
    chain.current = chain.current.then(async () => {
      const old = latest.current.main;
      const next = await saveVersion(db, old ? { ...old, edits } : { resumeId: latest.current.saved.id, postingId: MAIN, label: '', edits, fileId: null });
      latest.current.main = next; onVersion(next);
      if (edits.every((e) => e.state !== 'open') && latest.current.saved.setup.step !== 'done') setup({ ...latest.current.saved.setup, step: 'done' });
    }).catch(() => toast('Couldn’t save that change. Please try again.', 'error'));
  }, [db, onVersion, setup, toast]);
  const review = useReview({ doc, engine, facts, base: EMPTY, onChange: saveEdits, say: setVoice });
  const start = useRef(review.start); start.current = review.start;

  // Changes to go through once the review is up. Starting them sooner would be undone when the step before cleans up after itself.
  const ready = useRef<Edit[]>(main?.edits ?? []);

  // Questions still open: a line answered before, even in an older resume, isn't asked about again.
  const asked = useRef(new Set(answers.map((a) => a.about)));
  const questions = useMemo(() => (sorted?.questions ?? []).filter((q) => { const l = lines.find((x) => x.id === q.line); return l && !asked.current.has(l.text); }), [sorted, lines]);
  const question = questions[at];

  useEffect(() => {
    if (!stage || step !== 'scan') return;
    const control = new AbortController();
    let result: Sorted | null = null;
    void (async () => {
      const page = await doc.bake(EMPTY);
      if (control.signal.aborted) return;
      stage.show(page);
      void engine.state().then((s) => s === 'ready' ? sortLines({ engine, signal: control.signal }, lines, latest.current.facts) : sortByRule(lines))
        // The rules alone are enough to go on with.
        .catch(() => sortByRule(lines)).then((r) => { result = r; });
      const on = await stage.scene((gone) => stage.scan({ says: ['Reading every line', 'Marking what stands out', 'Finding what’s missing', 'Still reading'], say: setVoice, min: 2, until: () => result !== null }, gone));
      if (!on || control.signal.aborted || !result) return;
      setSorted(result); setup({ step: 'ask', sorted: result, version: PROMPT_VERSION });
      setStep('found');
    })().catch(() => { if (!control.signal.aborted) { setError('Couldn’t draw your resume. Please try again.'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, setup, tries]);

  useEffect(() => {
    if (!stage || step !== 'ask') return;
    let off = false;
    void doc.bake(EMPTY).then((page) => {
      if (off) return;
      if (!question) { setStep('write'); return; }
      stage.show(page); stage.look(question.line); stage.perch(question.line);
    });
    return () => { off = true; };
  }, [stage, step, question, doc]);

  const work = useMemo(() => {
    const calls = sorted?.calls ?? {}, said = new Set(facts.map((f) => f.line));
    return new Set(lines.filter((l) => l.kind === 'bullet' && (calls[l.id] === 'reword' || said.has(l.id) || (calls[l.id] === 'ask' && l.verdict.flaws.length > 0))).map((l) => l.id));
  }, [sorted, facts, lines]);

  useEffect(() => {
    if (!stage || step !== 'write') return;
    const control = new AbortController();
    void (async () => {
      const page = await doc.bake(EMPTY);
      if (control.signal.aborted) return;
      stage.show(page); stage.look(null); stage.birdOff();
      if (latest.current.saved.setup.step !== 'review') setup({ ...latest.current.saved.setup, step: 'review' });
      if (!work.size) { saveEdits([]); ready.current = []; setStep('review'); return; }
      const s = await engine.state();
      if (control.signal.aborted) return;
      if (s !== 'ready') { setState(s); setVoice('Connect Claude to rewrite these lines'); setStep('connect'); return; }
      let edits: Edit[] | null = null, failed: unknown = null;
      writeMain({ engine, signal: control.signal }, lines, latest.current.facts, work, doc.fits, fieldOf(doc.resume.text)).then((out) => { edits = out.suggestions.map((x) => ({ ...x, state: 'open' as const })); }, (e: unknown) => { failed = e ?? new Error(); });
      const on = await stage.scene((gone) => stage.scan({ says: [`Rewriting ${many(work.size, 'line')}`, 'Keeping to what you said', 'Checking every claim', 'Still checking'], say: setVoice, min: 1, until: () => edits !== null || failed !== null }, gone));
      if (!on || control.signal.aborted) return;
      if (failed || !edits) { setError(failed instanceof EngineError ? ENGINE_ERRORS[failed.kind] : ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); return; }
      saveEdits(edits); ready.current = edits; setStep('review');
    })().catch(() => { if (!control.signal.aborted) { setError(ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, work, setup, saveEdits, tries]);

  useEffect(() => { if (stage && step === 'review') start.current(stage, ready.current); }, [stage, step]);

  const answer = (text: string, skip = false): void => {
    if (!question) return;
    const about = lines.find((l) => l.id === question.line)!.text;
    const old = latest.current.answers.find((a) => a.about === about && a.topic !== 'skill');
    void saveAnswer(db, { ...(old ? { id: old.id } : {}), about, topic: question.topic, question: question.ask, answer: skip ? '' : text, stance: skip || saysNothing(text) ? 'skip' : 'have' })
      .then((a) => { onAnswers([...latest.current.answers.filter((x) => x.id !== a.id), a]); setAt((n) => n + 1); })
      .catch(() => toast('Couldn’t save that answer. Please try again.', 'error'));
  };
  const save = (): void => { void doc.bake(wordsOf(review.edits)).then((b) => savePdf(pdfName(doc.resume.name), b.bytes)).then((name) => { if (name) toast(`Saved as ${name}`); }).catch(() => toast('Couldn’t save the PDF. Please try again.', 'error')); };
  const again = (): void => {
    // The one before is asked again, so its answer can be changed.
    const about = lines.find((l) => l.id === questions[at - 1]?.line)?.text;
    const last = latest.current.answers.find((a) => a.about === about && a.topic !== 'skill');
    setAt((n) => Math.max(0, n - 1));
    if (last) void removeAnswer(db, last.id).then(() => onAnswers(latest.current.answers.filter((a) => a.id !== last.id))).catch(() => undefined);
  };

  const calls = Object.values(sorted?.calls ?? {}), good = calls.filter((c) => c === 'good').length, weak = calls.length - good;
  // A line changed twice still counts once.
  const kept = wordsOf(review.edits).size;
  const done = review.phase === 'done';
  const marks = useMemo(() => {
    if (step === 'review') return reviewMarks(review.edits, review.at, done);
    const out = new Map<string, Mark>(), open = new Set(questions.slice(at).map((q) => q.line));
    if (step === 'write') for (const id of work) out.set(id, 'work');
    if (step === 'found' || step === 'ask') for (const l of lines) {
      if (open.has(l.id)) out.set(l.id, 'detail'); else if (step === 'found' && (sorted?.calls[l.id] ?? 'good') !== 'good') out.set(l.id, 'words');
    }
    if (step === 'ask' && question) out.delete(question.line);
    return out;
  }, [step, review.edits, review.at, done, questions, at, question, lines, sorted, work]);
  const place: Place = step === 'scan' || step === 'write' ? 'low' : step === 'ask' ? 'under' : step === 'review' ? reviewPlace(review) : 'beside';
  const pick = (id: string): void => { if (step === 'review') review.edit(id); };
  return <Desk label="Your resume" onReady={setStage} onLine={pick} pick={step === 'review' && (done || review.phase === 'choose')} marks={marks} place={place} mood={place === 'low' ? 'read' : place === 'under' ? 'choose' : done && kept ? 'done' : 'rest'}>
    {step === 'review' ? <Review review={review} doc={doc} facts={facts} voice={voice}>
      <Voice text={kept ? `${many(kept, 'line')} improved` : review.edits.length || weak ? 'Your resume stays as it was' : 'Nothing here needs changing'} />
      <div className="st-acts">
        <p className="st-p">Click any line to change it.</p>
        <div className="st-row"><button type="button" className="solid" onClick={onLeave}>Done</button><button type="button" className="ghost" onClick={save}>Save PDF</button><End>{review.canUndo && <button type="button" className="txt" title="Undo (⌘Z)" onClick={review.undo}>Undo</button>}</End></div>
      </div>
    </Review> : <>
      {step === 'found' ? questions.length > 0 && weak > questions.length ? <>
        <Voice text={`${many(weak, 'line')} could be stronger`} />
        <div className="st-acts">
          <ul className="st-key">
            <li className="words"><b className="tnum">{weak - questions.length}</b> {weak - questions.length === 1 ? 'needs' : 'need'} better words</li>
            <li className="detail"><b className="tnum">{questions.length}</b> {questions.length === 1 ? 'needs' : 'need'} a detail from you</li>
          </ul>
          <div className="st-row"><button type="button" className="solid" onClick={() => setStep('ask')}>Next</button></div>
        </div>
      </> : <div className="st-one">
        <Voice text={weak ? `${many(weak, 'line')} could be stronger` : 'Every line here already works'} />
        <button type="button" className="solid" onClick={() => setStep(questions.length ? 'ask' : 'write')}>Next</button>
      </div> : step === 'ask' && question ? <>
        <Voice text={question.ask} />
        <div className="st-acts" key={question.id}>
          {question.options.length > 0 && <div className="st-chips">{question.options.map((o) => <button key={o} type="button" className="st-chip" onClick={() => answer(o)}>{o}</button>)}</div>}
          <Say label={question.ask} rows={2} action="Next" onSend={(t) => answer(t)}>
            <button type="button" className="ghost" onClick={() => answer('', true)}>Skip</button>
            {at > 0 && <button type="button" className="ghost" onClick={again}>Back</button>}
            <End at={at} of={questions.length}><button type="button" className="txt" onClick={() => setStep('write')}>Done</button></End>
          </Say>
        </div>
      </> : <>
        <Voice text={voice} />
        {step === 'write' && <button type="button" className="ghost" onClick={() => { stage?.stop(); onLeave(); }}>Stop</button>}
        {step === 'connect' && <Connect state={state} onLater={onLeave} onCheck={async () => { const s = await engine.state(); setState(s); if (s === 'ready') setStep('write'); return s; }} />}
        {step === 'failed' && <div className="st-acts"><p className="st-p" role="alert">{error}</p><div className="st-row"><button type="button" className="solid" onClick={() => { setTries((n) => n + 1); setStep(sorted ? 'write' : 'scan'); }}>Retry</button><button type="button" className="ghost" onClick={onLeave}>Back</button></div></div>}
      </>}
    </>}
  </Desk>;
}
