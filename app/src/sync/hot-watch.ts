import type { Database, SqlValue } from '@/db/database';
import type { FeedPosting } from './feed-sync';
import { readWatchlist, type WatchedCompany } from '@/hooks/useWatchlist';
import { companyKey } from '@/lib/company-key';
import { isStudentPosting, isUsLocation } from './hot-watch-filter';
import { parseAshbyUrl, parseGreenhouseUrl, parseLeverUrl, parseSmartRecruitersUrl } from './description-fetch';
import { notificationsGranted, sendNotice } from './notifications';

/*
 * Hot watch runs on the user's own computer. Every 15 minutes it reads the
 * public job boards of the companies the user watches, straight from each
 * board's API, so a new internship shows up minutes after it is posted rather
 * than after the next hourly feed. Nothing goes through GitHub or our servers.
 *
 * A find is stored as a normal job row with a "hot-" id, so it opens, saves
 * and tracks like any other job. When the published feed later carries the
 * same job, the feed's row takes over (tracker entries move with it) and the
 * hot row is removed.
 */

export const HOT_WATCH_INTERVAL_MS = 15 * 60_000;
export const HOT_PREFIX = 'hot-';
const MIN_HOST_DELAY_MS = 400;
const MAX_CONCURRENT_BOARDS = 3;
const LAST_CHECK_KEY = 'nightjar_hot_watch_checked_at';
const SEEN_KEYS = 'nightjar_hot_watch_seen';
const SEEN_CAP = 5000;
export const HOT_FINDS_EVENT = 'nightjar:hot-finds';

export type Provider = 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters';
const PROVIDERS = new Set<string>(['greenhouse', 'lever', 'ashby', 'smartrecruiters']);

export interface Board {
  provider: Provider;
  board: string;
  eu: boolean;
  companySlug: string;
  companyName: string;
}

export interface BoardJob {
  jobId: string;
  title: string;
  location: string;
  locations: string[];
  url: string;
  postedAt: string | null;
  employmentType: string | null;
  department: string | null;
}

export interface HotFind {
  id: string;
  title: string;
  company: string;
  url: string;
}

export interface HotWatchResult {
  boards: number;
  failedBoards: number;
  finds: HotFind[];
  closed: number;
  merged: number;
}

export type BoardFetcher = (board: Board) => Promise<BoardJob[]>;

export function jobKey(provider: string, board: string, jobId: string): string {
  return `${provider}:${board.toLowerCase()}:${jobId}`;
}

interface IdentityRow {
  id: string;
  company: string | null;
  slug: string | null;
  url: string | null;
  source: string | null;
  source_job_id: string | null;
  provider: string | null;
  board: string | null;
  job_id: string | null;
  eu: string | number | boolean | null;
  closed_at: string | null;
}

interface Identity { provider: Provider; board: string; jobId: string; eu: boolean }

function identityOf(row: IdentityRow): Identity | null {
  if (row.provider && PROVIDERS.has(row.provider) && row.board && row.job_id) {
    return { provider: row.provider as Provider, board: row.board, jobId: String(row.job_id),
      eu: row.eu === true || row.eu === 'true' || row.eu === 1 };
  }
  const url = row.url ?? '';
  const gh = parseGreenhouseUrl(url);
  if (gh) return { provider: 'greenhouse', board: gh.token, jobId: gh.jobId, eu: false };
  const lever = parseLeverUrl(url);
  if (lever) return { provider: 'lever', board: lever.slug, jobId: lever.jobId, eu: url.includes('jobs.eu.lever.co') };
  const ashby = parseAshbyUrl(url);
  if (ashby?.jobId) return { provider: 'ashby', board: ashby.slug, jobId: ashby.jobId, eu: false };
  const sr = parseSmartRecruitersUrl(url);
  if (sr) return { provider: 'smartrecruiters', board: sr.company, jobId: sr.postingId, eu: false };
  return null;
}

async function identityRows(db: Database): Promise<IdentityRow[]> {
  return db.query<IdentityRow>(`SELECT id, closed_at,
      json_extract(data,'$.company') AS company, json_extract(data,'$.company_slug') AS slug,
      json_extract(data,'$.url') AS url, json_extract(data,'$.source') AS source,
      json_extract(data,'$.source_job_id') AS source_job_id,
      json_extract(data,'$.source_metadata.ats_identity.provider') AS provider,
      json_extract(data,'$.source_metadata.ats_identity.board') AS board,
      json_extract(data,'$.source_metadata.ats_identity.job_id') AS job_id,
      json_extract(data,'$.source_metadata.ats_identity.eu') AS eu
    FROM postings_cache WHERE json_valid(data)`);
}

