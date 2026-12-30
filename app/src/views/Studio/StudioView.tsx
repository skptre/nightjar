import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { claudeCode, type Engine } from '@/studio/engine';
import { ResumeDocument } from '@/studio/document';
import { ResumeOpenError } from '@/studio/pdf/resume-pdf';
import { belongs, KIND_NAMES, kindOf } from '@/studio/source/source';
import { addResume, addSource, currentResume, getAnswers, getFile, getVersion, listVersions, MAIN, readAgain, removeAnswer, stillFits, type Answer, type SavedResume, type Version } from '@/studio/store';
import { Panel } from '@/motion/Panel';
import { stagesOf, studioJob, tailorable, type TailorJob } from './jobs';
import { nextJob, type BackFrom, type StudioFrom } from './next';
import { Letter } from './Letter';
import { savePdf } from './save-pdf';
import { Setup } from './Setup';
import { Shelf } from './Shelf';
import { Tailor, type StudioJob } from './Tailor';
import './studio.css';

/** In a browser there is no Claude Code. `nightjar_studio_demo` stands one in while working on the screens. */
async function pickEngine(): Promise<Engine> {
  if (import.meta.env.DEV && localStorage.getItem('nightjar_studio_demo')) return (await import('@/studio/testing/demo-engine')).demoEngine;
  return claudeCode;
}

interface Open { saved: SavedResume; doc: ResumeDocument; main: Version | null }

