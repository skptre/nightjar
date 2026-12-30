/*
 * Scores every open job against the person's resume, in the background and in small
 * pieces so the page never stalls. What each posting asks is read once and kept; each
 * short text goes through the model once and is kept. A second run, or a new resume,
 * costs only the arithmetic: about a fifth of a millisecond a job.
 */
import type { Database } from '@/db/types';
import { ASKS_VERSION, readAsks, type Ask } from './asks';
import { centroid, scoreFit, type AskFit, type Evidence, type Fit } from './fit-score';
import { keep, unsaved, vectorsFor, textKey, type Unsaved } from './vectors';
import { createUIYield, whenCalm } from '@/lib/background';

export interface JobFit extends Omit<Fit, 'asks'> {
  asks: AskFit[];
  /** True when the text model read it; false when only shared words did. */
  sharp: boolean;
  /** False when the posting's description hadn't arrived yet, so it is read again later. */
  described: boolean;
}
export interface MatchRun { stopped: boolean }

const CHUNK = 150;
const counted = (a: Ask): boolean => a.kind === 'must' || a.kind === 'nice';

/** What a posting asks, from what was kept, or read from its description now (then kept). */
export async function asksFor(db: Database, ids: readonly string[], pending?: Unsaved): Promise<Map<string, Ask[] | null>> {
  const out = new Map<string, Ask[] | null>();
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');
  for (const r of await db.query<{ posting_id: string; source: string; asks: string }>(`SELECT posting_id, source, asks FROM match_asks WHERE posting_id IN (${marks})`, [...ids])) {
    // Read before its description arrived, or by an older reading: read again.
    if (!r.source.startsWith(`${String(ASKS_VERSION)}:`)) continue;
    try { out.set(r.posting_id, JSON.parse(r.asks) as Ask[]); } catch { /* read again */ }
  }
  const missing = ids.filter((id) => !out.has(id));
  if (!missing.length) return out;
  const rows = await db.query<{ id: string; description: string | null }>(`SELECT id, description FROM postings_cache WHERE id IN (${missing.map(() => '?').join(',')})`, missing);
  const write: [string, string, string][] = [];
  for (const r of rows) {
    // No description yet: nothing to keep, and it's read again once one arrives.
    if (!r.description) { out.set(r.id, null); continue; }
    const asks = readAsks(r.description);
    out.set(r.id, asks);
    write.push([r.id, `${String(ASKS_VERSION)}:${textKey(r.description)}`, JSON.stringify(asks)]);
  }
  if (pending) pending.asks.push(...write); else await keep(db, { vectors: [], asks: write });
  return out;
}

/** One job, from its asks and title. `memory` holds vectors already worked out; without vectors, shared words decide. */
export function fitOne(asks: readonly Ask[] | null, title: string, lines: readonly Evidence[], memory: Map<string, Float32Array> | null): JobFit {
  const use = (asks ?? []).filter(counted);
  const sharp = !!memory && use.every((a) => memory.has(a.text)) && memory.has(title) && lines.every((l) => memory.has(l.text));
  const fit = sharp
    ? scoreFit(use, lines, { asks: use.map((a) => memory.get(a.text)!), lines: lines.map((l) => memory.get(l.text)!), title: memory.get(title)!, posting: centroid([memory.get(title)!, ...use.map((a) => memory.get(a.text)!)])! })
    : scoreFit(use, lines);
  // Without its description, a title alone is too little to score on.
  return { ...fit, ...(asks === null ? { score: null } : {}), sharp, described: asks !== null };
}

/**
 * Scores the given jobs (best first: the order they're shown), reporting each piece as it
 * is done. Stops between pieces when `run.stopped` is set.
 */
export async function matchJobs(db: Database, jobs: readonly { id: string; title: string }[], lines: readonly Evidence[], run: MatchRun,
  report: (done: Map<string, JobFit>, progress: { done: number; total: number }) => void, memory = new Map<string, Float32Array>()): Promise<void> {
  const pending = unsaved();
  // Background work: it steps aside every few milliseconds, and while the person scrolls, types or watches an animation.
  const breathe = createUIYield(true);
  let model = (await vectorsFor(db, lines.map((l) => l.text), memory, pending)) !== null;
  for (let i = 0; i < jobs.length && !run.stopped; i += CHUNK) {
    await whenCalm();
    const part = jobs.slice(i, i + CHUNK);
    const asks = await asksFor(db, part.map((j) => j.id), pending);
    if (model) model = (await vectorsFor(db, part.flatMap((j) => [j.title, ...(asks.get(j.id) ?? []).filter(counted).map((a) => a.text)]), memory, pending)) !== null;
    const done = new Map<string, JobFit>();
    for (const j of part) { done.set(j.id, fitOne(asks.get(j.id) ?? null, j.title, lines, model ? memory : null)); await breathe(); }
    report(done, { done: Math.min(jobs.length, i + CHUNK), total: jobs.length });
    if (pending.vectors.length + pending.asks.length > 3000) await keep(db, pending);
  }
  await keep(db, pending);
}