/** Every public board the feed has ever shown for the watched companies. */
export function boardsFor(rows: IdentityRow[], watched: WatchedCompany[]): Board[] {
  const boards = new Map<string, Board>();
  for (const company of watched) {
    const key = companyKey(company.name);
    for (const row of rows) {
      if (row.slug !== company.slug && (!key || companyKey(row.company) !== key)) continue;
      const identity = identityOf(row);
      if (!identity) continue;
      const id = `${identity.provider}:${identity.board.toLowerCase()}`;
      if (!boards.has(id)) {
        boards.set(id, { provider: identity.provider, board: identity.board, eu: identity.eu,
          companySlug: row.slug ?? company.slug, companyName: row.company ?? company.name });
      }
    }
  }
  return [...boards.values()];
}

// ── Reading boards ───────────────────────────────────────────────────

const LOCATION_ALIASES: Record<string, string> = {
  nyc: 'New York, NY', 'new york city': 'New York, NY', sf: 'San Francisco, CA',
  'san francisco': 'San Francisco, CA', la: 'Los Angeles, CA', 'los angeles': 'Los Angeles, CA',
  dc: 'Washington, DC', 'washington d.c.': 'Washington, DC', 'washington, d.c.': 'Washington, DC',
};
const REMOTE = new Set(['remote', 'anywhere', 'work from anywhere', 'worldwide']);

function normalizeLocation(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  const lower = text.toLowerCase();
  if (REMOTE.has(lower)) return 'Remote';
  return LOCATION_ALIASES[lower] ?? text;
}

function cleanTitle(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[‐‑‒–—―﹘﹣－]/g, '-').replace(/\s+/g, ' ').trim() : '';
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isoDate(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

async function getJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`${url} returned ${String(response.status)}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

type Json = Record<string, unknown>;
const asList = (value: unknown): Json[] => Array.isArray(value) ? value.filter((v): v is Json => typeof v === 'object' && v !== null) : [];

async function readGreenhouse(board: Board): Promise<BoardJob[]> {
  const data = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.board)}/jobs`) as Json;
  return asList(data.jobs).map((job) => {
    const location = normalizeLocation((job.location as Json | undefined)?.name);
    return { jobId: String(job.id), title: cleanTitle(job.title), location, locations: location ? [location] : [],
      url: str(job.absolute_url) ?? '', postedAt: isoDate(job.first_published ?? job.updated_at),
      employmentType: null, department: null };
  });
}

async function readLever(board: Board): Promise<BoardJob[]> {
  const host = board.eu ? 'api.eu.lever.co' : 'api.lever.co';
  const data = await getJson(`https://${host}/v0/postings/${encodeURIComponent(board.board)}?mode=json`);
  return asList(data).map((job) => {
    const categories = (job.categories ?? {}) as Json;
    const location = normalizeLocation(categories.location);
    const all = Array.isArray(categories.allLocations) ? categories.allLocations.map(normalizeLocation).filter(Boolean) : [];
    return { jobId: String(job.id), title: cleanTitle(job.text), location, locations: all.length ? all : location ? [location] : [],
      url: str(job.hostedUrl) ?? '', postedAt: isoDate(job.createdAt), employmentType: str(categories.commitment),
      department: str(categories.department) ?? str(categories.team) };
  });
}

async function readAshby(board: Board): Promise<BoardJob[]> {
  const data = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.board)}`) as Json;
  return asList(data.jobs).filter((job) => job.isListed !== false).map((job) => {
    const location = normalizeLocation(job.location);
    const secondary = asList(job.secondaryLocations).map((s) => normalizeLocation(s.location)).filter(Boolean);
    return { jobId: String(job.id), title: cleanTitle(job.title), location,
      locations: [location, ...secondary].filter(Boolean),
      url: str(job.jobUrl) ?? `https://jobs.ashbyhq.com/${board.board}/${String(job.id)}`,
      postedAt: isoDate(job.publishedAt), employmentType: str(job.employmentType), department: str(job.department) };
  });
}

