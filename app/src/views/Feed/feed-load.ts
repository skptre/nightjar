import type { Database } from '@/db/database';
import type { Profile } from '@/profile/types';
import { parseCategoryTags } from '@/classify/types';
import { parseRoleDomains } from '@/classify/role-taxonomy';
import { parseHighlights, payTag } from '@/details/highlights';
import { payFromColumns } from '@/details/pay-label';
import { createUIYield } from '@/lib/background';
import type { PostingRowData } from './PostingRow';
import { currentLoadEpoch, feedSnapshot, nextLoadEpoch, profileSignature, setFeed } from './feed-store';

interface PostingQueryRow {
  id: string;
  data: string;
  first_seen_at: string;
  closed_at: string | null;
  category: string | null;
  category_tags: string | null;
  role_classification?: string | null;
  term: string | null;
  eligibility: string | null;
  score: number | null;
  score_breakdown: string | null;
  has_description: number | null;
  application_status: string | null;
  pay_status?: string | null;
  pay_ranges?: string | null;
}

// The list needs only whether a description exists (a boolean); the full text is
// fetched on demand by the row preview and the sheet. Pay comes from the details
// cache as two small JSON fragments rather than the whole cached document.
// Newest first by when the company posted it: datetime() evens out time zones.
// Keep comments out of the SQL itself: the native app rejects any query with a semicolon.
export const CURRENT_JOBS_QUERY = `SELECT p.id, CASE WHEN json_valid(p.data) THEN json_object(
              'company',json_extract(p.data,'$.company'), 'company_slug',json_extract(p.data,'$.company_slug'),
              'title',json_extract(p.data,'$.title'), 'location',json_extract(p.data,'$.location'),
              'locations',json_extract(p.data,'$.locations'), 'url',json_extract(p.data,'$.url'),
              'source',json_extract(p.data,'$.source'), 'compensation',json_extract(p.data,'$.compensation'),
              'posted_at',json_extract(p.data,'$.posted_at'),
              'description_status',json_extract(p.data,'$.description_status'),
              'highlights',json(json_extract(p.data,'$.highlights'))) ELSE p.data END AS data,
              p.first_seen_at, p.closed_at, p.category, p.category_tags,
              CASE WHEN json_valid(p.role_classification) THEN json_object('domain_tags',json_extract(p.role_classification,'$.domain_tags')) END AS role_classification,
              p.term, p.eligibility, p.score, p.score_breakdown,
              (CASE WHEN p.description IS NOT NULL AND p.description != '' THEN 1 ELSE 0 END) AS has_description,
              a.status AS application_status,
              CASE WHEN json_valid(d.details_json) THEN json_extract(d.details_json, '$.compensation.status') END AS pay_status,
              CASE WHEN json_valid(d.details_json) THEN json_extract(d.details_json, '$.compensation.ranges') END AS pay_ranges
       FROM postings_cache p
       LEFT JOIN applications a ON p.id = a.posting_id
       LEFT JOIN job_details_cache d ON d.posting_id = p.id
       WHERE p.closed_at IS NULL
         AND p.id NOT LIKE 'local-%'
         AND (a.posting_id IS NULL OR a.status != 'skipped')
       ORDER BY COALESCE(datetime(json_extract(p.data,'$.posted_at')), datetime(p.first_seen_at)) DESC`;

