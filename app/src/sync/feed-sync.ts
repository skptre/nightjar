import { refreshLogos } from '@/logos/logos';
import { changesIn, changeStatement, trackedPostings, type TrackedPostings } from './posting-changes';
import type { Database, SqlValue } from '@/db/database';
import { isTauri } from '@/lib/platform';

/*
 * Feed sync: manifest, then snapshot or deltas.
 *
 * The poller publishes a static site (poller/publish.py):
 *   manifest.json            the only mutable file; fetched first, every time
 *   snapshot/<sha>.json      every open listing, newest first, in chunks
 *   deltas/<sha>.json        what changed in one version
 *   details/...              description packs, filled in by description-fill.ts
 *
 * Every file but the manifest is named by its SHA-256 and verified before use.
 * Local state is just (epoch, version): same version means nothing to do; a
 * contiguous run of deltas means apply them; anything else means re-snapshot.
 */

export interface FeedPosting {
  id: string;
  company: string;
  company_slug: string;
  title: string;
  location: string;
  locations: string[];
  url: string;
  source: string;
  source_job_id: string;
  ats: string;
  posted_at: string | null;
  first_seen_at: string;
  last_seen_at?: string;
  closed_at: string | null;
  description_text?: string;
  /** SHA-256 of the description; its text lives in a description pack. */
  description_sha256?: string;
  description_status?: string;
  description_version?: number;
  department?: string | null;
  compensation?: string;
  merged_from?: string[];
  /** Short fixed-format summary extracted by the poller (details/highlights.ts). */
  highlights?: unknown;
  source_metadata?: {
    sponsorship?: string;
    terms?: string[];
    degrees?: string[];
    category?: string;
    department?: string;
    occupational_category?: string;
    source_compensation?: unknown;
  };
}

export interface FeedCompanyMeta {
  name: string;
  typical_open: string | null;
}

/** A complete feed in one object. Used to seed local data (tests, imports). */
export interface FeedData {
  updated_at: string;
  version: number;
  count: number;
  postings: Record<string, FeedPosting>;
  companies?: Record<string, FeedCompanyMeta>;
}

export interface SyncResult {
  newPostingIds: string[];
  updatedCount: number;
  closedCount: number;
  totalCount: number;
  skipped: boolean;
  /** How this sync caught up: nothing to do, deltas, or a full snapshot. */
  mode?: 'current' | 'delta' | 'snapshot';
  error?: string;
}

export interface FileRef {
  path: string;
  sha256: string;
}

export interface ChunkRef extends FileRef {
  count: number;
}

export interface DeltaRef extends FileRef {
  version: number;
  previous: number;
  added: number;
  updated: number;
  closed: number;
}

export interface Manifest {
  format: 1;
  epoch: string;
  version: number;
  version_at: string;
  generated_at: string;
  count: number;
  snapshot: { version: number; chunks: ChunkRef[] };
  deltas: DeltaRef[];
  details: FileRef;
  companies?: ChunkRef;
  logos?: FileRef;
}

interface Delta {
  version: number;
  previous: number;
  added: FeedPosting[];
  updated: FeedPosting[];
  closed: string[];
}

export interface SyncOptions {
  /** Feed site root; defaults to getFeedBaseUrl(). */
  baseUrl?: string;
  /** Called after each chunk of a snapshot lands, so the UI can show jobs early. */
  onProgress?: () => void;
}

const EPOCH_KEY = 'nightjar_feed_epoch';
const VERSION_KEY = 'nightjar_feed_version';
const DETAILS_KEY = 'nightjar_feed_details';
const COMPANIES_KEY = 'nightjar_feed_companies_sha';
const LAST_SYNCED_KEY = 'nightjar_last_synced_at';
const PUBLISHED_AT_KEY = 'nightjar_feed_published_at';
const SOURCE_KEY = 'nightjar_feed_source';
const OPEN_COUNT_KEY = 'nightjar_cached_open_count';
/** Cleared after a workspace restore so imported rows are checked against the source. */
export const FEED_SYNC_KEYS = [EPOCH_KEY, VERSION_KEY, DETAILS_KEY, COMPANIES_KEY, OPEN_COUNT_KEY] as const;

