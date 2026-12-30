/** Which resume lines are worth asking about, judged by the jobs the resume fits best. */
import type { JobFit } from './engine';
import type { Evidence } from './fit-score';

/**
 * For each resume line, how many asks of its best-fitting jobs it backs only partly. Saying
 * what came of such a line is what can turn "partly" into "shown" where it matters most.
 * Required asks count double. Empty until the match has scored enough jobs.
 */
/** `wanted` keeps only jobs of the kinds they want, when known. */
export function worthAsking(fits: ReadonlyMap<string, JobFit>, lines: readonly Evidence[], top = 30, wanted?: (id: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  const pool = wanted ? [...fits].filter(([id]) => wanted(id)).map(([, f]) => f) : [...fits.values()];
  if (pool.length < 20) return out;
  const best = pool.filter((f) => f.score !== null && f.counted >= 3).sort((a, b) => b.score! - a.score!).slice(0, top);
  for (const f of best) for (const a of f.asks) {
    if (a.level !== 'partly' || a.line < 0) continue;
    const text = lines[a.line]?.text; if (!text) continue;
    out.set(text, (out.get(text) ?? 0) + (a.ask.kind === 'must' ? 2 : 1));
  }
  return out;
}
