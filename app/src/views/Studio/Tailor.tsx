import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { CompanyMark } from '@/components/CompanyMark';
import { Glyph } from '@/components/Icon';
import { noteApplyOpened } from '@/lib/apply-return';
import { openExternal } from '@/lib/platform';
import { extractJobDetails } from '@/details/extract';
import type { JobDetails } from '@/details/types';
import { ENGINE_ERRORS, EngineError, type Engine, type EngineState } from '@/studio/engine';
import { fieldOf, tailor, type Suggestion } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import { jobAsks, jobQuestions, jobText, listFor, orderSkills, type Ask } from '@/studio/job';
import type { Question } from '@/studio/questions';
import type { ResumeDocument } from '@/studio/document';
import { keepFile, saveAnswer, saveVersion, settledSkills, toFacts, wordsOf, type Answer, type Edit, type SavedResume, type Version } from '@/studio/store';
import { Connect } from './Connect';
import { Desk, End, Say, Voice } from './Desk';
import { Review, reviewMarks, reviewPlace } from './Review';
import { pdfName, savePdf } from './save-pdf';
import type { Mark, Place, Stage } from './stage';
import { useReview } from './useReview';

export interface StudioJob { id: string; title: string; company: string; url: string; closed: boolean; details: JobDetails | null }
type Step = 'paste' | 'match' | 'ask' | 'connect' | 'write' | 'failed' | 'review';
const SHOWN = 7;
const many = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
const named = (a: Ask): string => a.names.length > 3 ? `${a.names.slice(0, 2).join(', ')} or similar` : a.names.join(' or ');

/** Skills lines: what the job wants moves to the front, and what the person said they have is added. No Claude needed. */
export async function listEdits(doc: Pick<ResumeDocument, 'resume' | 'fits'>, now: ReadonlyMap<string, string>, asks: readonly Ask[], answers: readonly Answer[]): Promise<Suggestion[]> {
  const lists = doc.resume.lines.filter((l) => l.kind === 'list' && l.section === 'skills').map((l) => ({ ...l, text: now.get(l.id) ?? l.text }));
  const wanted = asks.flatMap((a) => a.names), add = new Map<string, Answer[]>();
  for (const a of answers) {
    if (a.topic !== 'skill' || a.stance !== 'have' || !wanted.includes(a.about)) continue;
    const line = listFor(a.about, lists);
    if (line) add.set(line.id, [...(add.get(line.id) ?? []), a]);
  }
  const out: Suggestion[] = [], placed = new Map(now);
  for (const line of lists) {
    const mine = add.get(line.id) ?? [];
    for (const names of mine.length ? [mine.map((a) => a.about), []] : [[]]) {
      const edit = orderSkills(line, asks, names);
      if (!edit) continue;
      const fit = await doc.fits(line.id, edit.words, placed);
      // A skill they have and the job asks for is worth a short row of its own.
      if (fit !== true && !(fit === 'loose' && names.length)) continue;
      placed.set(line.id, edit.words);
      const added = edit.added.length > 0;
      out.push({ line: line.id, before: line.text, after: edit.words, facts: added ? mine.map((a) => a.id) : [line.id], reason: added ? 'added' : 'order', for: (added ? edit.added : edit.first.slice(0, 2)).join(' and '), by: 'code' });
      break;
    }
  }
  return out;
}

