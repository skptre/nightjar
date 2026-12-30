import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { ENGINE_ERRORS, EngineError, type Engine, type EngineState } from '@/studio/engine';
import { buildBank, extendBank, isCurrent, mainPage, readBank, withoutGone } from '@/studio/bank';
import { sortByRule, type Suggestion } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import { PROMPT_VERSION } from '@/studio/prompts';
import { askCount, bestToAsk, BOX, linesToWork, memoryAnswers, MORE, places, thingsFor, type Memory } from '@/studio/remember';
import { ELSE } from '@/studio/job';
import { Remember } from './Remember';
import { Materials } from './Materials';
import { listMaterials, type Material } from '@/studio/materials';
import { passagesFor, type Passage } from '@/studio/passages';
import { findResume, matchAll, useMatch } from '@/match/match-store';
import { poolFor } from '@/match/pool';
import { loadProfile } from '@/profile/profile-store';
import { feedSnapshot } from '@/views/Feed/feed-store';
import { worthAsking } from '@/match/worth';
import { fromResume } from '@/match/from-resume';
import type { ResumeDocument } from '@/studio/document';
import { MAIN, saveAnswer, saveSetup, saveVersion, toFacts, wordsOf, type Answer, type Edit, type SavedResume, type Version } from '@/studio/store';
import type { Fact } from '@/studio/verify';
import { Connect } from './Connect';
import { Desk, End, Voice } from './Desk';
import { Review, reviewMarks, reviewPlace } from './Review';
import { pdfName, savePdf } from './save-pdf';
import { SaveSource } from './SaveSource';
import type { Mark, Place, Stage } from './stage';
import { useReview } from './useReview';

/** Read, rewrite with nothing asked, look through it, then a few questions and a second, smaller rewrite for what they add. */
type Step = 'scan' | 'connect' | 'write' | 'failed' | 'review' | 'more' | 'adding';
const EMPTY: ReadonlyMap<string, string> = new Map();
const many = (n: number, one: string, more = `${one}s`): string => `${String(n)} ${n === 1 ? one : more}`;

/** Answers to the questions after the rewrite that were saved but not yet worked in (Claude wasn't there, or they left). */
const waiting = (saved: SavedResume, answers: readonly Answer[]): boolean => {
  const bank = readBank(saved.setup.bank);
  return !!bank && answers.some((a) => a.stance === 'have' && (a.question === MORE || a.question === BOX || a.question === ELSE) && !bank.seen.includes(a.id));
};

