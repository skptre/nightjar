import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { CompanyMark } from '@/components/CompanyMark';
import { Glyph } from '@/components/Icon';
import { noteApplyOpened } from '@/lib/apply-return';
import { openExternal } from '@/lib/platform';
import { isTyping } from '@/lib/shortcuts';
import { extractJobDetails } from '@/details/extract';
import { MatchChange } from '@/components/MatchChange';
import type { JobDetails } from '@/details/types';
import { ENGINE_ERRORS, EngineError, type Engine, type EngineState } from '@/studio/engine';
import { buildBank, fitJob, readBank } from '@/studio/bank';
import { type Suggestion } from '@/studio/flow';
import { listEdits } from '@/studio/lists';
import { judgeResume } from '@/studio/judge';
import { jobAsks, jobCard, jobText, listFor, whereCards, whereOf, whereSaid, type Ask } from '@/studio/job';
import { answerOf, saysNothing, type Question } from '@/studio/questions';
import { linesToAsk, memoryAnswers, places, remembered, thingsFor, type Memory } from '@/studio/remember';
import { Remember } from './Remember';
import { Tap } from './Tap';
import type { ResumeDocument } from '@/studio/document';
import { orderForJob } from '@/studio/pdf/arrange';
import { keepFile, saveAnswer, saveSetup, saveVersion, settledSkills, toFacts, wordsOf, type Answer, type Edit, type SavedResume, type Version } from '@/studio/store';
import { Connect } from './Connect';
import { Desk, End, Say, Voice } from './Desk';
import { Review, reviewMarks, reviewPlace } from './Review';
import { pdfName, savePdf } from './save-pdf';
import { SaveSource } from './SaveSource';
import type { Mark, Place, Stage } from './stage';
import { useReview } from './useReview';

export interface StudioJob { id: string; title: string; company: string; url: string; closed: boolean; details: JobDetails | null }
type Step = 'paste' | 'match' | 'remember' | 'ask' | 'connect' | 'write' | 'failed' | 'review';
const SHOWN = 7;
const many = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
const named = (a: Ask): string => a.names.length > 3 ? `${a.names.slice(0, 2).join(', ')} or similar` : a.names.join(' or ');