const NATIVE_FEED_BATCH_SIZE = 200;
const PRODUCTION_FEED_BASE_URL = 'https://skptre.github.io/nightjar';
const FETCH_TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [250, 750] as const;
const ADDRESSED_PATH = /^(?:snapshot|deltas|companies)\/[a-f0-9]{64}\.json$|^(?:details|logos)\/index-[a-f0-9]{64}\.json$/;

function readKey(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeKey(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* the next sync safely repeats the work */ }
}

export function getFeedFreshness(): { updatedAt: string | null; source: string | null } {
  return { updatedAt: readKey(PUBLISHED_AT_KEY), source: readKey(SOURCE_KEY) };
}

export function getLastSyncedAt(): string | null {
  return readKey(LAST_SYNCED_KEY);
}

export function getStoredDetailsRef(): FileRef | null {
  const raw = readKey(DETAILS_KEY);
  if (!raw) return null;
  try {
    const ref = JSON.parse(raw) as FileRef;
    return typeof ref.path === 'string' && typeof ref.sha256 === 'string' ? ref : null;
  } catch {
    return null;
  }
}

export function getFeedBaseUrl(): string {
  const override = readKey('nightjar_feed_url_override');
  if (override) return override;
  const configured = import.meta.env?.VITE_FEED_URL as string | undefined;
  return configured || PRODUCTION_FEED_BASE_URL;
}

function shouldRetryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function waitBeforeRetry(delayMs: number): Promise<void> {
  if (import.meta.env.MODE === 'test') return;
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
}

export async function fetchWithRetry(url: string, init?: RequestInit): Promise<Response> {
  let lastError: unknown = new Error('Feed request failed');
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      if (attempt < RETRY_DELAYS_MS.length && shouldRetryStatus(response.status)) {
        await waitBeforeRetry(RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      return response;
    } catch (error: unknown) {
      lastError = error;
      if (attempt >= RETRY_DELAYS_MS.length) throw error;
      await waitBeforeRetry(RETRY_DELAYS_MS[attempt]!);
    } finally {
      clearTimeout(timeoutId);
    }
  }
  throw lastError;
}

export async function computeSha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class FeedValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeedValidationError';
  }
}

/** Fetch a content-addressed file and check its bytes before parsing them. */
export async function fetchVerified<T>(baseUrl: string, ref: FileRef): Promise<T> {
  if (!ADDRESSED_PATH.test(ref.path) || !ref.path.includes(ref.sha256)) {
    throw new FeedValidationError(`Invalid feed file reference: ${ref.path}`);
  }
  const response = await fetchWithRetry(`${baseUrl}/${ref.path}`);
  if (!response.ok) throw new Error(`Feed file unavailable: ${ref.path} (HTTP ${String(response.status)})`);
  const text = await response.text();
  if (await computeSha256(text) !== ref.sha256) {
    throw new FeedValidationError(`Checksum mismatch: ${ref.path}`);
  }
  return JSON.parse(text) as T;
}

function isFileRef(value: unknown): value is FileRef {
  const ref = value as FileRef | null;
  return typeof ref === 'object' && ref !== null && typeof ref.path === 'string' && typeof ref.sha256 === 'string';
}

function isManifest(value: unknown): value is Manifest {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Partial<Manifest>;
  return m.format === 1 && typeof m.epoch === 'string' && Number.isSafeInteger(m.version)
    && typeof m.generated_at === 'string' && typeof m.count === 'number'
    && typeof m.snapshot === 'object' && m.snapshot !== null && Array.isArray(m.snapshot.chunks)
    && m.snapshot.chunks.every(isFileRef) && Array.isArray(m.deltas) && m.deltas.every(isFileRef)
    && isFileRef(m.details) && (m.companies === undefined || isFileRef(m.companies))
    && (m.logos === undefined || isFileRef(m.logos));
}

