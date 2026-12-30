import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CompanyMark } from '@/components/CompanyMark';
import { useToast } from '@/components/Toast';
import { Panel } from '@/motion/Panel';
import { callsSince, listCalls } from '@/studio/calls';
import { shrink } from '@/studio/pdf/draw';
import type { ResumeDocument } from '@/studio/document';
import { wordsOf, type Answer, type SavedResume, type Version } from '@/studio/store';
import { stageOf } from '@/views/Pipeline/stages';
import type { TailorJob } from './jobs';
import { pdfName, savePdf } from './save-pdf';
import { SaveSource } from './SaveSource';
import { Materials } from './Materials';
import { listMaterials, type Material } from '@/studio/materials';
import { useDatabase } from '@/providers/DatabaseProvider';
import { loadProfile } from '@/profile/profile-store';
import { poolFor } from '@/match/pool';
import { fromResume } from '@/match/from-resume';
import { findResume, matchAll, useMatch } from '@/match/match-store';
import { band, BAND_LABEL } from '@/match/labels';
import { feedSnapshot, feedSubscribe } from '@/views/Feed/feed-store';

const BEST_SHOWN = 5;
/** The files they added, and a way back to the questions with them. */
function YourWork({ doc, onMore }: { doc: ResumeDocument; onMore?: (() => void) | undefined }): ReactNode {
  const { db } = useDatabase();
  const [materials, setMaterials] = useState<Material[] | null>(null);
  useEffect(() => { let off = false; void listMaterials(db).then((m) => { if (!off) setMaterials(m); }).catch(() => { if (!off) setMaterials([]); }); return () => { off = true; }; }, [db]);
  const entries = useMemo(() => [...new Set(doc.resume.lines.filter((l) => l.kind === 'bullet').map((l) => l.entry))].map((entry) => ({ entry, lines: doc.resume.lines.filter((l) => l.entry === entry).map((l) => l.text) })), [doc]);
  if (!materials) return null;
  return <>
    <Materials materials={materials} entries={entries} onChange={setMaterials} />
    {onMore && <div className="st-row" style={{ marginTop: 6 }}><button type="button" className="ghost" onClick={onMore}>Add what came of your work</button></div>}
  </>;
}
/** The open jobs this resume fits best, among the ones the person can take. */
function BestFits({ skip, onJob }: { skip: ReadonlySet<string>; onJob: (id: string) => void }): ReactNode {
  const { db } = useDatabase();
  const profile = useMemo(() => loadProfile(), []);
  const rows = useSyncExternalStore(feedSubscribe, feedSnapshot).rawRows;
  const match = useMatch();
  // Without a profile, their major says what kind of job they want.
  const kinds = useMemo(() => (match.resume ? fromResume(match.resume.lines, match.resume.text, new Date()).roles ?? [] : []), [match.resume]);
  const open = useMemo(() => poolFor(rows, profile, 1500, kinds), [rows, profile, kinds]);
  useEffect(() => { if (match.resume === undefined) void findResume(db); }, [db, match.resume]);
  useEffect(() => { if (match.resume && open.length) void matchAll(db, open); }, [db, match.resume, open]);
  const best = useMemo(() => open.flatMap((posting) => { const s = match.fits.get(posting.id)?.score; return s != null && !skip.has(posting.id) ? [{ posting, score: s }] : []; })
    .sort((a, b) => b.score - a.score).slice(0, BEST_SHOWN), [open, match.fits, skip]);
  if (!match.resume) return null;
  return <section aria-label="Fits best">
    <h2 className="st-h3">Fits best</h2>
    {best.length ? <div className="st-jobs">{best.map(({ posting, score }) => <button key={posting.id} type="button" className="st-job" title={`${BAND_LABEL[band(score)]}. Tailor this resume to it`} onClick={() => onJob(posting.id)}>
      <CompanyMark name={posting.company} size="md" /><span><strong>{posting.title}</strong><small>{posting.company}</small></span><em className={`st-fit m-${band(score)}`}>{score}</em></button>)}</div>
      : <p className="st-p" style={{ marginTop: 10 }}>{match.progress ? 'Reading open jobs against this resume…' : 'Open Jobs to see the roles this resume fits best.'}</p>}
  </section>;
}

const day = (at: string): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
function Progress({ of: v, stage }: { of: Version | undefined; stage?: string | undefined }): ReactNode {
  if (!v) return <em>Tailor</em>;
  const left = v.edits.filter((e) => e.state === 'open').length;
  if (stage) return <em><i className="kept" aria-hidden="true" />{stageOf(stage).label}</em>;
  return <em><i className={left ? 'wait' : 'kept'} aria-hidden="true" />{left ? `${String(left)} left` : v.fileId ? `Saved ${day(v.updatedAt)}` : 'Ready'}</em>;
}