/** One job: match it, ask at most two things, then go through the changes on the page. */
export function Tailor({ job, doc, saved, main, version, answers, engine, onAnswers, onVersion, onLeave }: {
  job: StudioJob; doc: ResumeDocument; saved: SavedResume; main: Version | null; version: Version | null; answers: Answer[]; engine: Engine;
  onAnswers: (answers: Answer[]) => void; onVersion: (version: Version) => void; onLeave: () => void;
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
  const [where, setWhere] = useState(false);
  const [sent, setSent] = useState(false);
  const [tries, setTries] = useState(0);
  const plain = useRef(false);
  const facts = useMemo(() => toFacts(answers, doc.resume.lines), [answers, doc]);
  const base = useMemo(() => wordsOf(main?.edits ?? []), [main]);
  const lines = useMemo(() => judgeResume(doc.resume.lines), [doc]);
  const asks = useMemo(() => details ? jobAsks(details, doc.resume, facts) : [], [details, doc, facts]);
  const latest = useRef({ answers, facts, asks }); latest.current = { answers, facts, asks };
  // The one saved for this job. Every later change goes into it.
  const mine = useRef(version);

  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const label = `${job.title} · ${job.company}`;
  const saveEdits = useCallback((edits: Edit[]): void => {
    chain.current = chain.current.then(async () => {
      const old = mine.current;
      const next = await saveVersion(db, old ? { ...old, edits } : { resumeId: saved.id, postingId: job.id, label, edits, fileId: null });
      mine.current = next; onVersion(next);
    }).catch(() => toast('Couldn’t save that change. Please try again.', 'error'));
  }, [db, job.id, label, onVersion, saved.id, toast]);
  const review = useReview({ doc, engine, facts, base, onChange: (e) => { setSent(false); saveEdits(e); }, say: setVoice });
  const start = useRef(review.start); start.current = review.start;
  // Changes to go through once the review is up. Starting them sooner would be undone when the step before cleans up after itself.
  const ready = useRef<Edit[]>(version?.edits ?? []);

  useEffect(() => {
    if (!stage || step !== 'match') return;
    let off = false;
    void (async () => {
      const page = await doc.bake(base);
      if (off) return;
      stage.show(page);
      const on = await stage.scene((gone) => stage.scan({ says: ['Reading the job', 'Finding what they ask for', 'Matching it to your resume'], say: setVoice, min: 3, until: () => true, onMark: (id) => setHit((s) => s.has(id) ? s : new Set(s).add(id)) }, gone));
      if (!on || off) return;
      setEnded(true);
      const next = jobQuestions(latest.current.asks, settledSkills(latest.current.answers));
      setQueue(next); setStep(next.length ? 'ask' : 'write');
    })().catch(() => { if (!off) { setError('Couldn’t draw your resume. Please try again.'); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { off = true; stage.stop(); };
  }, [stage, step, doc, base, tries]);

  useEffect(() => {
    if (!stage || step !== 'write') return;
    const control = new AbortController();
    void (async () => {
      const now = new Map(lines.map((l) => [l.id, base.get(l.id) ?? l.text]));
      const page = await doc.bake(base);
      if (control.signal.aborted) return;
      stage.show(page); stage.look(null);
      const s = plain.current ? 'unavailable' : await engine.state();
      if (control.signal.aborted) return;
      if (s !== 'ready' && !plain.current) { setState(s); setVoice('Connect Claude to rewrite lines'); setStep('connect'); return; }
      const { facts: known, asks: wants, answers: said } = latest.current;
      const lists = await listEdits(doc, now, wants, said);
      let edits: Suggestion[] | null = plain.current ? [] : null, failed: unknown = null;
      if (!edits) {
        tailor({ engine, signal: control.signal }, lines, now, known, { title: job.title, company: job.company, text: jobText(details!) }, wants, (id, said, others) => doc.fits(id, said, new Map([...(others ?? []), ...lists.map((e) => [e.line, e.after] as const)])), fieldOf(doc.resume.text)).then((out) => { edits = out.suggestions; }, (e: unknown) => { failed = e ?? new Error(); });
        const on = await stage.scene((gone) => stage.scan({ says: ['Picking the lines that matter here', 'Rewriting for this job', 'Checking every claim', 'Still checking'], say: setVoice, min: 1, until: () => edits !== null || failed !== null }, gone));
        if (!on) return;
      }
      if (control.signal.aborted) return;
      if (failed || !edits) { setError(failed instanceof EngineError ? ENGINE_ERRORS[failed.kind] : ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); return; }
      const all: Edit[] = [...edits, ...lists].map((e) => ({ ...e, state: 'open' }));
      saveEdits(all); ready.current = all; setStep('review');
    })().catch(() => { if (!control.signal.aborted) { setError(ENGINE_ERRORS.unknown); setVoice('That didn’t work'); setStep('failed'); } });
    return () => { control.abort(); stage.stop(); };
  }, [stage, step, doc, engine, lines, base, details, job.title, job.company, saveEdits, tries]);

  useEffect(() => { if (stage && step === 'review') start.current(stage, ready.current); }, [stage, step]);
  useEffect(() => { if (stage && step === 'paste') void doc.bake(base).then((b) => stage.show(b)).catch(() => undefined); }, [stage, step, doc, base]);

  const question = queue[0];
  // A skill is asked about right where it would go.
  const skill = question?.skill;
  const spot = useMemo(() => skill ? listFor(skill, doc.resume.lines.filter((l) => l.kind === 'list' && l.section === 'skills').map((l) => ({ ...l, text: base.get(l.id) ?? l.text })))?.id ?? null : null, [skill, doc, base]);
  useEffect(() => { if (!stage || step !== 'ask') return; stage.look(spot); if (spot) stage.perch(spot); else stage.birdOff(); }, [stage, step, spot]);
  const settle = (stance: Answer['stance'], answer = ''): void => {
    if (!question) return;
    void saveAnswer(db, { about: question.skill!, topic: 'skill', question: question.ask, answer, stance }).then((a) => {
      onAnswers([...latest.current.answers, a]); setWhere(false);
      const rest = queue.slice(1); setQueue(rest);
      if (!rest.length) setStep('write');
    }).catch(() => toast('Couldn’t save that answer. Please try again.', 'error'));
  };
  const words = (): Map<string, string> => new Map([...base, ...wordsOf(review.edits)]);
  const save = (): void => {
    void (async () => {
      const { bytes } = await doc.bake(words());
      const name = await savePdf(pdfName(doc.resume.name, job.company), bytes);
      if (!name) return;
      await chain.current;
      const old = mine.current ?? await saveVersion(db, { resumeId: saved.id, postingId: job.id, label, edits: review.edits, fileId: null });
      const next = await keepFile(db, old, bytes);
      mine.current = next; onVersion(next); setSent(true);
      toast(`Saved as ${name}`);
    })().catch(() => toast('Couldn’t save the PDF. Please try again.', 'error'));
  };
  const apply = (): void => { noteApplyOpened(job); void openExternal(job.url).then((ok) => { if (!ok) toast('Couldn’t open the application page. Please try again.', 'error'); }); };

  const met = (a: Ask): boolean => a.met && (ended || a.lines.some((id) => hit.has(id)));
  const gaps = asks.filter((a) => !a.met && a.need !== 'preferred').map(named);
  const kept = wordsOf(review.edits).size;
  const done = review.phase === 'done';
  const marks = useMemo(() => step === 'review' ? reviewMarks(review.edits, review.at, done) : new Map<string, Mark>(), [step, review.edits, review.at, done]);
  const place: Place = step === 'match' || step === 'write' ? 'low' : step === 'ask' && spot ? 'under' : step === 'review' ? reviewPlace(review) : 'beside';
  const pick = (id: string): void => { if (step === 'review') review.edit(id); };
  const unimproved = !main && <p className="st-p">Your main resume hasn’t been improved yet. <Link to="/studio" className="u">Start there</Link></p>;
  return <Desk label={`Resume for ${label}`} onReady={setStage} onLine={pick} pick={step === 'review' && (done || review.phase === 'choose')} marks={marks} place={place} mood={place === 'low' ? 'read' : done ? kept ? 'done' : 'rest' : step === 'ask' || step === 'review' ? 'choose' : 'rest'}
    about={<><CompanyMark name={job.company} size="md" /><span><strong>{job.title}</strong><small>{job.company}</small></span></>}
    action={!done && step !== 'failed' && <button type="button" className="ghost" onClick={onLeave}>Close</button>}>
    {step === 'review' ? <Review review={review} doc={doc} facts={facts} voice={voice}>
      <Voice text={kept ? `${many(kept, 'line')} changed` : review.edits.length ? 'Same as your main resume' : gaps.length ? 'Nothing to change for this job' : 'Your main resume already fits this job'} />
      <div className="st-acts">
        {gaps.length > 0 && <p className="st-p">They {kept ? 'also ' : ''}ask for {gaps.slice(0, 4).join(', ')}{gaps.length > 4 ? ' and more' : ''}. That isn’t on your resume, so it was left out.</p>}
        <p className="st-p">Click any line to change it.</p>
        {unimproved}
        <div className="st-row">
          <button type="button" className={sent ? 'ghost' : 'solid'} onClick={save}>Save PDF</button>
          {sent && !job.closed && job.url && <button type="button" className="solid" onClick={apply}>Apply <Glyph name="ext" size={13} className="ext" /></button>}
          <button type="button" className="ghost" onClick={onLeave}>Done</button>
          <End>{review.canUndo && <button type="button" className="txt" title="Undo (⌘Z)" onClick={review.undo}>Undo</button>}</End>
        </div>
      </div>
    </Review> : <>
      <Voice text={step === 'ask' && question ? where ? `Where did you work with ${question.skill!}?` : question.ask : voice} />
      <div className="st-acts" key={`${step}-${question?.id ?? ''}-${String(where)}`}>
        {step === 'match' && asks.length > 0 && <ul className="st-asks">{asks.slice(0, SHOWN).map((a, i) => <li key={a.names.join()} className={met(a) ? 'ok' : ''} style={{ animationDelay: `${String(i * 90)}ms` }}>
          <i>{met(a) && <Glyph name="check" size={10} width={2.4} />}</i>{named(a)}</li>)}</ul>}
        {step === 'ask' && unimproved}
        {step === 'ask' && question && (where
          ? <Say label={`Where did you work with ${question.skill!}?`} rows={2} placeholder="A class, a project, a job" action="Next" onSend={(t) => settle('have', t)}><button type="button" className="ghost" onClick={() => settle('have')}>Skip</button></Say>
          : <div className="st-row"><button type="button" className="solid" onClick={() => setWhere(true)}>Yes</button><button type="button" className="ghost" onClick={() => settle('not')}>No</button><button type="button" className="ghost" onClick={() => settle('skip')}>Skip</button></div>)}
        {step === 'paste' && <>
          <p className="st-p">Paste it from the job’s page.</p>
          <Say label="Job description" rows={8} long action="Next" onSend={(t) => { setDetails(extractJobDetails(t, { acquisition: 'available' })); setStep('match'); }} />
        </>}
        {step === 'connect' && <Connect state={state} onLater={() => { plain.current = true; setStep('write'); }} onCheck={async () => { const s = await engine.state(); setState(s); if (s === 'ready') setStep('write'); return s; }} />}
        {step === 'failed' && <><p className="st-p" role="alert">{error}</p><div className="st-row"><button type="button" className="solid" onClick={() => { setTries((n) => n + 1); setStep(ended ? 'write' : 'match'); }}>Retry</button><button type="button" className="ghost" onClick={onLeave}>Back</button></div></>}
      </div>
    </>}
  </Desk>;
}
