import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CompanyMark } from '@/components/CompanyMark';
import { useToast } from '@/components/Toast';
import { Panel } from '@/motion/Panel';
import { shrink } from '@/studio/pdf/draw';
import type { ResumeDocument } from '@/studio/document';
import { wordsOf, type Answer, type SavedResume, type Version } from '@/studio/store';
import type { TailorJob } from './jobs';
import { pdfName, savePdf } from './save-pdf';

const day = (at: string): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
function Progress({ of: v }: { of: Version | undefined }): ReactNode {
  if (!v) return <em>Tailor</em>;
  const left = v.edits.filter((e) => e.state === 'open').length;
  return <em><i className={left ? 'wait' : 'kept'} aria-hidden="true" />{left ? `${String(left)} left` : v.fileId ? `Saved ${day(v.updatedAt)}` : 'Ready'}</em>;
}

/** The main resume, the jobs waiting for one, and what was already sent. */
export function Shelf({ doc, saved, main, answers, versions, jobs, busy, onOpen, onFile, onForget, onJob, onVersion }: {
  doc: ResumeDocument; saved: SavedResume; main: Version | null; answers: Answer[]; versions: Version[]; jobs: TailorJob[]; busy: boolean;
  onOpen: () => void; onFile: (file: File | undefined) => void; onForget: (answer: Answer) => void; onJob: (id: string) => void; onVersion: (version: Version) => void;
}): ReactNode {
  const { toast } = useToast();
  const thumb = useRef<HTMLSpanElement>(null), input = useRef<HTMLInputElement>(null);
  const [drawn, setDrawn] = useState(true);
  const words = useMemo(() => wordsOf(main?.edits ?? []), [main]);
  useEffect(() => {
    let off = false;
    void doc.bake(words).then((b) => {
      const from = b.pages[0]?.canvas, host = thumb.current;
      if (off || !from || !host) return;
      host.replaceChildren(shrink(from, 620 * Math.max(1, window.devicePixelRatio || 1)));
    }).catch(() => { if (!off) setDrawn(false); });
    return () => { off = true; };
  }, [doc, words]);
  const save = (): void => { void doc.bake(words).then((b) => savePdf(pdfName(doc.resume.name), b.bytes)).then((name) => { if (name) toast(`Saved as ${name}`); }).catch(() => toast('Couldn’t save the PDF. Please try again.', 'error')); };
  const open = main?.edits.filter((e) => e.state === 'open').length ?? 0;
  const said = answers.filter((a) => a.stance !== 'skip');
  const by = new Map(versions.filter((v) => v.resumeId === saved.id).map((v) => [v.postingId, v]));
  const waiting = new Set(jobs.map((j) => j.id));
  const older = versions.filter((v) => !waiting.has(v.postingId) && (v.resumeId === saved.id || v.fileId));
  const done = main && open === 0;
  const improved = words.size;
  return <Panel className="st-panel" aria-label="Studio"><div className="st-shelf">
    <button type="button" className={`st-left st-front ${done && improved ? 'done' : 'rest'}`} aria-label="Open your resume" onClick={onOpen}>
      {drawn ? <span ref={thumb} className="st-thumb" /> : <span className="st-thumb none">{saved.fileName}</span>}
    </button>
    <div className="st-scroll-side scroll">
      <section aria-label="Your resume">
        <h1 className="st-h2">{doc.resume.name || 'Your resume'}</h1>
        <p className="st-state"><i className={open || !main ? 'wait' : improved ? 'kept' : ''} aria-hidden="true" />{!main ? 'Some lines could be stronger' : open ? `${String(open)} ${open === 1 ? 'change' : 'changes'} left to look at` : improved ? `${String(improved)} ${improved === 1 ? 'line' : 'lines'} improved` : 'No changes made'}</p>
        <div className="st-row">
          <button type="button" className={done ? 'ghost' : 'solid'} onClick={onOpen}>{done ? 'Edit' : 'Next'}</button>
          <button type="button" className="ghost" onClick={save}>Save PDF</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => input.current?.click()}>Replace</button>
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="New resume PDF" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </section>
      <section aria-label="Jobs">
        <h2 className="st-h3">Saved jobs</h2>
        {jobs.length ? <div className="st-jobs">{jobs.map((j) => <button key={j.id} type="button" className="st-job" onClick={() => onJob(j.id)}>
          <CompanyMark name={j.company} size="md" /><span><strong>{j.title}</strong><small>{j.company}</small></span><Progress of={by.get(j.id)} /></button>)}</div>
          : <p className="st-p" style={{ marginTop: 10 }}>Save a job and it shows up here. <Link to="/jobs" className="link"><span className="u">Jobs</span></Link></p>}
      </section>
      {older.length > 0 && <section aria-label="Earlier versions">
        <h2 className="st-h3">Earlier versions</h2>
        <div className="st-jobs">{older.map((v) => { const [title, company = ''] = v.label.split(' · '); return <button key={v.id} type="button" className="st-job" onClick={() => onVersion(v)}>
          <CompanyMark name={company} size="md" /><span><strong>{title}</strong><small>{company}</small></span><Progress of={v} /></button>; })}</div>
      </section>}
      {said.length > 0 && <section aria-label="Your answers">
        <h2 className="st-h3">Your answers</h2>
        <ul className="st-said">{said.map((a) => <li key={a.id}><span><small>{a.question}</small>{a.answer || (a.stance === 'have' ? 'Yes' : 'No')}</span><button type="button" className="txt" aria-label={`Remove your answer: ${a.question}`} onClick={() => onForget(a)}>Remove</button></li>)}</ul>
      </section>}
    </div>
  </div></Panel>;
}
