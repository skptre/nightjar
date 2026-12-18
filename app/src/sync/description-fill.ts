import type { Database } from '@/db/database';
import { isTauri } from '@/lib/platform';
import { yieldToUser } from '@/lib/background';
import { DescriptionPackCache, descriptionReference } from './description-packs';
import { fetchVerified, fetchWithRetry, getFeedBaseUrl, getStoredDetailsRef, type FileRef } from './feed-sync';

/*
 * Listings arrive without description text so the first screen is fast. This
 * fills descriptions in afterwards, newest jobs first, a round at a time, so
 * pay, highlights and eligibility appear while the user is already browsing.
 */

export interface FillResult {
  filled: number;
  failed: number;
  remaining: number;
}

export interface FillOptions {
  baseUrl?: string;
  /** Most descriptions to fill in this round. */
  limit?: number;
  now?: Date;
}

const DEFAULT_ROUND = 1500;
const WRITE_BATCH = 50;
// A description that failed (missing pack, bad checksum) is retried after this.
const RETRY_AFTER_MS = 60 * 60 * 1000;

const PENDING = `FROM postings_cache
  WHERE closed_at IS NULL AND description IS NULL AND json_valid(data)
    AND json_extract(data, '$.description_sha256') IS NOT NULL
    AND (description_attempted_at IS NULL OR description_error IS NULL OR description_attempted_at < ?)`;

let indexCache: { sha256: string; packs: Record<string, string> } | null = null;

async function loadPacks(baseUrl: string, ref: FileRef): Promise<Record<string, string>> {
  if (indexCache?.sha256 === ref.sha256) return indexCache.packs;
  const index = await fetchVerified<{ format: number; packs: Record<string, string> }>(baseUrl, ref);
  if (index.format !== 1 || typeof index.packs !== 'object' || index.packs === null) {
    throw new Error('Invalid description index');
  }
  indexCache = { sha256: ref.sha256, packs: index.packs };
  return index.packs;
}

export async function countPendingDescriptions(db: Database, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RETRY_AFTER_MS).toISOString();
  const row = await db.queryOne<{ count: number }>(`SELECT COUNT(*) AS count ${PENDING}`, [cutoff]);
  return row?.count ?? 0;
}

export async function fillDescriptions(db: Database, options: FillOptions = {}): Promise<FillResult> {
  const ref = getStoredDetailsRef();
  if (!ref) return { filled: 0, failed: 0, remaining: 0 };
  const baseUrl = options.baseUrl ?? getFeedBaseUrl();
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - RETRY_AFTER_MS).toISOString();

  const rows = await db.query<{ id: string; sha: string }>(
    `SELECT id, json_extract(data, '$.description_sha256') AS sha ${PENDING}
     ORDER BY COALESCE(json_extract(data, '$.posted_at'), first_seen_at) DESC, id
     LIMIT ?`, [cutoff, options.limit ?? DEFAULT_ROUND]);
  if (rows.length === 0) return { filled: 0, failed: 0, remaining: 0 };

  const packs = await loadPacks(baseUrl, ref);
  const cache = new DescriptionPackCache(async (relative) => {
    const response = await fetchWithRetry(`${baseUrl}/${relative}`);
    if (!response.ok) throw new Error(`Description pack unavailable (HTTP ${String(response.status)})`);
    return response.text();
  });

  let filled = 0;
  let failed = 0;
  const attemptedAt = now.toISOString();
  for (let start = 0; start < rows.length; start += WRITE_BATCH) {
    const batch = rows.slice(start, start + WRITE_BATCH);
    const results = await Promise.all(batch.map(async (row) => {
      const reference = descriptionReference(row.sha, packs);
      if (!reference) return { row, error: 'Description is not in the published index' };
      // Verified against the published hash first; a leading byte-order mark is
      // then dropped, as some SQLite bridges would drop it anyway.
      try { return { row, text: (await cache.get(reference)).replace(/^\uFEFF/, '') }; }
      catch (error: unknown) { return { row, error: error instanceof Error ? error.message : String(error) }; }
    }));
    const statements = results.map((result) => 'text' in result
      // Guard on the hash: a sync may have replaced this listing in the meantime.
      ? { sql: `UPDATE postings_cache SET description = ?, description_error = NULL,
            description_attempted_at = ? WHERE id = ? AND json_extract(data, '$.description_sha256') = ?`,
        params: [result.text!, attemptedAt, result.row.id, result.row.sha] }
      : { sql: `UPDATE postings_cache SET description_error = ?, description_attempted_at = ?
            WHERE id = ? AND description IS NULL`,
        params: [result.error!, attemptedAt, result.row.id] });
    for (const result of results) {
      if ('text' in result) filled++;
      else failed++;
    }
    if (isTauri()) await db.batch(statements);
    else await db.transaction(async (tx) => { for (const s of statements) await tx.run(s.sql, s.params); });
    await yieldToUser();
  }

  return { filled, failed, remaining: await countPendingDescriptions(db, now) };
}