/** Reads the resume, improves it line by line straight away, then asks the few things worth asking. */
export function Setup({ doc, saved, main, answers, engine, start: from = 'review', onSaved, onAnswers, onVersion, onLeave }: {
  /** Where to begin when there is a main resume already: looking through it, or the few questions. */
  start?: 'review' | 'more';
  doc: ResumeDocument; saved: SavedResume; main: Version | null; answers: Answer[]; engine: Engine;
  onSaved: (saved: SavedResume) => void; onAnswers: (answers: Answer[]) => void; onVersion: (version: Version) => void; onLeave: () => void;
}): ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const [stage, setStage] = useState<Stage | null>(null);
  const [step, setStep] = useState<Step>(() => main ? (waiting(saved, answers) ? 'adding' : from) : saved.setup.step === 'read' || !saved.setup.sorted ? 'scan' : 'write');
  const [voice, setVoice] = useState('Reading your resume');
  const [state, setState] = useState<EngineState>('ready');
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  const lines = useMemo(() => judgeResume(doc.resume.lines), [doc]);
  const facts = useMemo(() => toFacts(answers, doc.resume.lines), [answers, doc]);
  // Our own rules say which lines are weak. That costs nothing and is there at once.
  const sorted = useMemo(() => sortByRule(lines), [lines]);
  const latest = useRef({ saved, main, answers, facts }); latest.current = { saved, main, answers, facts };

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
  const onDetail = useCallback(async (line: string, kinds: string, text: string): Promise<Fact[]> => {
    const about = lines.find((l) => l.id === line)!.text;
    const a = await saveAnswer(db, { about, topic: 'size', question: `Any other detail? (${kinds})`, answer: text, stance: 'have' }), all = [...latest.current.answers, a];
    onAnswers(all);
    return toFacts(all, doc.resume.lines);
  }, [db, doc, lines, onAnswers]);
  const review = useReview({ doc, engine, facts, base: EMPTY, onChange: saveEdits, say: setVoice, onDetail });
  const start = useRef(review.start); start.current = review.start;

  // Changes to go through once the review is up. Starting them sooner would be undone when the step before cleans up after itself.
  const ready = useRef<Edit[]>(main?.edits ?? []);
  // Where to go back to once Claude is connected: the whole rewrite, or only what they added.
  const back = useRef<'write' | 'adding'>('write');

  useEffect(() => {
    if (!stage || step !== 'scan') return;
    const control = new AbortController();
    void (async () => {
      const page = await doc.bake(EMPTY);
      if (control.signal.aborted) return;
      stage.show(page);
      const on = await stage.scene((gone) => stage.scan({ says: ['Reading every line', 'Marking what stands out'], say: setVoice, min: 2, until: () => true }, gone));
      if (!on || control.signal.aborted) return;
      setStep('write');
    })().catch(() => { if (!control.signal.aborted) { setError('Couldn’t draw your resume. Please try again.'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, tries]);

  useEffect(() => {
    if (!stage || step !== 'more') return;
    let off = false;
    setVoice('Did anything come of these?');
    void doc.bake(wordsOf(review.edits)).then((page) => { if (off) return; stage.show(page); stage.look(null); stage.birdOff(); });
    return () => { off = true; };
    // The page as it stood when the questions came up; later changes need not redraw it.
  }, [stage, step, doc]);

  // The questions: a few lines worth adding to, best first, and only once.
  const answered = useMemo(() => new Set(facts.flatMap((f) => (f.line ? [f.line] : []))), [facts]);
  const asks = useMemo(() => bestToAsk(lines, answered), [lines, answered]);
  const ask = askCount(lines);
  // Their files about this work, and the sentences in them that may answer a question.
  const [materials, setMaterials] = useState<Material[]>([]);
  const [adding, setAdding] = useState(false);
  useEffect(() => { let off = false; void listMaterials(db).then((m) => { if (!off) setMaterials(m); }).catch(() => undefined); return () => { off = true; }; }, [db]);
  const entries = useMemo(() => [...new Set(lines.filter((l) => l.kind === 'bullet').map((l) => l.entry))].map((entry) => ({ entry, lines: lines.filter((l) => l.entry === entry).map((l) => l.text) })), [lines]);
  // A line whose own files hold a result is the best question there is, whatever it says already: those come first.
  const hints = useMemo(() => new Map<string, Passage[]>(materials.length ? lines.filter((l) => l.kind === 'bullet' && !answered.has(l.id)).map((l) => [l.id, passagesFor(l, materials)] as [string, Passage[]]).filter(([, p]) => p.length) : []), [lines, materials, answered]);
  // Then the lines whose answer would help most with the jobs this resume fits best: the ones those jobs' asks lean on only partly.
  const match = useMatch();
  // Score the jobs that suit them while the rewrite runs, so the questions can be the ones that matter for those jobs.
  useEffect(() => { if (match.resume === undefined) void findResume(db); }, [db, match.resume]);
  useEffect(() => {
    if (!match.resume) return;
    const pool = poolFor(feedSnapshot().rawRows, loadProfile(), 400, fromResume(match.resume.lines, match.resume.text, new Date()).roles ?? []);
    if (pool.length) void matchAll(db, pool, pool.length);
  }, [db, match.resume]);
  // The kinds of job they want: their profile's, or else what their major points to.
  const worth = useMemo(() => {
    const rows = feedSnapshot().rawRows, kind = new Map(rows.map((r) => [r.id, r.category_tags]));
    const roles = new Set<string>(loadProfile()?.target_categories?.length ? loadProfile()!.target_categories : match.resume ? fromResume(match.resume.lines, match.resume.text, new Date()).roles ?? [] : []);
    return worthAsking(match.fits, match.resume?.lines ?? [], 30, roles.size ? (id) => (kind.get(id) ?? []).some((c) => roles.has(c)) : undefined);
  }, [match.fits, match.resume]);
  const questions = useMemo(() => [...lines.filter((l) => hints.has(l.id)), ...asks.filter((l) => !hints.has(l.id)).sort((a, b) => (worth.get(b.text) ?? 0) - (worth.get(a.text) ?? 0))], [lines, hints, asks, worth]);
  const shown = Math.max(ask, lines.filter((l) => hints.has(l.id)).length);
  // Once every change is decided, the few questions come up, unless they were shown already.
  useEffect(() => {
    if (step === 'review' && review.phase === 'done' && !latest.current.saved.setup.asked && questions.length) setStep('more');
  }, [step, review.phase, questions.length]);

  const work = useMemo(() => linesToWork(lines, sorted.calls, facts), [sorted, facts, lines]);

  useEffect(() => {
    if (!stage || step !== 'write') return;
    const control = new AbortController();
    void (async () => {
      const page = await doc.bake(EMPTY);
      if (control.signal.aborted) return;
      stage.show(page); stage.look(null); stage.birdOff();
      let edits: Edit[] | null = null, failed: unknown = null, state: EngineState = 'ready';
      const open = (all: Suggestion[]): Edit[] => all.map((x) => ({ ...x, state: 'open' }));
      void (async () => {
        const known = latest.current.facts, kept = readBank(latest.current.saved.setup.bank);
        setup({ ...latest.current.saved.setup, step: 'review', sorted, version: PROMPT_VERSION });
        // Written once. Coming back to this resume uses what was saved.
        let bank = kept && isCurrent(kept, known) ? withoutGone(kept, lines, known) : null;
        if (!bank) {
          state = await engine.state();
          if (control.signal.aborted || state !== 'ready') return;
          bank = (await buildBank({ engine, signal: control.signal }, lines, known)).bank;
          if (control.signal.aborted) return;
          setup({ ...latest.current.saved.setup, bank });
        }
        edits = open(await mainPage(bank, lines, doc.fits));
      })().catch((e: unknown) => { failed = e ?? new Error(); });
      const on = await stage.scene((gone) => stage.scan({ says: ['Rewriting every line', 'Keeping to what you said', 'Checking every claim', 'Still checking'], say: setVoice, min: 1, until: () => edits !== null || failed !== null || state !== 'ready' }, gone));
      if (!on || control.signal.aborted) return;
      if (state !== 'ready') { setState(state); setVoice('Connect Claude to rewrite your resume'); setStep('connect'); return; }
      if (failed || !edits) { setError(failed instanceof EngineError ? ENGINE_ERRORS[failed.kind] : ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); return; }
      saveEdits(edits); ready.current = edits; setStep('review');
    })().catch(() => { if (!control.signal.aborted) { setError(ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, sorted, setup, saveEdits, tries]);

  useEffect(() => {
    if (!stage || step !== 'adding') return;
    const control = new AbortController();
    void (async () => {
      const page = await doc.bake(wordsOf(latest.current.main?.edits ?? []));
      if (control.signal.aborted) return;
      stage.show(page); stage.look(null); stage.birdOff();
      let edits: Edit[] | null = null, failed: unknown = null, state: EngineState = 'ready';
      void (async () => {
        const kept = readBank(latest.current.saved.setup.bank), known = latest.current.facts;
        if (!kept) { edits = latest.current.main?.edits ?? []; return; }
        state = await engine.state();
        if (control.signal.aborted || state !== 'ready') return;
        const { bank } = await extendBank({ engine, signal: control.signal }, kept, lines, known);
        if (control.signal.aborted) return;
        setup({ ...latest.current.saved.setup, bank });
        // What changed with their answers comes up to decide; every earlier decision stays.
        const before = new Map((latest.current.main?.edits ?? []).map((e) => [e.line, e]));
        const now = await mainPage(bank, lines, doc.fits);
        const fresh = now.filter((s) => before.get(s.line)?.after !== s.after).map((s): Edit => ({ ...s, state: 'open' }));
        edits = [...[...before.values()].filter((e) => !fresh.some((f) => f.line === e.line)), ...fresh];
      })().catch((e: unknown) => { failed = e ?? new Error(); });
      const on = await stage.scene((gone) => stage.scan({ says: ['Adding what you said', 'Checking every claim', 'Still checking'], say: setVoice, min: 1, until: () => edits !== null || failed !== null || state !== 'ready' }, gone));
      if (!on || control.signal.aborted) return;
      if (state !== 'ready') { setState(state); setVoice('Connect Claude to add what you said'); back.current = 'adding'; setStep('connect'); return; }
      if (failed || !edits) { setError(failed instanceof EngineError ? ENGINE_ERRORS[failed.kind] : ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); return; }
      const order = new Map(lines.map((l, i) => [l.id, i]));
      // Set inside the work above, which the checker can't see.
      const list = (edits as Edit[]).sort((a, b) => (order.get(a.line) ?? 0) - (order.get(b.line) ?? 0));
      saveEdits(list); ready.current = list; setStep('review');
    })().catch(() => { if (!control.signal.aborted) { setError(ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, setup, saveEdits]);

  useEffect(() => { if (stage && step === 'review') start.current(stage, ready.current); }, [stage, step]);

  const tell = (told: Memory[]): void => {
    void Promise.all(memoryAnswers(told, doc.resume.lines).map((a) => saveAnswer(db, a)))
      .then((all) => {
        const every = [...latest.current.answers, ...all];
        onAnswers(every); latest.current.facts = toFacts(every, doc.resume.lines);
        setup({ ...latest.current.saved.setup, asked: true }); setStep('adding');
      })
      .catch(() => toast('Couldn’t save that answer. Please try again.', 'error'));
  };
  const save = (): void => { void doc.bake(wordsOf(review.edits)).then((b) => savePdf(pdfName(doc.resume.name), b.bytes)).then((name) => { if (name) toast(`Saved as ${name}`); }).catch(() => toast('Couldn’t save the PDF. Please try again.', 'error')); };
  const weak = Object.values(sorted.calls).filter((c) => c !== 'good').length;
  // A line changed twice still counts once.
  const kept = wordsOf(review.edits).size;
  const done = review.phase === 'done';
  const marks = useMemo(() => {
    if (step === 'review') return reviewMarks(review.edits);
    return new Map<string, Mark>(step === 'write' ? [...work].map((id) => [id, 'work']) : []);
  }, [step, review.edits, work]);
  const place: Place = step === 'scan' || step === 'write' || step === 'adding' ? 'low' : step === 'review' ? reviewPlace(review) : 'beside';
  const pick = (id: string): void => { if (step === 'review') review.pick(id); };
  return <Desk label="Your resume" onReady={setStage} onLine={pick} pick={step === 'review' && review.canPick} marks={marks} place={place} mood={place === 'low' ? 'read' : step === 'more' || place === 'under' ? 'choose' : done && kept ? 'done' : 'rest'}>
    {step === 'review' ? <Review review={review} doc={doc} facts={facts} voice={voice}>
      <Voice text={kept ? `${many(kept, 'line')} improved` : review.edits.length || weak ? 'Your resume stays as it was' : 'Nothing here needs changing'} />
      <div className="st-acts">
        <p className="st-p">{review.edits.length ? 'Click a line to put it back or change it.' : 'Click a line to change it.'}</p>
        <div className="st-row"><button type="button" className="solid" onClick={onLeave}>Done</button><button type="button" className="ghost" onClick={save}>Save PDF</button><SaveSource saved={saved} doc={doc} words={wordsOf(review.edits)} /><End>{review.canUndo && <button type="button" className="txt" title="Undo (⌘Z)" onClick={review.undo}>Undo</button>}</End></div>
      </div>
    </Review> : <>
      {step === 'more' ? <>
        <Voice text={voice} />
        <div className="st-acts">
          <p className="st-p">Say what came of it in a few words, and it goes in. Skip any you don’t know.</p>
          {adding ? <Materials materials={materials} entries={entries} onChange={setMaterials} />
            : <button type="button" className="txt" onClick={() => setAdding(true)}>{materials.length ? `${String(materials.length)} ${materials.length === 1 ? 'file' : 'files'} added. Add more` : 'Have a report, slides or a portfolio about these? Add it'}</button>}
          <Remember lines={questions.slice(0, shown)} more={questions.slice(shown)} hints={hints} things={thingsFor(lines)} folded={ask < 5} places={places(doc.resume.lines)} onSend={tell}>
            <button type="button" className="ghost" onClick={() => { setup({ ...latest.current.saved.setup, asked: true }); if (from === 'more') onLeave(); else setStep('review'); }}>Skip</button>
          </Remember>
        </div>
      </> : <>
        <Voice text={voice} />
        {(step === 'write' || step === 'adding') && <button type="button" className="ghost" onClick={() => { stage?.stop(); onLeave(); }}>Stop</button>}
        {step === 'connect' && <Connect state={state} onLater={onLeave} onCheck={async () => { const s = await engine.state(); setState(s); if (s === 'ready') setStep(back.current); return s; }} />}
        {step === 'failed' && <div className="st-acts"><p className="st-p" role="alert">{error}</p><div className="st-row"><button type="button" className="solid" onClick={() => { setTries((n) => n + 1); setStep(latest.current.saved.setup.asked && readBank(latest.current.saved.setup.bank) ? 'adding' : latest.current.saved.setup.step === 'review' ? 'write' : 'scan'); }}>Retry</button><button type="button" className="ghost" onClick={onLeave}>Back</button></div></div>}
      </>}
    </>}
  </Desk>;
}