function parsePostingRow(row: PostingQueryRow): PostingRowData | null {
  try {
    const parsed = JSON.parse(row.data) as Record<string, unknown>;
    return {
      id: row.id,
      company: (parsed['company'] as string) ?? '',
      company_slug: (parsed['company_slug'] as string) ?? '',
      title: (parsed['title'] as string) ?? '',
      location: (parsed['location'] as string) ?? '',
      locations: (parsed['locations'] as string[]) ?? [],
      url: (parsed['url'] as string) ?? '',
      source: (parsed['source'] as string) ?? '',
      first_seen_at: row.first_seen_at ?? (parsed['first_seen_at'] as string) ?? '',
      posted_at: typeof parsed['posted_at'] === 'string' ? parsed['posted_at'] : null,
      closed_at: row.closed_at,
      category: row.category,
      category_tags: parseCategoryTags(row.category_tags, row.category),
      domain_tags: parseRoleDomains(row.role_classification),
      term: row.term,
      eligibility: row.eligibility,
      score: row.score,
      score_breakdown: row.score_breakdown,
      compensation: (parsed['compensation'] as string) ?? null,
      highlights: parseHighlights(parsed['highlights']),
      // The poller's pay wins; the app's own reading of the description is the fallback.
      pay_label: payTag(parseHighlights(parsed['highlights'])?.pay) ?? payFromColumns(row.pay_status ?? null, row.pay_ranges ?? null),
      description_available: row.has_description === 1,
      // description_text is intentionally absent: an absent value means "not yet
      // loaded", so the detail views fetch it on demand.
      description_status: typeof parsed['description_status'] === 'string' ? parsed['description_status'] : undefined,
      application_status: row.application_status,
    };
  } catch {
    return null;
  }
}

/** What the loaded list depends on: synced data, ranking preferences, local changes. */
export function feedSignature(dataToken: string | number | null, profile: Profile | null, reloadKey: number): string {
  return `${String(dataToken ?? '')}::${profileSignature(profile)}::${String(reloadKey)}`;
}

let viewing = false;
/** While Jobs is on screen, a few new rows wait behind "Show" instead of moving the list. */
export function setFeedViewing(value: boolean): void { viewing = value; }

let inflight: { db: Database; signature: string; epoch: number; promise: Promise<void> } | null = null;

/**
 * Load the job list into the feed store, unless it already holds this version.
 * Rows are parsed in short slices so a refresh never freezes scrolling. Rejects
 * if the list can't be read; a superseded load resolves without touching the store.
 */
export function loadFeed(db: Database, signature: string): Promise<void> {
  const snapshot = feedSnapshot();
  if (snapshot.loaded && snapshot.loadedSignature === signature) return Promise.resolve();
  if (inflight?.db === db && inflight.signature === signature && inflight.epoch === currentLoadEpoch()) return inflight.promise;
  const epoch = nextLoadEpoch();
  const superseded = (): boolean => epoch !== currentLoadEpoch();
  const promise = (async () => {
    try {
      const rows = await db.query<PostingQueryRow>(CURRENT_JOBS_QUERY);
      const parsed: PostingRowData[] = [];
      const checkpoint = createUIYield();
      for (const row of rows) {
        if (superseded()) return;
        const posting = parsePostingRow(row);
        if (posting) parsed.push(posting);
        await checkpoint();
      }
      if (superseded()) return;
      const previous = feedSnapshot().rawRows;
      const known = new Set(previous.map((row) => row.id));
      const added = parsed.reduce((n, row) => n + (known.has(row.id) ? 0 : 1), 0);
      // A large jump is the first download still filling in, so show it directly.
      const hold = viewing && previous.length > 0 && added > 0 && added <= Math.max(50, previous.length / 4);
      if (hold) {
        // Refresh existing rows in place; hold genuinely new rows behind "Show"
        // so nothing is inserted under the cursor.
        const updated = new Map(parsed.map((row) => [row.id, row]));
        setFeed({
          pendingRows: parsed,
          rawRows: previous.flatMap((row) => (updated.has(row.id) ? [updated.get(row.id)!] : [])),
          loaded: true,
          loadedSignature: signature,
        });
      } else {
        setFeed({ rawRows: parsed, pendingRows: null, loaded: true, loadedSignature: signature });
      }
    } catch (error: unknown) {
      if (superseded()) return;
      setFeed({ loaded: true, loadedSignature: signature });
      throw error;
    } finally {
      if (inflight?.epoch === epoch) inflight = null;
    }
  })();
  inflight = { db, signature, epoch, promise };
  return promise;
}