/** The main resume, the jobs waiting for one, and what was already sent. */
export function Shelf({ doc, saved, main, answers, versions, jobs, stages, busy, onOpen, onMore, onFile, onForget, onJob, onVersion }: {
  doc: ResumeDocument; saved: SavedResume; main: Version | null; answers: Answer[]; versions: Version[]; jobs: TailorJob[]; /** Applications already sent, by job. */ stages: ReadonlyMap<string, string>; busy: boolean;
  onOpen: () => void; /** The few questions again, with files to answer from. */ onMore?: (() => void) | undefined; onFile: (file: File | undefined) => void; onForget: (answer: Answer) => void; onJob: (id: string) => void; onVersion: (version: Version) => void;
}): ReactNode {
  const { toast } = useToast();
  const thumb = useRef<HTMLSpanElement>(null), input = useRef<HTMLInputElement>(null), other = useRef<HTMLInputElement>(null);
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
  const sent = versions.filter((v) => v.resumeId === saved.id || v.fileId), waiting = jobs.filter((j) => !by.has(j.id));
  const done = main && open === 0;
  const skip = useMemo(() => new Set([...by.keys(), ...waiting.map((j) => j.id)]), [by, waiting]);
  const improved = words.size;
  const used = useMemo(() => callsSince(listCalls(), new Date(Date.now() - 7 * 86_400_000)), []);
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
          <SaveSource saved={saved} doc={doc} words={words} />
          <button type="button" className="ghost" disabled={busy} onClick={() => input.current?.click()}>Replace</button>
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="New resume PDF" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </section>
      <section aria-label="Tailored">
        <h2 className="st-h3">Tailored</h2>
        {sent.length > 0 ? <div className="st-jobs">{sent.map((v) => { const [title, company = ''] = v.label.split(' · '); return <button key={v.id} type="button" className="st-job" onClick={() => onVersion(v)}>
          <CompanyMark name={company} size="md" /><span><strong>{title}</strong><small>{company}{v.letter ? ' · Cover letter' : ''}</small></span><Progress of={v} stage={stages.get(v.postingId)} /></button>; })}</div>
          : <p className="st-p" style={{ marginTop: 10 }}>Open a job and press Tailor. The resume you make for it stays here.</p>}
        <div className="st-row" style={{ marginTop: 14 }}><Link to="/jobs" className="ghost">Find jobs</Link></div>
      </section>
      <BestFits skip={skip} onJob={onJob} />
      {waiting.length > 0 && <section aria-label="Saved jobs">
        <h2 className="st-h3">Saved jobs</h2>
        <div className="st-jobs">{waiting.map((j) => <button key={j.id} type="button" className="st-job" onClick={() => onJob(j.id)}>
          <CompanyMark name={j.company} size="md" /><span><strong>{j.title}</strong><small>{j.company}</small></span><Progress of={undefined} /></button>)}</div>
      </section>}
      <section aria-label="Your work">
        <h2 className="st-h3">Your work</h2>
        <p className="st-p" style={{ marginTop: 10 }}>Old resumes, reports, papers, slides, or a link to your GitHub or portfolio. Nightjar looks in them for what came of your work and offers it when it asks.</p>
        <YourWork doc={doc} onMore={onMore} />
      </section>
      <section aria-label="Word or LaTeX">
        <h2 className="st-h3">Word or LaTeX</h2>
        <p className="st-p" style={{ marginTop: 10 }}>{saved.setup.source ? `Your changes go into ${saved.setup.source.fileName} too.` : 'Add the file your PDF came from, and your changes go into it too.'}</p>
        <div className="st-row" style={{ marginTop: 14 }}><button type="button" className="ghost" disabled={busy} onClick={() => other.current?.click()}>{saved.setup.source ? 'Replace' : 'Add'}</button></div>
        <input ref={other} type="file" accept=".docx,.tex" hidden aria-label="Word or LaTeX file" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </section>
      {said.length > 0 && <section aria-label="Your answers">
        <h2 className="st-h3">Your answers</h2>
        <ul className="st-said">{said.map((a) => <li key={a.id}><span><small>{a.question}</small>{a.answer || (a.stance === 'have' ? 'Yes' : 'No')}</span><button type="button" className="txt" aria-label={`Remove your answer: ${a.question}`} onClick={() => onForget(a)}>Remove</button></li>)}</ul>
      </section>}
      {used > 0 && <p className="st-p">Claude was used {used === 1 ? 'once' : `${String(used)} times`} in the last 7 days.</p>}
    </div>
  </div></Panel>;
}
