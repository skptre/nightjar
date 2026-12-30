/*
 * The job match for this session: the person's resume as read, every job's fit as it is
 * worked out, and how far along that is. Lives above the views, so leaving Jobs and
 * coming back keeps every score.
 *
 * Two sets of scores: `fits` fills in as each piece is done, for the numbers on screen;
 * `settled` changes only when a whole run ends, for ordering, so the list never moves
 * under someone's cursor while they read it.
 */
import { useSyncExternalStore } from 'react';
import type { Database } from '@/db/types';
import { matchJobs, type JobFit, type MatchRun } from './engine';
import { modelState, onModelState, type ModelState } from './model';
import { loadMatchResume, type MatchResume } from './resume';
import { RESUME_CHANGED } from '@/studio/store';

export interface MatchState {
  /** undefined while it is being looked for; null when there is none. */
  resume: MatchResume | null | undefined;
  fits: ReadonlyMap<string, JobFit>;
  settled: ReadonlyMap<string, JobFit>;
  progress: { done: number; total: number } | null;
  model: ModelState;
}

let state: MatchState = { resume: undefined, fits: new Map(), settled: new Map(), progress: null, model: modelState() };
const listeners = new Set<() => void>();
const emit = (): void => { for (const l of listeners) l(); };
const set = (patch: Partial<MatchState>): void => { state = { ...state, ...patch }; emit(); };
onModelState((model) => set({ model }));
// Each Keep in a review saves the resume; reading it again once they settle is enough.
let soon: ReturnType<typeof setTimeout> | null = null;
if (typeof window !== 'undefined') window.addEventListener(RESUME_CHANGED, () => { if (soon) clearTimeout(soon); soon = setTimeout(() => { soon = null; resumeChanged(); }, 1500); });

export const matchSnapshot = (): MatchState => state;
export function matchSubscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useMatch(): MatchState { return useSyncExternalStore(matchSubscribe, matchSnapshot, matchSnapshot); }

let looking: Promise<MatchResume | null> | null = null;
let run: MatchRun | null = null;
/** Vectors worked out this session, kept across runs. */
const memory = new Map<string, Float32Array>();
/** When a job without a description was last tried. */
const tried = new Map<string, number>();
const RETRY_MS = 10 * 60_000;
/** Every resume's results this session, so switching back is instant. */
const byResume = new Map<string, Map<string, JobFit>>();

/** Reads the resume once a session, or again after Studio changes it. */
export function findResume(db: Database): Promise<MatchResume | null> {
  looking ??= loadMatchResume(db).then((resume) => {
    const was = state.resume?.key;
    const fits = new Map<string, JobFit>(resume ? byResume.get(resume.key) ?? [] : []);
    set({ resume, ...(was !== resume?.key ? { fits, settled: new Map(fits) } : {}) });
    return resume;
  }).catch(() => { set({ resume: null }); return null; });
  return looking;
}

/** Studio added, read again or rewrote the resume: read it again and score anew. */
export function resumeChanged(): void {
  looking = null;
  if (run) run.stopped = true;
  run = null;
  set({ resume: undefined, progress: null });
}

/** Orders by what is scored so far: when someone asks for it, rather than at a moment they don't choose. */
export function settleNow(): void { if (state.settled !== state.fits) set({ settled: state.fits }); }

/**
 * Scores the jobs not yet scored for this resume, in the order given (the order on screen).
 * Once the first `settleAfter` (the ones on screen) are done, the order follows them.
 */
export async function matchAll(db: Database, jobs: readonly { id: string; title: string; description_available?: boolean | undefined }[], settleAfter = 0): Promise<void> {
  const resume = await findResume(db);
  if (!resume) return;
  const fits = byResume.get(resume.key) ?? new Map<string, JobFit>();
  byResume.set(resume.key, fits);
  // A job scored before its description arrived is scored again, but not more than every few minutes.
  const now = Date.now();
  const todo = jobs.filter((j) => { const f = fits.get(j.id); return !f || (!f.described && (j.description_available === true || now - (tried.get(j.id) ?? 0) > RETRY_MS)); });
  for (const j of todo) tried.set(j.id, now);
  // Nothing new: show and order by what is known, as copies, so a later run never changes them in place.
  if (!todo.length) { if (state.settled.size !== fits.size || state.fits.size !== fits.size) set({ fits: new Map(fits), settled: new Map(fits), progress: null }); return; }
  if (run) run.stopped = true;
  const mine: MatchRun = { stopped: false };
  run = mine;
  set({ progress: { done: 0, total: todo.length } });
  try {
    await matchJobs(db, todo, resume.lines, mine, (done, progress) => {
      if (mine.stopped) return;
      for (const [id, fit] of done) fits.set(id, fit);
      const live = new Map(fits);
      const first = settleAfter > 0 && progress.done >= settleAfter && progress.done - done.size < settleAfter;
      set({ fits: live, progress, ...(first ? { settled: live } : {}) });
    }, memory);
  } catch (error) {
    // A failed piece leaves the scores already shown; the next look tries the rest again.
    console.warn('[nightjar] job match stopped:', error);
  }
  if (run === mine) { run = null; set({ settled: new Map(fits), progress: null }); }
}

/** One job now, for someone who opened it before the background run got to it. */
export async function matchOne(db: Database, job: { id: string; title: string }): Promise<void> {
  const resume = await findResume(db);
  if (!resume) return;
  const fits = byResume.get(resume.key) ?? new Map<string, JobFit>();
  byResume.set(resume.key, fits);
  if (fits.get(job.id)?.described) return;
  await matchJobs(db, [job], resume.lines, { stopped: false }, (done) => {
    for (const [id, fit] of done) fits.set(id, fit);
    if (state.resume?.key === resume.key) set({ fits: new Map(fits) });
  }, memory);
}

/** The vectors worked out this session, shared with anything else that scores a resume. */
export const matchMemory = (): Map<string, Float32Array> => memory;

export function resetMatchStore(): void { if (run) run.stopped = true; run = null; looking = null; byResume.clear(); tried.clear(); state = { resume: undefined, fits: new Map(), settled: new Map(), progress: null, model: modelState() }; emit(); }
