import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CompanyMark } from '@/components/CompanyMark';
import { useToast } from '@/components/Toast';
import { Panel } from '@/motion/Panel';
import { useDatabase } from '@/providers/DatabaseProvider';
import type { ResumeDocument } from '@/studio/document';
import { ENGINE_ERRORS, EngineError, type Engine, type EngineState } from '@/studio/engine';
import { jobAsks, jobText } from '@/studio/job';
import { judgeResume } from '@/studio/judge';
import { letterQuestions, STORY_ASK, storyLine, writeLetter } from '@/studio/letter';
import { wholeFont } from '@/studio/pdf/fonts';
import { LETTER, letterHead, letterPdf } from '@/studio/pdf/letter-pdf';
import { saveAnswer, saveLetter, toFacts, wordsOf, type Answer, type Version } from '@/studio/store';
import { Connect } from './Connect';
import { End, Say, Voice } from './Desk';
import { pdfName, savePdf } from './save-pdf';
import type { StudioJob } from './Tailor';

type Step = 'why' | 'story' | 'write' | 'connect' | 'failed' | 'edit';

/** The cover letter for one job. It is typed straight onto the page, which is what the PDF will look like. */
export function Letter({ job, doc, main, version, answers, engine, onAnswers, onVersion, onBack, onLeave }: {
  job: StudioJob; doc: ResumeDocument; main: Version | null; version: Version; answers: Answer[]; engine: Engine;
  onAnswers: (answers: Answer[]) => void; onVersion: (version: Version) => void; onBack: () => void; onLeave: () => void;
}): ReactNode {
  const { db } = useDatabase(), { toast } = useToast();
  const lines = useMemo(() => judgeResume(doc.resume.lines), [doc]), facts = useMemo(() => toFacts(answers, doc.resume.lines), [answers, doc]);
  const now = useMemo(() => { const words = new Map([...wordsOf(main?.edits ?? []), ...wordsOf(version.edits)]); return new Map(lines.map((l) => [l.id, words.get(l.id) ?? l.text])); }, [lines, main, version]);
  const head = useMemo(() => letterHead(doc.resume), [doc]);
  // Picked once. A new answer must not swap the story halfway.
  const [story] = useState(() => storyLine(lines, now, job.details ? jobAsks(job.details, doc.resume, facts) : []));
  const told = answers.find((a) => a.question === STORY_ASK && a.about === story?.text);
  const asks = useMemo(() => letterQuestions(job.company, story), [job.company, story]);
  const [step, setStep] = useState<Step>(version.letter ? 'edit' : 'why');
  const [reason, setReason] = useState(version.letter?.reason ?? ''), [text, setText] = useState(version.letter?.text ?? '');
  const [state, setState] = useState<EngineState>('ready'), [error, setError] = useState(''), [voice, setVoice] = useState('');
  const latest = useRef({ facts, now, told, version, reason, onVersion }); latest.current = { facts, now, told, version, reason, onVersion };
  const date = useMemo(() => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }), []);
  const greeting = `Dear ${job.company} team,`;

  // The LaTeX font isn't on most computers, so the page borrows the one that goes into the PDF.
  useEffect(() => {
    if (head.look !== 'latex' || typeof FontFace === 'undefined') return;
    void wholeFont('CMR10').then(async (bytes) => { if (bytes) document.fonts.add(await new FontFace('Studio Roman', bytes.slice().buffer).load()); }).catch(() => undefined);
  }, [head.look]);

  // Typing is kept a moment after it stops, and at once when leaving.
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const keep = (words: string, why: string, soon = false): void => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    const run = (): void => { waiting.current = null; void saveLetter(db, latest.current.version, { text: words, reason: why }).then((v) => latest.current.onVersion(v)).catch(() => toast('Couldn’t save that change. Please try again.', 'error')); };
    if (soon) { waiting.current = null; run(); } else waiting.current = { run, timer: setTimeout(run, 500) };
  };
  useEffect(() => () => { if (waiting.current) { clearTimeout(waiting.current.timer); waiting.current.run(); } }, []);

  const write = useRef<() => Promise<void>>(async () => undefined);
  const control = useRef<AbortController | null>(null);
  write.current = async () => {
    control.current?.abort(); const mine = new AbortController(); control.current = mine;
    setVoice('Finding the story'); setError('');
    const said = setTimeout(() => setVoice('Writing'), 5000), checking = setTimeout(() => setVoice('Checking every sentence'), 16_000);
    try {
      const s = await engine.state();
      if (mine.signal.aborted) return;
      if (s !== 'ready') { setState(s); setStep('connect'); return; }
      const { facts: known, now: words, told: hard, reason: why } = latest.current;
      const made = await writeLetter({ engine, signal: mine.signal }, { name: doc.resume.name, lines }, words, known, { title: job.title, company: job.company, text: job.details ? jobText(job.details) : '' }, why, hard?.stance === 'have' ? hard.answer : '');
      if (mine.signal.aborted) return;
      if (!made.paragraphs.length) { setError('There wasn’t enough to go on. Tell it more about your work, then retry.'); setStep('failed'); return; }
      const next = made.paragraphs.map((p) => p.text).join('\n\n');
      setText(next); keep(next, why, true); setStep('edit');
    } catch (e) {
      if (!mine.signal.aborted) { setError(e instanceof EngineError ? ENGINE_ERRORS[e.kind] : ENGINE_ERRORS.unknown); setStep('failed'); }
    } finally { clearTimeout(said); clearTimeout(checking); }
  };
  useEffect(() => { if (step !== 'write') return; void write.current(); return () => control.current?.abort(); }, [step]);

  const afterWhy = (): void => setStep(story && !told ? 'story' : 'write');
  const settle = (answer: string): void => {
    if (!story) { setStep('write'); return; }
    void saveAnswer(db, { about: story.text, topic: 'how', question: STORY_ASK, answer, stance: answer ? 'have' : 'skip' }).then((a) => { latest.current.told = a; onAnswers([...answers, a]); setStep('write'); })
      .catch(() => toast('Couldn’t save that answer. Please try again.', 'error'));
  };
  const copy = (): void => { void navigator.clipboard.writeText(`${greeting}\n\n${text.trim()}\n\n${doc.resume.name}`).then(() => toast('Copied')).catch(() => toast('Couldn’t copy the letter. Please try again.', 'error')); };
  const save = (): void => {
    void letterPdf(head, date, greeting, text).then((bytes) => savePdf(pdfName(doc.resume.name, job.company, 'Cover Letter'), bytes)).then((name) => { if (name) toast(`Saved as ${name}`); })
      .catch(() => toast('Couldn’t save the PDF. Please try again.', 'error'));
  };
  const question = step === 'why' ? asks[0] : step === 'story' ? asks[1] : undefined;
  return <Panel className="st-panel" aria-label={`Cover letter for ${job.title} · ${job.company}`}><div className="st-shelf">
    <div className={`st-left st-letter-room scroll ${step === 'write' ? 'read' : step === 'edit' ? 'done' : 'rest'}`}>
      <article className={`st-letter ${head.look} ${step === 'write' ? 'busy' : ''}`} style={{ '--pt': `calc(100cqw / ${String(head.width)})`, '--margin': LETTER.margin, '--size': LETTER.size, '--lead': LETTER.lead, '--gap': LETTER.gap, minHeight: `calc(100cqw * ${String(head.height / head.width)})` } as React.CSSProperties}>
        <b>{head.name}</b>{head.contact && <small>{head.contact}</small>}
        <p>{date}</p><p>{greeting}</p>
        {step === 'edit' ? <div className="st-letter-body"><span aria-hidden="true">{`${text}\n`}</span><textarea aria-label="Cover letter" value={text} spellCheck onChange={(e) => { setText(e.target.value); keep(e.target.value, reason); }} /></div>
          : <div className="st-letter-wait" aria-hidden="true">{[96, 100, 62, 0, 98, 93, 100, 97, 71, 0, 95, 100, 54].map((w, i) => <i key={i} style={{ width: `${String(w)}%`, animationDelay: `${String(i * 90)}ms` }} />)}</div>}
        <p>{head.name}</p>
      </article>
    </div>
    <div className="st-scroll-side scroll">
      <section>
        <div className="st-letter-job"><CompanyMark name={job.company} size="md" /><span><strong>{job.title}</strong><small>{job.company}</small></span></div>
        <Voice text={question?.ask ?? (step === 'edit' ? 'Your cover letter' : step === 'failed' ? 'That didn’t work' : step === 'connect' ? 'Connect Claude to write it' : voice)} />
        <div className="st-acts" key={step}>
          {step === 'why' && <Say label={question!.ask} rows={3} initial={reason} placeholder={question!.hint!} action="Next" onSend={(t) => { setReason(t); latest.current.reason = t; afterWhy(); }}><button type="button" className="ghost" onClick={() => { setReason(''); latest.current.reason = ''; afterWhy(); }}>Skip</button><End>{story && !told && <span className="tnum">1 of 2</span>}</End></Say>}
          {step === 'story' && story && <><p className="st-p st-letter-line">{now.get(story.id)}</p>
            <Say label={STORY_ASK} rows={3} placeholder={question!.hint!} action="Next" onSend={settle}><button type="button" className="ghost" onClick={() => settle('')}>Skip</button><button type="button" className="ghost" onClick={() => setStep('why')}>Back</button><End><span className="tnum">2 of 2</span></End></Say></>}
          {step === 'write' && <div className="st-row"><button type="button" className="ghost" onClick={() => { control.current?.abort(); if (text) setStep('edit'); else setStep('why'); }}>Stop</button></div>}
          {step === 'connect' && <Connect state={state} onLater={onBack} onCheck={async () => { const s = await engine.state(); setState(s); if (s === 'ready') setStep('write'); return s; }} />}
          {step === 'failed' && <><p className="st-p" role="alert">{error}</p><div className="st-row"><button type="button" className="solid" onClick={() => setStep('write')}>Retry</button><button type="button" className="ghost" onClick={() => setStep('why')}>Back</button></div></>}
          {step === 'edit' && <><p className="st-p">Click the page to change anything.{reason ? '' : ' You didn’t say why this company, so the letter doesn’t either.'}</p>
            <div className="st-row"><button type="button" className="solid" disabled={!text.trim()} onClick={copy}>Copy</button><button type="button" className="ghost" disabled={!text.trim()} onClick={save}>Save PDF</button><button type="button" className="ghost" onClick={() => setStep('why')}>Rewrite</button></div></>}
        </div>
      </section>
      <section className="st-row"><button type="button" className="ghost" onClick={onBack}>Resume</button><button type="button" className="ghost" onClick={onLeave}>Done</button></section>
    </div>
  </div></Panel>;
}
