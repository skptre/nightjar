import type { Database } from '@/db/database';
import { transitionApplicationStatus } from '@/outcomes/outcome-service';
export async function saveJob(db: Database, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.run(`INSERT INTO applications (posting_id,status,created_at,updated_at)
    VALUES (?,'saved',?,?) ON CONFLICT(posting_id) DO UPDATE SET
    status = CASE WHEN status IN ('new','skipped') THEN 'saved' ELSE status END`, [id, now, now]);
}
export async function markJobApplied(db: Database, id: string): Promise<void> {
  await saveJob(db, id);
  const row = await db.queryOne<{ status: string }>('SELECT status FROM applications WHERE posting_id = ?', [id]);
  if (row?.status === 'saved') await transitionApplicationStatus(db, id, 'applied');
}

export interface HiddenJob { id: string; title: string; company: string }
/** Jobs marked "Not interested" that are still open, most recent first. */
export async function hiddenJobs(db: Database): Promise<HiddenJob[]> {
  return db.query<HiddenJob>(`SELECT p.id, COALESCE(json_extract(p.data,'$.title'),'Untitled role') AS title,
    COALESCE(json_extract(p.data,'$.company'),'') AS company
    FROM applications a JOIN postings_cache p ON p.id = a.posting_id
    WHERE a.status = 'skipped' AND p.closed_at IS NULL ORDER BY a.updated_at DESC`);
}
export async function showAgain(db: Database, ids: string[]): Promise<void> {
  await db.batch(ids.map((id) => ({ sql: "DELETE FROM applications WHERE posting_id = ? AND status = 'skipped'", params: [id] })));
}
