import type { Database } from '@/db/database';
import { classifyCategory } from '@/classify/category-classifier';
import { classifyTerm } from '@/classify/term-classifier';
import { parseCategoryTags } from '@/classify/types';
import { parseRoleDomains } from '@/classify/role-taxonomy';
import { parseHighlights, payTag } from '@/details/highlights';
import { payFromColumns } from '@/details/pay-label';
import { createUIYield, holdBackgroundWork } from '@/lib/background';
import type { PostingRowData } from './PostingRow';
import { currentLoadEpoch, feedSnapshot, nextLoadEpoch, setFeed } from './feed-store';

export interface PostingQueryRow {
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
// fetched on demand by the row preview and the sheet. Building JSON or sorting in
// SQL costs more than doing it here.
// Every postings column and expression here is also in idx_postings_open_list, so the
// whole list is read from that one index, never walking past each long description:
// keep the two in step. Pay is read from idx_job_details_pay, never from the 11 KB
// details document; the planner doesn't pick that index on its own, hence INDEXED BY.
// Keep comments out of the SQL itself: the native app rejects any query with a semicolon.
export const CURRENT_JOBS_QUERY = `SELECT p.id, p.data,
              p.first_seen_at, p.closed_at, p.category, p.category_tags,
              CASE WHEN json_valid(p.role_classification) THEN json_object('domain_tags', json_extract(p.role_classification, '$.domain_tags')) END AS role_classification,
              p.term, p.eligibility, p.score, p.score_breakdown,
              (CASE WHEN p.description IS NOT NULL THEN 1 ELSE 0 END) AS has_description,
              a.status AS application_status,
              CASE WHEN instr(p.data, '"pay"') = 0 THEN (CASE WHEN json_valid(d.details_json) THEN json_extract(d.details_json, '$.compensation.status') END) END AS pay_status,
              CASE WHEN instr(p.data, '"pay"') = 0 THEN (CASE WHEN json_valid(d.details_json) THEN json_extract(d.details_json, '$.compensation.ranges') END) END AS pay_ranges
       FROM postings_cache p
       LEFT JOIN applications a ON p.id = a.posting_id
       LEFT JOIN job_details_cache d INDEXED BY idx_job_details_pay ON d.posting_id = p.id
       WHERE p.closed_at IS NULL
         AND p.id NOT LIKE 'local-%'
         AND (a.posting_id IS NULL OR a.status != 'skipped')`;

const LISTED_DEGREE: Record<string, string> = { "bachelor's": 'BS', "master's": 'MS', phd: 'PhD', mba: 'MBA' };
/** Degrees and visa rules from the community list a job came from. */
function listedFacts(metadata: unknown): PostingRowData['listed'] {
  const source = metadata as { degrees?: unknown; sponsorship?: unknown } | null | undefined;
  if (!source) return undefined;
  const degrees = Array.isArray(source.degrees) ? source.degrees.flatMap((d) => LISTED_DEGREE[String(d).toLowerCase()] ?? []) : [];
  const text = String(source.sponsorship ?? '');
  const auth = /citizenship/i.test(text) ? 'citizen' : /does(?:n't| not) offer/i.test(text) ? 'no_sponsorship' : /^offers/i.test(text) ? 'sponsorship' : undefined;
  return degrees.length || auth ? { ...(degrees.length ? { degrees } : {}), ...(auth ? { auth } : {}) } : undefined;
}

/** Terms the community list names, like "Spring 2028". */
function listedTerms(metadata: unknown): string[] | undefined {
  const terms = (metadata as { terms?: unknown } | null | undefined)?.terms;
  const named = Array.isArray(terms) ? terms.filter((term): term is string => typeof term === 'string' && /\d{4}/.test(term)) : [];
  return named.length ? named : undefined;
}

type Guess = Pick<PostingQueryRow, 'category' | 'category_tags' | 'role_classification' | 'term'>;
// The list reloads several times during a first launch; each title is read once.
const guesses = new Map<string, Guess>();

/**
 * A job that just arrived, before the background pass has read its description:
 * place it by its title, so a first launch can match and filter right away.
 */
function firstGuess(parsed: Record<string, unknown>): Guess {
  const title = typeof parsed['title'] === 'string' ? parsed['title'] : '';
  const metadata = parsed['source_metadata'] as Record<string, unknown> | null | undefined;
  const department = typeof parsed['department'] === 'string' ? parsed['department'].trim() : '';
  const found = classifyCategory(title, null, metadata?.['category'] as string | undefined,
    { ...metadata, company: parsed['company'] as string, ...(department ? { department } : {}) });
  return { category: found.category, category_tags: JSON.stringify(found.category_tags), role_classification: JSON.stringify(found),
    term: classifyTerm(title, null, parsed['posted_at'] as string | null).term };
}

export function parsePostingRow(row: PostingQueryRow): PostingRowData | null {
  try {
    const parsed = JSON.parse(row.data) as Record<string, unknown>;
    if (!row.category) {
      const key = `${row.id}|${String(parsed['title'])}`;
      let guess = guesses.get(key);
      if (!guess) guesses.set(key, guess = firstGuess(parsed));
      row = { ...row, ...guess };
    }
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
      openings: typeof parsed['openings'] === 'number' ? parsed['openings'] : null,
      highlights: parseHighlights(parsed['highlights']),
      listed: listedFacts(parsed['source_metadata']),
      terms: listedTerms(parsed['source_metadata']),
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

/** Newest first by when the company posted it, whatever time zone the date came in. */
export function sortNewest(rows: PostingRowData[]): void {
  const at = new Map(rows.map((row) => [row, Date.parse(row.posted_at ?? '') || Date.parse(row.first_seen_at) || 0]));
  rows.sort((a, b) => at.get(b)! - at.get(a)!);
}

/** What the loaded list depends on: synced data and local changes. The profile only changes how it is ranked. */
export function feedSignature(dataToken: string | number | null, reloadKey: number): string {
  return `${String(dataToken ?? '')}::${String(reloadKey)}`;
}

let reveal = false;
/** The user asked for a job back, so the next load shows it instead of holding it behind "Show". */
export function revealNextLoad(): void { reveal = true; }

let viewing = false;
/** While Jobs is on screen, a few new rows wait behind "Show" instead of moving the list. */
export function setFeedViewing(value: boolean): void { viewing = value; }

// Enough of a first list to browse while the rest is read.
const FIRST_ROWS = 1000;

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
  // Someone is looking at an empty list, so everything else waits for it.
  const release = snapshot.rawRows.length ? null : holdBackgroundWork();
  const promise = (async () => {
    try {
      const rows = await db.query<PostingQueryRow>(CURRENT_JOBS_QUERY);
      const parsed: PostingRowData[] = [];
      const checkpoint = createUIYield();
      for (const row of rows) {
        if (superseded()) return;
        const posting = parsePostingRow(row);
        if (posting) parsed.push(posting);
        // Rows are stored newest first on a first download, so these are the ones to show first.
        if (release && parsed.length === FIRST_ROWS && !row.category) {
          const first = [...parsed];
          sortNewest(first);
          setFeed({ rawRows: first, loaded: true });
        }
        await checkpoint();
      }
      sortNewest(parsed);
      if (superseded()) return;
      const previous = release ? [] : feedSnapshot().rawRows;
      const known = new Set(previous.map((row) => row.id));
      const added = parsed.reduce((n, row) => n + (known.has(row.id) ? 0 : 1), 0);
      // A large jump is the first download still filling in, so show it directly.
      const hold = viewing && !reveal && previous.length > 0 && added > 0 && added <= Math.max(50, previous.length / 4);
      reveal = false;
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
      release?.();
      if (inflight?.epoch === epoch) inflight = null;
    }
  })();
  inflight = { db, signature, epoch, promise };
  return promise;
}