export async function fetchManifest(baseUrl: string): Promise<Manifest> {
  // The manifest is the one mutable file; always revalidate it.
  let response: Response;
  try {
    response = await fetchWithRetry(`${baseUrl}/manifest.json`, { cache: 'no-cache' });
  } catch (error: unknown) {
    if (error instanceof TypeError) throw new Error('Network error fetching the feed');
    throw error;
  }
  if (!response.ok) throw new Error(`Feed manifest unavailable (HTTP ${String(response.status)})`);
  const data: unknown = await response.json();
  if (!isManifest(data)) throw new Error('Feed manifest is not valid');
  return data;
}

/** The deltas taking `fromVersion` to the manifest version, or null if there is a gap. */
export function deltaChain(manifest: Manifest, fromVersion: number): DeltaRef[] | null {
  const chain = manifest.deltas.filter((d) => d.version > fromVersion).sort((a, b) => a.version - b.version);
  let expected = fromVersion;
  for (const delta of chain) {
    if (delta.previous !== expected || delta.version !== expected + 1) return null;
    expected = delta.version;
  }
  return expected === manifest.version ? chain : null;
}

type FeedWrite = (sql: string, params?: SqlValue[]) => Promise<void>;

async function applyFeedWrites(db: Database, apply: (write: FeedWrite) => Promise<void>): Promise<void> {
  if (!isTauri()) {
    await db.transaction(async (transaction) => apply((sql, params) => transaction.run(sql, params)));
    return;
  }
  // Keep each native batch small so a snapshot never crosses the WebView bridge
  // in one message. Every write is idempotent and the local version is recorded
  // only after all batches succeed, so an interrupted sync simply repeats.
  let statements: Parameters<Database['batch']>[0] = [];
  const flush = async (): Promise<void> => {
    if (statements.length === 0) return;
    const pending = statements;
    statements = [];
    await db.batch(pending);
  };
  await apply(async (sql, params) => {
    statements.push(params ? { sql, params } : { sql });
    if (statements.length >= NATIVE_FEED_BATCH_SIZE) await flush();
  });
  await flush();
}

// A listing never carries description text. If its description changed (or this
// row predates description hashes), drop the stored text so description-fill
// fetches the new one, and let derived scores be recomputed.
const UPSERT_LISTING = `INSERT INTO postings_cache (id, data, description, first_seen_at, closed_at, synced_at)
  VALUES (?, ?, NULL, ?, NULL, ?)
  ON CONFLICT(id) DO UPDATE SET
    description = CASE WHEN json_extract(postings_cache.data, '$.description_sha256')
      IS json_extract(excluded.data, '$.description_sha256') THEN postings_cache.description ELSE NULL END,
    description_error = CASE WHEN json_extract(postings_cache.data, '$.description_sha256')
      IS json_extract(excluded.data, '$.description_sha256') THEN postings_cache.description_error ELSE NULL END,
    eligibility = CASE WHEN json_extract(postings_cache.data, '$.description_sha256')
      IS json_extract(excluded.data, '$.description_sha256') THEN postings_cache.eligibility ELSE NULL END,
    score = CASE WHEN json_extract(postings_cache.data, '$.description_sha256')
      IS json_extract(excluded.data, '$.description_sha256') THEN postings_cache.score ELSE NULL END,
    data = excluded.data,
    closed_at = NULL,
    synced_at = excluded.synced_at,
    first_seen_at = MIN(COALESCE(postings_cache.first_seen_at, excluded.first_seen_at), excluded.first_seen_at)`;

const CLOSE_LISTING = 'UPDATE postings_cache SET closed_at = COALESCE(closed_at, ?) WHERE id = ?';