async function readSmartRecruiters(board: Board): Promise<BoardJob[]> {
  const jobs: BoardJob[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const data = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.board)}/postings?limit=100&offset=${String(offset)}`) as Json;
    const page = asList(data.content);
    for (const job of page) {
      const place = (job.location ?? {}) as Json;
      const parts = [str(place.city), str(place.region), str(place.country)].filter((p): p is string => Boolean(p));
      const location = normalizeLocation([...new Set(parts)].join(', '));
      jobs.push({ jobId: String(job.id), title: cleanTitle(job.name), location, locations: location ? [location] : [],
        url: `https://jobs.smartrecruiters.com/${board.board}/${String(job.id)}`, postedAt: isoDate(job.releasedDate),
        employmentType: str((job.typeOfEmployment as Json | undefined)?.label), department: str((job.department as Json | undefined)?.label) });
    }
    const total = typeof data.totalFound === 'number' ? data.totalFound : 0;
    if (page.length < 100 || offset + 100 >= total) break;
  }
  return jobs;
}

export const readBoard: BoardFetcher = (board) => {
  switch (board.provider) {
    case 'greenhouse': return readGreenhouse(board);
    case 'lever': return readLever(board);
    case 'ashby': return readAshby(board);
    case 'smartrecruiters': return readSmartRecruiters(board);
  }
};

// ── Writing finds ────────────────────────────────────────────────────

function readSeen(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SEEN_KEYS) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  } catch { return new Set(); }
}

function writeSeen(seen: Set<string>): void {
  try { localStorage.setItem(SEEN_KEYS, JSON.stringify([...seen].slice(-SEEN_CAP))); } catch { /* next run repeats */ }
}

/** Board job keys hot watch already announced, so the feed's copy doesn't announce them again. */
export function hotSeenKeys(): Set<string> {
  return readSeen();
}

export function hotWatchCheckedAt(): string | null {
  try { return localStorage.getItem(LAST_CHECK_KEY); } catch { return null; }
}

