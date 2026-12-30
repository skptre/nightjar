/** How many jobs further down the list go along to the Studio, so the next one is a key away. */
export const UP_NEXT = 50;

/** What the Studio is told when it is opened from a list: where to go back to, and the jobs after this one. */
export interface StudioFrom { from?: string | undefined; next?: string[] | undefined }
/** What the list is told when they come back: the last job tailored, to have it open there. */
export interface BackFrom { tailored?: string }

/** The open jobs after this one, in the order the list shows them. */
export function upNext(rows: readonly { id: string; closed_at?: string | null }[], id: string, most = UP_NEXT): string[] {
  const at = rows.findIndex((r) => r.id === id);
  return at < 0 ? [] : rows.slice(at + 1).filter((r) => !r.closed_at).slice(0, most).map((r) => r.id);
}

/** The next job without a resume made for it yet, and the ones after it. */
export function nextJob(queue: readonly string[], done: ReadonlySet<string>): { id: string; rest: string[] } | null {
  const at = queue.findIndex((id) => !done.has(id));
  return at < 0 ? null : { id: queue[at]!, rest: queue.slice(at + 1) };
}