async function writeListings(write: FeedWrite, rows: FeedPosting[], now: string, tracked: TrackedPostings): Promise<void> {
  for (const row of rows) {
    const old = tracked.get(row.id);
    if (old) {
      const changes = changesIn(old, row, now);
      for (const change of changes) {
        const { sql, params } = changeStatement(row.id, change);
        await write(sql, params);
      }
      // Several updates can arrive at once; each is compared with the one before it.
      tracked.set(row.id, { listing: row, description: changes.some((change) => change.kind === 'text') ? null : old.description, closed: false });
    }
    const { description_text: _text, last_seen_at: _seen, ...listing } = row;
    await write(UPSERT_LISTING, [row.id, JSON.stringify(listing), row.first_seen_at, now]);
  }
}

async function localIds(db: Database): Promise<Set<string>> {
  return new Set((await db.query<{ id: string }>('SELECT id FROM postings_cache')).map((r) => r.id));
}

async function openCount(db: Database): Promise<number> {
  const row = await db.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM postings_cache WHERE closed_at IS NULL');
  return row?.count ?? 0;
}

function failure(error: string): SyncResult {
  return { newPostingIds: [], updatedCount: 0, closedCount: 0, totalCount: 0, skipped: false, error };
}

async function applyDeltas(db: Database, baseUrl: string, chain: DeltaRef[]): Promise<SyncResult> {
  // Download and verify the whole chain before writing anything.
  const deltas = await Promise.all(chain.map((ref) => fetchVerified<Delta>(baseUrl, ref)));
  deltas.forEach((delta, i) => {
    if (delta.version !== chain[i]!.version || delta.previous !== chain[i]!.previous) {
      throw new FeedValidationError(`Delta ${String(chain[i]!.version)} differs from the manifest`);
    }
  });
  const known = await localIds(db);
  const tracked = await trackedPostings(db);
  const now = new Date().toISOString();
  const newPostingIds: string[] = [];
  let updatedCount = 0;
  let closedCount = 0;
  await applyFeedWrites(db, async (write) => {
    for (const delta of deltas) {
      for (const row of [...delta.added, ...delta.updated]) {
        if (known.has(row.id)) updatedCount++;
        else { newPostingIds.push(row.id); known.add(row.id); }
      }
      await writeListings(write, [...delta.added, ...delta.updated], now, tracked);
      for (const id of delta.closed) {
        // Locally entered tracker records are never governed by the public feed.
        if (id.startsWith('local-')) continue;
        await write(CLOSE_LISTING, [now, id]);
        const kept = tracked.get(id);
        if (kept) kept.closed = true;
        closedCount++;
      }
    }
  });
  return { newPostingIds, updatedCount, closedCount, totalCount: newPostingIds.length + updatedCount,
    skipped: false, mode: 'delta' };
}

async function applySnapshot(
  db: Database, baseUrl: string, manifest: Manifest, onProgress?: () => void,
): Promise<SyncResult> {
  const known = await localIds(db);
  const tracked = await trackedPostings(db);
  const now = new Date().toISOString();
  const seen = new Set<string>();
  const newPostingIds: string[] = [];
  let updatedCount = 0;
  // Chunks are newest first: the first one lands and renders while the rest load.
  for (const ref of manifest.snapshot.chunks) {
    const chunk = await fetchVerified<{ rows: FeedPosting[] }>(baseUrl, ref);
    if (!Array.isArray(chunk.rows) || chunk.rows.length !== ref.count) {
      throw new FeedValidationError(`Snapshot chunk ${ref.path} has the wrong number of rows`);
    }
    for (const row of chunk.rows) {
      if (seen.has(row.id)) throw new FeedValidationError(`Duplicate listing ${row.id}`);
      seen.add(row.id);
      if (known.has(row.id)) updatedCount++;
      else newPostingIds.push(row.id);
    }
    await applyFeedWrites(db, (write) => writeListings(write, chunk.rows, now, tracked));
    onProgress?.();
  }
  if (seen.size !== manifest.count) {
    throw new FeedValidationError('Snapshot total differs from the manifest');
  }
  // Only a complete snapshot may close what it no longer lists. Tracker records
  // and hot watch finds (closed by hot watch itself) are left alone.
  const open = await db.query<{ id: string }>(
    "SELECT id FROM postings_cache WHERE closed_at IS NULL AND id NOT LIKE 'local-%' AND id NOT LIKE 'hot-%'");
  const gone = open.map((r) => r.id).filter((id) => !seen.has(id));
  await applyFeedWrites(db, async (write) => {
    for (const id of gone) await write(CLOSE_LISTING, [now, id]);
  });
  return { newPostingIds, updatedCount, closedCount: gone.length, totalCount: seen.size,
    skipped: false, mode: 'snapshot' };
}