export function StudioView(): ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  /** Where they pressed Tailor, to bring them back there, and the jobs after it there. */
  const came = useLocation().state as StudioFrom | null, from = came?.from, queue = came?.next;
  const jobId = params.get('job'), letter = params.has('letter');
  const [open, setOpen] = useState<Open | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [jobs, setJobs] = useState<TailorJob[]>([]);
  const [stages, setStages] = useState<ReadonlyMap<string, string>>(new Map());
  const [engine, setEngine] = useState<Engine | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<false | 'review' | 'more'>(false);
  const [job, setJob] = useState<{ job: StudioJob; version: Version | null } | null>(null);
  const [tries, setTries] = useState(0);

  const refresh = useCallback(async (): Promise<number> => { const [v, j] = await Promise.all([listVersions(db), tailorable(db)]), s = await stagesOf(db, v.map((x) => x.postingId)); setVersions(v); setJobs(j); setStages(s); return v.length; }, [db]);
  useEffect(() => {
    let off = false;
    void (async () => {
      const [chosen, saved, said] = await Promise.all([pickEngine(), currentResume(db), getAnswers(db)]);
      let next: Open | null = null;
      if (saved) {
        const bytes = await getFile(db, saved.fileId);
        if (!bytes) throw new Error('missing');
        const doc = await ResumeDocument.open(bytes), main = await getVersion(db, saved.id, MAIN);
        next = stillFits(saved, main, doc.resume.lines) ? { saved, doc, main } : { saved: await readAgain(db, saved), doc, main: null };
      }
      const tailored = await refresh();
      if (off) return;
      setEngine(chosen); setAnswers(said); setOpen(next); setState('ready');
      // Straight back to where they left off, unless they were done or put it off. With resumes to come back to, it opens on those.
      if (next && !tailored && next.saved.setup.step !== 'done' && next.saved.setup.step !== 'review') setWorking('review');
    })().catch(() => { if (!off) setState('failed'); });
    return () => { off = true; };
  }, [db, refresh, tries]);

  useEffect(() => {
    setJob(null);
    if (!jobId || !open) return;
    let off = false;
    void Promise.all([studioJob(db, jobId), getVersion(db, open.saved.id, jobId)]).then(([found, version]) => {
      if (off) return;
      if (!found) { toast('That job is no longer here.', 'error'); void navigate('/studio', { replace: true }); return; }
      setJob({ job: found, version });
    }).catch(() => { if (!off) { toast('Couldn’t open that job. Please try again.', 'error'); void navigate('/studio', { replace: true }); } });
    return () => { off = true; };
    // Only a different job or a different resume reopens it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, jobId, open?.saved.id, navigate, toast]);

  const take = useCallback((file: File | undefined): void => {
    if (!file) return;
    setBusy(true); setError('');
    const kind = kindOf(file.name);
    if (kind || /\.doc$/i.test(file.name)) {
      const say = (words: string): void => { setError(words); if (open) toast(words, 'error'); setBusy(false); };
      if (!kind) { say('That’s an older Word file. Save it as .docx first.'); return; }
      if (!open) { say(`Add the PDF first. Then add this ${KIND_NAMES[kind]} file, and your changes go into both.`); return; }
      void (async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length > 20_000_000 || !await belongs(kind, bytes, open.doc.resume.lines)) { say('That file doesn’t match this resume. Add the one your PDF was made from.'); return; }
        const saved = await addSource(db, open.saved, kind, file.name, bytes);
        setOpen((o) => o && { ...o, saved }); setBusy(false); toast(`Added ${file.name}`);
      })().catch(() => say('Couldn’t read that file. Is it a Word or LaTeX file?'));
      return;
    }
    void (async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const doc = await ResumeDocument.open(bytes);
      if (!doc.resume.lines.some((l) => l.kind === 'bullet')) throw new Error('empty');
      const saved = await addResume(db, file.name, bytes);
      setOpen({ saved, doc, main: null }); setWorking('review');
    })().catch((e: unknown) => {
      const words = e instanceof ResumeOpenError ? e.message : e instanceof Error && e.message === 'empty' ? 'Couldn’t find any bullet points in that PDF. Is it your resume?' : 'Couldn’t save that resume. Please try again.';
      setError(words); if (open) toast(words, 'error');
    }).finally(() => setBusy(false));
  }, [db, open, toast]);
  const leave = useCallback((): void => { setWorking(false); void refresh().catch(() => undefined); if (jobId) void navigate(from ?? '/studio', from ? { state: { tailored: jobId } satisfies BackFrom } : undefined); }, [jobId, from, navigate, refresh]);
  const onMain = useCallback((main: Version) => setOpen((o) => o && { ...o, main }), []);
  const onSaved = useCallback((saved: SavedResume) => setOpen((o) => o && { ...o, saved }), []);
  const onVersion = useCallback((v: Version) => setVersions((all) => [v, ...all.filter((x) => x.id !== v.id)]), []);
  const forget = (a: Answer): void => { void removeAnswer(db, a.id).then(() => setAnswers((all) => all.filter((x) => x.id !== a.id))).catch(() => toast('Couldn’t remove that. Please try again.', 'error')); };
  const openVersion = (v: Version): void => {
    if (open && v.resumeId === open.saved.id) { void navigate(`/studio?job=${encodeURIComponent(v.postingId)}`); return; }
    // Made from a resume since replaced: the file that was sent is still here.
    if (v.fileId) void getFile(db, v.fileId).then((bytes) => bytes && savePdf(`${v.label.split(' · ').at(-1) ?? 'Resume'}.pdf`, bytes)).catch(() => toast('Couldn’t open that file.', 'error'));
  };

  // The newest one: a letter or a change may have been saved since the job was opened.
  const current = open && job ? versions.find((v) => v.resumeId === open.saved.id && v.postingId === job.job.id) ?? job.version : null;
  const go = (more: string): void => { if (jobId) void navigate(`/studio?job=${encodeURIComponent(jobId)}${more}`, { replace: true, state: { from, next: queue } satisfies StudioFrom }); };
  // Straight on to the next job in the list they came from, skipping ones already done for this resume.
  const after = open && queue ? nextJob(queue, new Set(versions.filter((v) => v.resumeId === open.saved.id).map((v) => v.postingId))) : null;
  const onNext = after ? (): void => { void navigate(`/studio?job=${encodeURIComponent(after.id)}`, { state: { from, next: after.rest } satisfies StudioFrom }); } : undefined;
  let body: ReactNode = null;
  if (state === 'failed') body = <Panel className="st-panel"><div className="st-drop"><div><h1 className="st-h">Couldn’t open your resume.</h1><p className="st-p" role="alert">Your files are still saved.</p><button type="button" className="solid" onClick={() => { setState('loading'); setTries((n) => n + 1); }}>Retry</button></div></div></Panel>;
  else if (state === 'loading' || !engine) body = <Panel className="st-panel" aria-busy="true"><span className="sr-only" role="status">Opening your resume</span></Panel>;
  else if (!open) body = <Drop onFile={take} error={error} busy={busy} />;
  else if (jobId && letter && job && current) body = <Letter key={job.job.id} job={job.job} version={current} doc={open.doc} main={open.main} answers={answers} engine={engine} onAnswers={setAnswers} onVersion={onVersion} onBack={() => go('')} onLeave={leave} />;
  else if (jobId) body = job ? <Tailor key={`${open.saved.id}-${job.job.id}`} job={job.job} version={current} doc={open.doc} saved={open.saved} main={open.main} answers={answers} engine={engine} onSaved={onSaved} onAnswers={setAnswers} onVersion={onVersion} onLeave={leave} onNext={onNext} onLetter={() => go('&letter')} /> : <Panel className="st-panel" aria-busy="true"><span /></Panel>;
  else if (working) body = <Setup key={open.saved.id} start={working} doc={open.doc} saved={open.saved} main={open.main} answers={answers} engine={engine} onSaved={onSaved} onAnswers={setAnswers} onVersion={onMain} onLeave={leave} />;
  else body = <Shelf doc={open.doc} saved={open.saved} main={open.main} answers={answers} versions={versions} jobs={jobs} stages={stages} busy={busy} onOpen={() => setWorking('review')} onMore={() => setWorking('more')} onFile={take} onForget={forget} onJob={(id) => void navigate(`/studio?job=${encodeURIComponent(id)}`)} onVersion={openVersion} />;
  return <div className="page page-enter"><div className="st">{body}</div></div>;
}

function Drop({ onFile, error, busy }: { onFile: (file: File | undefined) => void; error: string; busy: boolean }): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pick = (): void => input.current?.click();
  const bars = useMemo(() => [92, 78, 88, 64, 0, 90, 72, 84, 58, 0, 82, 66], []);
  return <Panel className="st-panel" aria-label="Add your resume" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
    onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}>
    <div className="st-drop">
      <div>
        <h1 className="st-h">Drop in your resume.</h1>
        <p className="st-p">A PDF. It keeps its look, and your original is never changed.</p>
        <button type="button" className="solid" disabled={busy} onClick={pick}>{busy ? 'Opening…' : 'Choose PDF'}</button>
        {error && <p className="st-err" role="alert">{error}</p>}
        <input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="Resume PDF" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      <button type="button" className={`st-zone ${over ? 'over' : ''}`} tabIndex={-1} aria-hidden="true" onClick={pick}>
        <span className="st-stack">{[0, 1, 2].map((n) => <div key={n}><b />{bars.map((w, i) => <b key={i} className={n === 2 ? i === 2 ? 'wait' : i === 7 ? 'kept' : '' : ''} style={{ width: `${String(w)}%`, height: w ? undefined : 4, background: w ? undefined : 'none' }} />)}</div>)}</span>
      </button>
    </div>
  </Panel>;
}
