import type { Database, SqlValue } from '@/db/types';
import { payTag, parseHighlights } from '@/details/highlights';
import { formatDescription, type DescBlock } from '@/details/format';
import { postingLocations } from '@/lib/location';
import type { FeedPosting } from './feed-sync';

// What a company changed on a posting after the user started tracking it.
// Nothing is recorded when only Nightjar's own reading of the same text improved.

export type ChangeKind = 'title' | 'place' | 'pay' | 'text' | 'reopened';
export interface PostingChange { kind: ChangeKind; before: string | null; after: string | null; at: string }
interface Tracked { listing: Partial<FeedPosting>; description: string | null; closed: boolean }
export type TrackedPostings = Map<string, Tracked>;

export async function trackedPostings(db: Database): Promise<TrackedPostings> {
  const rows = await db.query<{ id: string; data: string; description: string | null; closed_at: string | null }>(
    `SELECT p.id, p.data, p.description, p.closed_at FROM postings_cache p
     INNER JOIN applications a ON a.posting_id = p.id WHERE a.status NOT IN ('new', 'skipped')`);
  return new Map(rows.flatMap((row) => {
    try { return [[row.id, { listing: JSON.parse(row.data) as Partial<FeedPosting>, description: row.description, closed: row.closed_at !== null }]]; } catch { return []; }
  }));
}

const places = (listing: Partial<FeedPosting>): string[] => postingLocations(listing.locations ?? [], listing.location);
const pay = (listing: Partial<FeedPosting>): string | null => payTag(parseHighlights(listing.highlights)?.pay);
const plain = (text: string | undefined): string => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Everything that differs between the posting as tracked and as it is listed now. */
export function changesIn(old: Tracked, next: Partial<FeedPosting>, at: string): PostingChange[] {
  const out: PostingChange[] = [];
  const was = old.listing;
  if (old.closed) out.push({ kind: 'reopened', before: null, after: null, at });
  // Another copy of the same job, say the company's own page after a community list, words things its own way.
  if (was.source !== next.source || was.source_job_id !== next.source_job_id) return out;
  if (was.title && next.title && plain(was.title) !== plain(next.title)) out.push({ kind: 'title', before: was.title, after: next.title, at });
  const sameSource = JSON.stringify([was.location, was.locations]) === JSON.stringify([next.location, next.locations]);
  const [here, there] = [places(was), places(next)];
  if (!sameSource && here.length && there.length && [...here].sort().join('|') !== [...there].sort().join('|')) {
    out.push({ kind: 'place', before: here.join(' · '), after: there.join(' · '), at });
  }
  // A new reading of the same text also gives a new hash; that comes with a new version.
  const edited = Boolean(was.description_sha256 && next.description_sha256) && was.description_sha256 !== next.description_sha256
    && was.description_version === next.description_version;
  const [paid, pays] = [pay(was), pay(next)];
  if (pays && paid !== pays && (edited || was.compensation !== next.compensation)) out.push({ kind: 'pay', before: paid, after: pays, at });
  if (edited) out.push({ kind: 'text', before: old.description, after: null, at });
  return out;
}

export const changeStatement = (postingId: string, change: PostingChange): { sql: string; params: SqlValue[] } =>
  ({ sql: 'INSERT INTO posting_changes (posting_id, kind, before, after, at) VALUES (?, ?, ?, ?, ?)', params: [postingId, change.kind, change.before, change.after, change.at] });

const linesOf = (blocks: readonly DescBlock[]): string[] => blocks.flatMap((block) => block.kind === 'list' ? block.items ?? [] : [block.text ?? '']).filter((line) => plain(line));

/** Lines the company took out and put in. */
export function textDiff(before: string, after: string): { removed: string[]; added: string[] } {
  const [old, now] = [linesOf(formatDescription(before)), linesOf(formatDescription(after))];
  const [had, has] = [new Set(old.map(plain)), new Set(now.map(plain))];
  return { removed: old.filter((line) => !has.has(plain(line))), added: now.filter((line) => !had.has(plain(line))) };
}

export interface ShownChange extends PostingChange { diff?: { removed: string[]; added: string[] } }

/** The changes worth showing, oldest first. An edit that altered no wording is left out. */
export async function postingChanges(db: Database, postingId: string): Promise<ShownChange[]> {
  const rows = await db.query<PostingChange>('SELECT kind, before, after, at FROM posting_changes WHERE posting_id = ? ORDER BY id', [postingId]);
  if (!rows.length) return [];
  const current = await db.queryOne<{ description: string | null }>('SELECT description FROM postings_cache WHERE id = ?', [postingId]);
  let later = current?.description ?? null;
  const shown: ShownChange[] = [];
  for (const row of [...rows].reverse()) {
    if (row.kind !== 'text') { shown.unshift(row); continue; }
    const diff = row.before && later ? textDiff(row.before, later) : undefined;
    // An edit made before the previous text was fetched has none of its own; the next one back then spans both.
    later = row.before ?? later;
    if (diff && !diff.removed.length && !diff.added.length) continue;
    shown.unshift({ ...row, ...(diff ? { diff } : {}) });
  }
  return shown;
}