async function sha16(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

function toPosting(id: string, board: Board, job: BoardJob, now: string): FeedPosting {
  return {
    id, company: board.companyName, company_slug: board.companySlug, title: job.title,
    location: job.location, locations: job.locations, url: job.url, source: board.provider,
    source_job_id: job.jobId, ats: board.provider, posted_at: job.postedAt, first_seen_at: now, closed_at: null,
    department: job.department, description_status: 'pending',
    source_metadata: { ats_identity: { provider: board.provider, board: board.board, job_id: job.jobId, eu: String(board.eu) }, hot_watch: true } as FeedPosting['source_metadata'],
    ...(job.employmentType ? { employment_type: job.employmentType } : {}),
  } as FeedPosting;
}

/**
 * Hand a hot row's place to the feed's copy of the same job, once the feed
 * carries it: tracker entries move to the feed row and the hot row goes away.
 */
export async function mergeHotRows(db: Database, rows?: IdentityRow[]): Promise<number> {
  const all = rows ?? await identityRows(db);
  const feedByKey = new Map<string, string>();
  for (const row of all) {
    if (row.id.startsWith(HOT_PREFIX) || row.id.startsWith('local-')) continue;
    const identity = identityOf(row);
    if (identity) feedByKey.set(jobKey(identity.provider, identity.board, identity.jobId), row.id);
  }
  let merged = 0;
  for (const row of all) {
    if (!row.id.startsWith(HOT_PREFIX)) continue;
    const identity = identityOf(row);
    const feedId = identity && feedByKey.get(jobKey(identity.provider, identity.board, identity.jobId));
    if (!feedId) continue;
    const tracked = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM applications WHERE posting_id = ?', [feedId]);
    const statements: { sql: string; params: SqlValue[] }[] = [];
    if (!tracked?.n) {
      statements.push(
        { sql: 'UPDATE applications SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
        { sql: 'UPDATE application_outcome_events SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
      );
    }
    statements.push(
      { sql: 'DELETE FROM job_details_cache WHERE posting_id = ?', params: [row.id] },
      { sql: 'DELETE FROM postings_cache WHERE id = ? AND id NOT IN (SELECT posting_id FROM applications)', params: [row.id] },
    );
    await db.batch(statements);
    merged++;
  }
  return merged;
}

export interface HotWatchOptions {
  watched?: WatchedCompany[];
  fetcher?: BoardFetcher;
  now?: Date;
}

/** One hot watch pass over every board of every watched company. */
export async function runHotWatch(db: Database, options: HotWatchOptions = {}): Promise<HotWatchResult> {
  const watched = options.watched ?? readWatchlist();
  const fetcher = options.fetcher ?? readBoard;
  const now = (options.now ?? new Date()).toISOString();
  const empty: HotWatchResult = { boards: 0, failedBoards: 0, finds: [], closed: 0, merged: 0 };
  if (!watched.length) return empty;

  let rows = await identityRows(db);
  const merged = await mergeHotRows(db, rows);
  if (merged) rows = await identityRows(db);

  const boards = boardsFor(rows, watched);
  const known = new Set<string>();
  const hotOpenByBoard = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const identity = identityOf(row);
    if (!identity) continue;
    const key = jobKey(identity.provider, identity.board, identity.jobId);
    known.add(key);
    if (row.id.startsWith(HOT_PREFIX) && !row.closed_at) {
      const boardId = `${identity.provider}:${identity.board.toLowerCase()}`;
      const open = hotOpenByBoard.get(boardId) ?? new Map<string, string>();
      open.set(identity.jobId, row.id);
      hotOpenByBoard.set(boardId, open);
    }
  }

  const seen = readSeen();
  const finds: HotFind[] = [];
  let failedBoards = 0;
  let closed = 0;
  const queue = [...boards];
  const lastHit = new Map<string, number>();

  const work = async (): Promise<void> => {
    for (let board = queue.shift(); board; board = queue.shift()) {
      const wait = (lastHit.get(board.provider) ?? 0) + MIN_HOST_DELAY_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastHit.set(board.provider, Date.now());
      let jobs: BoardJob[];
      try { jobs = await fetcher(board); } catch { failedBoards++; continue; }

      const listed = new Set(jobs.map((job) => job.jobId));
      const statements: { sql: string; params: SqlValue[] }[] = [];
      // A hot find the board no longer lists has closed.
      for (const [jobId, id] of hotOpenByBoard.get(`${board.provider}:${board.board.toLowerCase()}`) ?? []) {
        if (!listed.has(jobId)) { statements.push({ sql: 'UPDATE postings_cache SET closed_at = ? WHERE id = ?', params: [now, id] }); closed++; }
      }
      for (const job of jobs) {
        const key = jobKey(board.provider, board.board, job.jobId);
        if (known.has(key) || !job.title || !job.url) continue;
        if (!isStudentPosting(job.title, job.employmentType) || !isUsLocation(job.location, job.locations)) continue;
        known.add(key);
        const id = HOT_PREFIX + await sha16(`${board.provider}:${board.companySlug}:${job.jobId}`);
        const posting = toPosting(id, board, job, now);
        statements.push({ sql: `INSERT OR IGNORE INTO postings_cache (id, data, description, first_seen_at, closed_at, synced_at)
          VALUES (?, ?, NULL, ?, NULL, ?)`, params: [id, JSON.stringify(posting), now, now] });
        if (!seen.has(key)) { seen.add(key); finds.push({ id, title: job.title, company: board.companyName, url: job.url }); }
      }
      if (statements.length) await db.batch(statements);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_BOARDS, boards.length) }, work));

  writeSeen(seen);
  if (failedBoards < boards.length) {
    try { localStorage.setItem(LAST_CHECK_KEY, now); } catch { /* shown as unknown */ }
  }
  return { boards: boards.length, failedBoards, finds, closed, merged };
}

/** Tell the user: always in the app, and as a desktop notification when it is in the background. */
export async function announceHotFinds(finds: HotFind[]): Promise<void> {
  if (!finds.length) return;
  window.dispatchEvent(new CustomEvent<HotFind[]>(HOT_FINDS_EVENT, { detail: finds }));
  if (localStorage.getItem('nightjar_watch_alerts') !== 'true' || document.visibilityState === 'visible') return;
  try {
    if (!await notificationsGranted()) return;
    const companies = [...new Set(finds.map((find) => find.company))];
    const body = finds.length === 1
      ? `${finds[0]!.title} at ${finds[0]!.company}`
      : `${String(finds.length)} new roles at ${companies.slice(0, 2).join(' and ')}${companies.length > 2 ? ` + ${String(companies.length - 2)} more` : ''}`;
    await sendNotice('New at a company you watch', body, 'nightjar-hot-watch');
  } catch { /* A failed notification never fails the watch. */ }
}