async function syncCompanies(db: Database, baseUrl: string, manifest: Manifest): Promise<void> {
  const ref = manifest.companies;
  if (!ref || readKey(COMPANIES_KEY) === ref.sha256) return;
  const companies = await fetchVerified<Record<string, FeedCompanyMeta>>(baseUrl, ref);
  await applyFeedWrites(db, async (write) => {
    for (const [slug, meta] of Object.entries(companies)) {
      await write('INSERT OR REPLACE INTO companies_meta (slug, name, typical_open) VALUES (?, ?, ?)',
        [slug, meta.name, meta.typical_open ?? null]);
    }
  });
  writeKey(COMPANIES_KEY, ref.sha256);
}

export async function syncFeed(db: Database, options: SyncOptions = {}): Promise<SyncResult> {
  const baseUrl = options.baseUrl ?? getFeedBaseUrl();
  if (!options.baseUrl && typeof navigator !== 'undefined' && !navigator.onLine) {
    return finalizeLocalCache(db, failure('Offline'));
  }

  let manifest: Manifest;
  try {
    manifest = await fetchManifest(baseUrl);
  } catch (err: unknown) {
    return finalizeLocalCache(db, failure(err instanceof Error ? err.message : 'Failed to fetch the feed'));
  }

  const sameEpoch = readKey(EPOCH_KEY) === manifest.epoch;
  const localVersion = sameEpoch ? Number(readKey(VERSION_KEY) ?? NaN) : NaN;
  const recordedOpen = Number(readKey(OPEN_COUNT_KEY) ?? NaN);
  // Rows lost underneath us (a cleared cache, an interrupted restore) force a
  // fresh snapshot even when the recorded version says we're current.
  const intact = Number.isSafeInteger(localVersion) && Number.isSafeInteger(recordedOpen)
    && await openCount(db) >= recordedOpen;

  let result: SyncResult;
  try {
    if (intact && localVersion === manifest.version) {
      result = { newPostingIds: [], updatedCount: 0, closedCount: 0, totalCount: 0, skipped: true, mode: 'current' };
    } else {
      const chain = intact ? deltaChain(manifest, localVersion) : null;
      result = chain
        ? await applyDeltas(db, baseUrl, chain)
        : await applySnapshot(db, baseUrl, manifest, options.onProgress);
    }
    await syncCompanies(db, baseUrl, manifest);
  } catch (err: unknown) {
    return finalizeLocalCache(db, failure(err instanceof Error ? err.message : 'Feed sync failed'));
  }

  // Logos are decoration: they load after the listings, and a failure waits for the next sync.
  void refreshLogos(baseUrl, manifest.logos, async () => (await db.query<{ company: string }>(
    `SELECT DISTINCT json_extract(data, '$.company') AS company FROM postings_cache WHERE closed_at IS NULL`)).map((r) => r.company).filter(Boolean), fetchVerified)
    .catch((error: unknown) => { console.warn('[nightjar] logos not refreshed', error); });

  writeKey(EPOCH_KEY, manifest.epoch);
  writeKey(VERSION_KEY, String(manifest.version));
  writeKey(DETAILS_KEY, JSON.stringify(manifest.details));
  writeKey(LAST_SYNCED_KEY, new Date().toISOString());
  writeKey(PUBLISHED_AT_KEY, manifest.generated_at);
  writeKey(SOURCE_KEY, import.meta.env.DEV ? 'development' : 'live');
  return finalizeLocalCache(db, result);
}

