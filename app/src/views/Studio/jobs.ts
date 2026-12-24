import type { Database } from '@/db/types';
import { getJobDetails } from '@/details/cache';
import { extractJobDetails } from '@/details/extract';
import type { StudioJob } from './Tailor';

export interface TailorJob { id: string; company: string; title: string }
const FIELD = (name: string): string => `COALESCE(CASE WHEN json_valid(p.data) THEN json_extract(p.data,'$.${name}') END, '')`;

/** Saved jobs that are still open, newest first. */
export function tailorable(db: Database): Promise<TailorJob[]> {
  return db.query<TailorJob>(`SELECT p.id, ${FIELD('company')} AS company, ${FIELD('title')} AS title FROM applications a JOIN postings_cache p ON p.id = a.posting_id
    WHERE a.status = 'saved' AND p.closed_at IS NULL ORDER BY a.updated_at DESC, p.id`);
}

export async function studioJob(db: Database, id: string): Promise<StudioJob | null> {
  const row = await db.queryOne<TailorJob & { url: string; closed_at: string | null; description: string | null }>(`SELECT p.id, ${FIELD('company')} AS company, ${FIELD('title')} AS title, ${FIELD('url')} AS url, p.closed_at, p.description FROM postings_cache p WHERE p.id = ?`, [id]);
  if (!row) return null;
  const details = (await getJobDetails(db, id))?.details ?? (row.description ? extractJobDetails(row.description, { acquisition: 'unknown' }) : null);
  // A line or two isn't enough to match against.
  return { id, company: row.company, title: row.title, url: row.url, closed: row.closed_at !== null, details: details && details.document.trim().length > 200 ? details : null };
}