/** One job: match it, ask about what is missing, then put the changes on the page. */
export function Tailor({ job, doc, saved, main, version, answers, engine, onSaved, onAnswers, onVersion, onLeave, onNext, onLetter }: {
  job: StudioJob; doc: ResumeDocument; saved: SavedResume; main: Version | null; version: Version | null; answers: Answer[]; engine: Engine;
  onSaved: (saved: SavedResume) => void; onAnswers: (answers: Answer[]) => void; onVersion: (version: Version) => void; onLeave: () => void; onLetter: () => void;
  /** On to the next job in the list they came from, when there is one. */
  onNext?: (() => void) | undefined;
}): ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const [stage, setStage] = useState<Stage | null>(null);
  const [details, setDetails] = useState(job.details);
  const [step, setStep] = useState<Step>(() => version ? 'review' : job.details ? 'match' : 'paste');
  const [voice, setVoice] = useState(job.details ? 'Reading the job' : 'This job has no description here');
  const [state, setState] = useState<EngineState>('ready');
  const [error, setError] = useState('');
  const [hit, setHit] = useState<ReadonlySet<string>>(new Set());
  const [ended, setEnded] = useState(Boolean(version));
  const [queue, setQueue] = useState<Question[]>([]);
  const question = queue[0] ?? null, [count, setCount] = useState(0);
  const [sent, setSent] = useState(false);
  const [opened, setOpened] = useState(false);
  const [tries, setTries] = useState(0);
  const plain = useRef(false);
  // Straight here without going through the main resume first: the one screen comes now instead.
  // Only before the first job, which saves the bullets; skipped then, it doesn't come back with every job after.
  const first = useRef(!main && !remembered(answers) && !readBank(saved.setup.bank));
  const facts = useMemo(() => toFacts(answers, doc.resume.lines), [answers, doc]);
  const base = useMemo(() => wordsOf(main?.edits ?? []), [main]);
  const lines = useMemo(() => judgeResume(doc.resume.lines), [doc]);
  const asks = useMemo(() => details ? jobAsks(details, doc.resume, facts) : [], [details, doc, facts]);
  const latest = useRef({ answers, facts, asks, saved, main }); latest.current = { answers, facts, asks, saved, main };
  // The page the changes go on: this resume, or the same one with some parts higher up. Null until a saved order is back in place.
  const [book, setBook] = useState<ResumeDocument | null>(version?.parts ? null : doc);
  const other = useRef<{ doc: ResumeDocument; parts: string[][] } | null>(null), parts = useRef(version?.parts ?? []), glide = useRef(false);
  useEffect(() => {
    if (book) return;
    let off = false;
    void doc.arranged(parts.current).then((made) => { if (off) return; if (made) other.current = { doc: made, parts: parts.current }; setBook(made ?? doc); });
    return () => { off = true; };
  }, [book, doc]);
  const page = book ?? doc;
  // The one saved for this job. Every later change goes into it.
  const mine = useRef(version);

  // Enter pressed before the reading had started still counts once it does.
  const rush = useRef(false);
  const rushed = (s: Stage): true => { if (rush.current) s.hurry(); return true; };
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const label = `${job.title} · ${job.company}`;
  const saveEdits = useCallback((edits: Edit[]): void => {
    chain.current = chain.current.then(async () => {
      const { parts: _, ...old } = mine.current ?? { resumeId: saved.id, postingId: job.id, label, fileId: null };
      const next = await saveVersion(db, { ...old, edits, ...(parts.current.length ? { parts: parts.current } : {}) });
      mine.current = next; onVersion(next);
    }).catch(() => toast('Couldn’t save that change. Please try again.', 'error'));
  }, [db, job.id, label, onVersion, saved.id, toast]);
  const review = useReview({ doc: page, engine, facts, base, onChange: (e) => { setSent(false); saveEdits(e); }, say: setVoice });
  const start = useRef(review.start); start.current = review.start;
  // Changes to go through once the review is up. Starting them sooner would be undone when the step before cleans up after itself.
  const ready = useRef<Edit[]>(version?.edits ?? []);

  useEffect(() => {
    if (!stage || step !== 'match') return;
    let off = false;
    const control = new AbortController();
    void (async () => {
      const page = await doc.bake(base);
      if (off) return;
      stage.show(page);
      const { asks: wants, answers: known, facts: said } = latest.current;
      const settled = settledSkills(known), tools = jobCard(wants, settled), next = [...(tools ? [tools] : []), ...whereCards(wants, doc.resume, said, settled)];
      const on = await stage.scene((gone) => rushed(stage) && stage.scan({ says: ['Reading the job', 'Finding what they ask for', 'Matching it to your resume'], say: setVoice, min: 3, until: () => true, onMark: (id) => setHit((s) => s.has(id) ? s : new Set(s).add(id)) }, gone));
      if (!on || off) return;
      setEnded(true);
      setQueue(next); setCount(next.length); setStep(first.current ? 'remember' : next.length ? 'ask' : 'write');
    })().catch(() => { if (!off) { setError('Couldn’t draw your resume. Please try again.'); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { off = true; control.abort(); stage.stop(); };
  }, [stage, step, doc, base, tries]);

  useEffect(() => {
    if (!stage || step !== 'write') return;
    const control = new AbortController();
    void (async () => {
      const now = new Map(lines.map((l) => [l.id, base.get(l.id) ?? l.text]));
      const page = await doc.bake(base);
      if (control.signal.aborted) return;
      stage.show(page); stage.look(null);
      // With the bullets already saved, a page can be made whether Claude is there or not.
      let bank = readBank(latest.current.saved.setup.bank), alone = plain.current;
      if (!alone) {
        const s = await engine.state();
        if (control.signal.aborted) return;
        if (s !== 'ready') { if (bank) alone = true; else { setState(s); setVoice('Connect Claude to rewrite lines'); setStep('connect'); return; } }
      }
      const { facts: known, asks: wants, answers: said } = latest.current;
      // What matters most to this job goes higher up, where the file can take it without a trace.
      if (!other.current) {
        const order = orderForJob(doc.resume, job.title, wants, (id) => [now.get(id) ?? '', ...known.filter((f) => f.line === id && f.source === 'answer').map((f) => f.text)].join('\n'));
        const made = order.length ? await doc.arranged(order) : null;
        if (control.signal.aborted) return;
        if (made) other.current = { doc: made, parts: order };
      }
      const on = other.current?.doc ?? doc, lists = await listEdits(on, now, wants, said, known);
      let edits: Suggestion[] | null = alone && !bank ? [] : null, failed: unknown = null;
      if (!edits) {
        void (async () => {
          const common = { engine, signal: control.signal };
          // Only the first time, when they came straight here: the main resume does this otherwise.
          if (!bank) {
            bank = (await buildBank(common, lines, known)).bank;
            if (control.signal.aborted) return;
            const next = { ...latest.current.saved, setup: { ...latest.current.saved.setup, bank } };
            latest.current.saved = next; await saveSetup(db, next.id, next.setup); onSaved(next);
          }
          const out = await fitJob(common, { bank, lines, now, facts: known, job: { title: job.title, company: job.company, text: jobText(details!) }, asks: wants, alone,
            fits: (id, words, others) => on.fits(id, words, new Map([...(others ?? []), ...lists.map((e) => [e.line, e.after] as const)])),
            host: on.resume.lines.filter((l) => l.section === 'projects' && l.kind === 'bullet').at(-1)?.id ?? null,
            refused: latest.current.main?.edits.filter((e) => e.state === 'reverted').map((e) => e.after) ?? [] });
          if (out.without && !control.signal.aborted) toast(out.without === 'limit' ? 'Your Claude plan has hit its limit, so this uses the lines you already have.' : 'Couldn’t reach Claude, so this uses the lines you already have.');
          edits = out.suggestions;
        })().catch((e: unknown) => { failed = e ?? new Error(); });
        const seen = await stage.scene((gone) => rushed(stage) && stage.scan({ says: ['Finding what fits this job', 'Putting the best first', 'Checking every claim', 'Still checking'], say: setVoice, min: 1, until: () => edits !== null || failed !== null }, gone));
        if (!seen) return;
      }
      if (control.signal.aborted) return;
      if (failed || !edits) { setError(failed instanceof EngineError ? ENGINE_ERRORS[failed.kind] : ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); return; }
      const all: Edit[] = [...edits, ...lists].map((e) => ({ ...e, state: 'open' }));
      parts.current = other.current?.parts ?? []; glide.current = on !== doc; setBook(on);
      saveEdits(all); ready.current = all; setStep('review');
    })().catch(() => { if (!control.signal.aborted) { setError(ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, base, details, job.title, job.company, db, onSaved, toast, saveEdits, tries]);

  /** The parts of the page change places in one motion. */
  const slide = useCallback(async (s: Stage, from: ResumeDocument, to: ResumeDocument, words: ReadonlyMap<string, string>): Promise<boolean> => {
    const [a, b] = await Promise.all([from.bake(words), to.bake(words)]);
    const back = (rows: readonly number[]): number[] => rows.map((_, i) => rows.indexOf(i));
    return s.scene((gone) => s.move(a, b, to.moved ?? (from.moved ?? []).map(back), gone));
  }, []);
  const started = useRef<Stage | null>(null);
  useEffect(() => {
    if (!stage || step !== 'review' || !book || started.current === stage) return;
    started.current = stage;
    if (!glide.current) { start.current(stage, ready.current); return; }
    glide.current = false; setVoice('Moving what matters here up');
    void slide(stage, doc, book, base).then((on) => { if (on) start.current(stage, ready.current); }).catch(() => start.current(stage, ready.current));
  }, [stage, step, book, doc, base, slide]);
  useEffect(() => { if (stage && step === 'paste') void doc.bake(base).then((b) => stage.show(b)).catch(() => undefined); }, [stage, step, doc, base]);

  // Asked right where the skills would go.
  const skill = question?.topic === 'skill' && question.id !== 'else' ? whereOf(question) ?? question.picks?.[0]?.text : undefined, line = question?.line;
  const spot = useMemo(() => line || (skill ? listFor(skill, doc.resume.lines.filter((l) => l.kind === 'list' && l.section === 'skills').map((l) => ({ ...l, text: base.get(l.id) ?? l.text })))?.id ?? null : null), [skill, line, doc, base]);
  useEffect(() => { if (!stage || step !== 'ask') return; stage.look(spot); if (spot) stage.perch(spot); else stage.birdOff(); }, [stage, step, spot]);
  /** What was tapped is known, and so is what wasn't. A skip settles nothing for good or bad. */
  const settling = useRef<Question | null>(null);
  const settle = (tapped: readonly { text: string; said: string }[] | null, typed = ''): void => {
    // A second Enter while the first answer is being saved would answer the next card too.
    if (!question || settling.current === question) return;
    settling.current = question;
    void (async () => {
      const out: Answer[] = [];
      const used = whereOf(question);
      if (used) {
        const said = whereSaid(used, tapped ?? [], doc.resume.lines);
        for (const x of said.filter((y) => y.line)) out.push(await saveAnswer(db, { about: lines.find((l) => l.id === x.line)!.text, topic: 'own', question: question.ask, answer: x.answer, stance: 'have' }));
        out.push(await saveAnswer(db, { about: used, topic: 'skill', question: question.ask, answer: said.filter((y) => !y.line).map((y) => y.answer).join('. '), stance: tapped?.length ? 'have' : 'skip' }));
      } else if (question.topic === 'skill') for (const { text } of question.picks ?? []) { const t = tapped?.find((x) => x.text === text); out.push(await saveAnswer(db, { about: text, topic: 'skill', question: question.ask, answer: t?.said.trim() ?? '', stance: t ? 'have' : tapped ? 'not' : 'skip' })); }
      else {
        const text = tapped ? answerOf(tapped, saysNothing(typed) ? '' : typed) : '';
        out.push(await saveAnswer(db, { about: lines.find((l) => l.id === question.line)!.text, topic: question.topic, question: question.ask, answer: text, stance: text ? 'have' : 'skip' }));
      }
      onAnswers([...latest.current.answers, ...out]);
      setQueue((q) => q.slice(1)); if (queue.length < 2) setStep('write');
    })().catch(() => { settling.current = null; toast('Couldn’t save that answer. Please try again.', 'error'); });
  };
  const tell = (told: Memory[]): void => {
    void Promise.all(memoryAnswers(told, doc.resume.lines).map((a) => saveAnswer(db, a)))
      .then((all) => { onAnswers([...latest.current.answers, ...all]); setStep(queue.length ? 'ask' : 'write'); })
      .catch(() => toast('Couldn’t save that answer. Please try again.', 'error'));
  };
  /** Straight to the changes. Cards not reached stay unanswered. */
  const enough = (): void => { setQueue([]); setStep('write'); };
  /** Back to the resume's own order, or to this job's again. */
  const turn = (): void => {
    const made = other.current;
    if (!stage || !made || !book) return;
    const to = book === doc ? made.doc : doc, all = words();
    parts.current = to === doc ? [] : made.parts; setBook(to); setSent(false); saveEdits(review.edits);
    void slide(stage, book, to, all).catch(() => undefined);
  };
  const words = (): Map<string, string> => new Map([...base, ...wordsOf(review.edits)]);
  const save = (): void => {
    void (async () => {
      const { bytes } = await page.bake(words());
      const name = await savePdf(pdfName(doc.resume.name, job.company), bytes);
      if (!name) return;
      await chain.current;
      const old = mine.current ?? await saveVersion(db, { resumeId: saved.id, postingId: job.id, label, edits: review.edits, fileId: null });
      const next = await keepFile(db, old, bytes);
      mine.current = next; onVersion(next); setSent(true);
      toast(`Saved as ${name}`);
    })().catch(() => toast('Couldn’t save the PDF. Please try again.', 'error'));
  };
  const apply = (): void => { noteApplyOpened(job); setOpened(true); void openExternal(job.url).then((ok) => { if (!ok) toast('Couldn’t open the application page. Please try again.', 'error'); }); };
  const canApply = !job.closed && Boolean(job.url);
  /** Whatever was being saved lands first. */
  const next = onNext && ((): void => { void chain.current.then(onNext); });

  const met = (a: Ask): boolean => a.met && (ended || a.lines.some((id) => hit.has(id)));
  const gaps = asks.filter((a) => !a.met && a.need !== 'preferred').map(named);
  const kept = wordsOf(review.edits).size;
  /** What stands higher than it did: a section when one moved, otherwise a project. */
  const raised = doc.resume.parts.find((p) => p.id === other.current?.parts[0]?.[0])?.name.split('  ')[0]!.trim();
  const done = review.phase === 'done';
  // The keyboard works while the page is being read: Enter or Space hurries it along, as a click on the page does.
  useEffect(() => {
    if (!stage || (step !== 'match' && step !== 'write')) return;
    const key = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target as Element | null) || e.target instanceof HTMLButtonElement) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rush.current = true; stage.hurry(); }
    };
    window.addEventListener('keydown', key);
    return () => { rush.current = false; window.removeEventListener('keydown', key); };
  }, [stage, step]);
  // Once every change is decided: S saves the PDF, O opens the application page, N goes on to the next job.
  const keys = useRef({ save, apply, next }); keys.current = { save, apply, next };
  useEffect(() => {
    if (step !== 'review' || !done) return;
    const key = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target as Element | null)) return;
      const k = e.key.toLowerCase(), { save: s, apply: a, next: n } = keys.current;
      const act = k === 's' ? s : k === 'o' && canApply ? a : k === 'n' ? n : undefined;
      if (act) { e.preventDefault(); act(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [step, done, canApply]);
  const marks = useMemo(() => step === 'review' ? reviewMarks(review.edits) : new Map<string, Mark>(), [step, review.edits]);
  const place: Place = step === 'match' || step === 'write' ? 'low' : step === 'ask' && spot ? 'under' : step === 'review' ? reviewPlace(review) : 'beside';
  const pick = (id: string): void => { if (step === 'review') review.pick(id); };
  const unimproved = !main && <p className="st-p">Your main resume hasn’t been improved yet. <Link to="/studio" className="u">Start there</Link></p>;
  return <Desk label={`Resume for ${label}`} onReady={setStage} onLine={pick} pick={step === 'review' && review.canPick} marks={marks} place={place} mood={place === 'low' ? 'read' : done ? kept ? 'done' : 'rest' : step === 'ask' || step === 'remember' || step === 'review' ? 'choose' : 'rest'}
    about={<><CompanyMark name={job.company} size="md" /><span><strong>{job.title}</strong><small>{job.company}</small></span></>}
    action={!done && step !== 'failed' && <button type="button" className="ghost" onClick={onLeave}>Close</button>}>
    {step === 'review' ? <Review review={review} doc={page} facts={facts} voice={voice}>
      <Voice text={kept ? `${many(kept, 'line')} changed` : book !== doc && raised ? `${raised} moved up` : review.edits.length ? 'Same as your main resume' : 'Nothing to change for this job'} />
      <div className="st-acts">
        {details && <MatchChange resume={doc.resume} before={base} after={words()} description={details.document} title={job.title} />}
        {gaps.length > 0 && <p className="st-p">They {kept ? 'also ' : ''}ask for {gaps.slice(0, 4).join(', ')}{gaps.length > 4 ? ' and more' : ''}. {gaps.length > 1 ? 'Those aren’t on your resume, so they were' : 'That isn’t on your resume, so it was'} left out.</p>}
        {raised && <p className="st-p">{book === doc ? `${raised} moved back.` : `${raised} moved up for this job.`} <button type="button" className="txt" onClick={turn}>{book === doc ? 'Redo' : 'Revert'}</button></p>}
        <p className="st-p">{review.edits.length ? 'Click a line to put it back or change it.' : 'Click a line to change it.'}</p>
        {unimproved}
        <div className="st-row many">
          <button type="button" className={sent ? 'ghost' : 'solid'} title="Save PDF (S)" aria-keyshortcuts="S" onClick={save}>Save PDF</button>
          <SaveSource saved={saved} doc={page} words={words} company={job.company} />
          {canApply && <button type="button" className={sent && !(opened && next) ? 'solid' : 'ghost'} title="Open the application page (O)" aria-keyshortcuts="O" onClick={apply}>Apply <Glyph name="ext" size={13} className="ext" /></button>}
          <button type="button" className="ghost" onClick={() => { void chain.current.then(onLetter); }}>Cover letter</button>
          <button type="button" className="ghost" onClick={onLeave}>Done</button>
          {next && <button type="button" className={opened || (sent && !canApply) ? 'solid' : 'ghost'} title="Next job in the list (N)" aria-keyshortcuts="N" onClick={next}>Next</button>}
          <End>{review.canUndo && <button type="button" className="txt" title="Undo (⌘Z)" onClick={review.undo}>Undo</button>}</End>
        </div>
      </div>
    </Review> : <>
      <Voice text={step === 'remember' ? 'Did anything come of these?' : step === 'ask' && question ? question.ask : voice} />
      <div className="st-acts" key={`${step}-${question?.id ?? ''}`}>
        {step === 'match' && asks.length > 0 && <ul className="st-asks">{asks.slice(0, SHOWN).map((a, i) => <li key={a.names.join()} className={met(a) ? 'ok' : ''} style={{ animationDelay: `${String(i * 90)}ms` }}>
          <i>{met(a) && <Glyph name="check" size={10} width={2.4} />}</i>{named(a)}</li>)}</ul>}
        {step === 'remember' && <Remember lines={linesToAsk(lines.filter((l) => l.kind === 'bullet'))} things={thingsFor(lines)} places={places(doc.resume.lines)} onSend={tell}><button type="button" className="ghost" onClick={() => setStep(queue.length ? 'ask' : 'write')}>Skip</button></Remember>}
        {step === 'ask' && unimproved}
        {step === 'ask' && question && <Tap question={question} none={question.topic === 'skill'} onSend={settle} onSkip={() => settle(null)}><button type="button" className="ghost" onClick={() => settle(null)}>Skip</button><End at={count - queue.length} of={count}>{queue.length > 1 && <button type="button" className="txt" onClick={enough}>Done</button>}</End></Tap>}
        {step === 'paste' && <>
          <p className="st-p">Paste it from the job’s page.</p>
          <Say label="Job description" rows={8} long action="Next" onSend={(t) => { setDetails(extractJobDetails(t, { acquisition: 'available' })); setStep('match'); }}>{next && <button type="button" className="ghost" title="On to the next job in the list" onClick={next}>Skip</button>}</Say>
        </>}
        {step === 'connect' && <Connect state={state} onLater={() => { plain.current = true; setStep('write'); }} onCheck={async () => { const s = await engine.state(); setState(s); if (s === 'ready') setStep('write'); return s; }} />}
        {step === 'failed' && <><p className="st-p" role="alert">{error}</p><div className="st-row"><button type="button" className="solid" onClick={() => { setTries((n) => n + 1); setStep(ended ? 'write' : 'match'); }}>Retry</button><button type="button" className="ghost" onClick={onLeave}>Back</button>{next && <button type="button" className="ghost" title="On to the next job in the list" onClick={next}>Skip</button>}</div></>}
      </div>
    </>}
  </Desk>;
}