async function finalizeLocalCache(db: Database, result: SyncResult): Promise<SyncResult> {
  // Keep the posting behind a saved application, but discard all other closed
  // postings and their derived details.
  const unusedClosed = `SELECT id FROM postings_cache WHERE closed_at IS NOT NULL
    AND id NOT IN (SELECT posting_id FROM applications)`;
  const obsolete = await db.queryOne<{ count: number }>(`SELECT COUNT(*) AS count FROM (${unusedClosed})`);
  if ((obsolete?.count ?? 0) > 0) {
    await db.batch([
      { sql: `DELETE FROM job_details_cache WHERE posting_id IN (${unusedClosed})` },
      { sql: `DELETE FROM postings_cache WHERE id IN (${unusedClosed})` },
    ]);
  }
  if (!result.error) writeKey(OPEN_COUNT_KEY, String(await openCount(db)));
  return result;
}

/**
 * Write a complete feed (with description text) into the local cache, closing
 * anything it doesn't list. Used to seed data in tests and local imports.
 */
export async function upsertPostings(db: Database, feed: FeedData): Promise<SyncResult> {
  const known = await localIds(db);
  const tracked = new Set((await db.query<{ posting_id: string }>('SELECT posting_id FROM applications'))
    .map((row) => row.posting_id));
  const now = new Date().toISOString();
  const newPostingIds: string[] = [];
  let updatedCount = 0;
  let closedCount = 0;
  const listed = new Set<string>();

  await applyFeedWrites(db, async (write) => {
    for (const [id, posting] of Object.entries(feed.postings)) {
      listed.add(id);
      const { description_text: text, ...metadata } = posting;
      if (!known.has(id)) {
        if (posting.closed_at && !tracked.has(id)) continue;
        await write(`INSERT INTO postings_cache (id, data, description, first_seen_at, closed_at, synced_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
        [id, JSON.stringify(metadata), text ?? null, posting.first_seen_at, posting.closed_at ?? null, now]);
        if (!posting.closed_at) newPostingIds.push(id);
        continue;
      }
      await write(`UPDATE postings_cache SET data = ?,
          description = COALESCE(?, description),
          eligibility = CASE WHEN ? IS NOT NULL AND COALESCE(description, '') != ? THEN NULL ELSE eligibility END,
          score = CASE WHEN ? IS NOT NULL AND COALESCE(description, '') != ? THEN NULL ELSE score END,
          description_error = CASE WHEN ? IS NOT NULL THEN NULL ELSE description_error END,
          synced_at = ?, closed_at = ?, first_seen_at = MIN(first_seen_at, ?)
        WHERE id = ?`,
      [JSON.stringify(metadata), text ?? null, text ?? null, text ?? null, text ?? null, text ?? null,
        text ?? null, now, posting.closed_at ?? null, posting.first_seen_at, id]);
      updatedCount++;
      if (posting.closed_at) closedCount++;
    }
    for (const id of known) {
      // Tracker records and hot watch finds are not governed by the public feed.
      if (id.startsWith('local-') || id.startsWith('hot-') || listed.has(id)) continue;
      await write(CLOSE_LISTING, [now, id]);
    }
    for (const [slug, meta] of Object.entries(feed.companies ?? {})) {
      await write('INSERT OR REPLACE INTO companies_meta (slug, name, typical_open) VALUES (?, ?, ?)',
        [slug, meta.name, meta.typical_open ?? null]);
    }
  });

  return { newPostingIds, updatedCount, closedCount, totalCount: listed.size, skipped: false };
}
