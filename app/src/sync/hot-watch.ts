import type { Database, SqlValue } from '@/db/database';
import { writeGeneration } from '@/db/write-generation';
import type { FeedPosting } from './feed-sync';
import { readWatchlist, type WatchedCompany } from '@/hooks/useWatchlist';
import { companyKey } from '@/lib/company-key';
import { postingLocations } from '@/lib/location';
import { timeAgo } from '@/lib/dates';
import { alertsOn } from '@/lib/alerts';
import { isStudentPosting, isUsLocation } from './hot-watch-filter';
import { DescriptionFetcher, parseAshbyUrl, parseGreenhouseUrl, parseLeverUrl, parseSmartRecruitersUrl, parseWorkdayUrl } from './description-fetch';
import { readWorkdayBoard, workdayJobState } from './workday';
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
const SEEN_KEYS = 'nightjar_hot_watch_seen';
const SEEN_CAP = 5000;
const HEALTH_KEY = 'nightjar_hot_watch_health';
/** Asks for a pass right now: a board could not be reached and the user wants another try. */
export const HOT_WATCH_NOW_EVENT = 'nightjar:hot-watch-now';
/** Fired when a pass starts or ends, or when Home's hot watch line should change. */
export const HOT_WATCH_EVENT = 'nightjar:hot-watch-ran';
export const HOT_FINDS_EVENT = 'nightjar:hot-finds';
/** Pages of 100. Bosch-sized boards list over 4,000 jobs; past this, something is wrong. */
const MAX_SR_PAGES = 120;
const MAX_DESCRIPTIONS_PER_PASS = 12;
/** Workday boards take several requests each, so one is read at most this often. */
export const WORKDAY_EVERY_MS = 60 * 60_000;
const DAY_MS = 86_400_000;

export type Provider = 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters' | 'workday';
const PROVIDERS = new Set<string>(['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday']);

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
  postedAt: string | null;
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

const boardKey = (board: { provider: string; board: string }): string => `${board.provider}:${board.board.toLowerCase()}`;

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
  title?: string | null;
  location?: string | null;
  status?: string | null;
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
  const wd = parseWorkdayUrl(url);
  const wdJob = wd?.path.replace(/\/+$/, '').split('/').pop();
  if (wd && wdJob) return { provider: 'workday', board: `${wd.host}/${wd.site}`, jobId: wdJob, eu: false };
  return null;
}

// What identityRows reads: each job's id, listing and closed date, and the tracker.
const IDENTITY_INPUTS = ['postings_cache.id', 'postings_cache.data', 'postings_cache.closed_at', 'applications'];
const lastIdentityRows = new WeakMap<Database, { key: string; rows: IdentityRow[] }>();

/**
 * The stored jobs that could belong to these companies. A plain text search
 * narrows thousands of rows before any JSON is read, so a pass never holds up
 * the views waiting on the same database; callers then match companies exactly.
 */
async function identityRows(db: Database, watched: WatchedCompany[]): Promise<IdentityRow[]> {
  const hot = await db.query<{ company: string | null }>(
    `SELECT DISTINCT json_extract(data,'$.company') AS company FROM postings_cache WHERE id >= 'hot-' AND id < 'hot.' AND json_valid(data)`);
  const terms = new Set<string>();
  for (const name of [...watched.flatMap((c) => [c.name, c.slug]), ...hot.map((h) => h.company ?? '')]) {
    const word = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).find((part) => part && part !== 'the');
    if (word) terms.add(word);
  }
  if (!terms.size) return [];
  const list = [...terms].slice(0, 200);
  // Nothing these rows are read from has been written since the last pass asked the same: reuse them.
  const generation = writeGeneration(db, IDENTITY_INPUTS);
  const key = generation === undefined ? null : JSON.stringify([generation, list]);
  const last = lastIdentityRows.get(db);
  if (key !== null && last?.key === key) return [...last.rows];
  // Each job's text is lowercased once (the inner query), not once per term; the JSON is
  // read only for jobs that match, and the rest of the row only for those.
  const rows = await db.query<IdentityRow>(`SELECT p.id AS id, p.closed_at AS closed_at, a.status AS status,
      json_extract(p.data,'$.title') AS title, json_extract(p.data,'$.location') AS location,
      json_extract(p.data,'$.company') AS company, json_extract(p.data,'$.company_slug') AS slug,
      json_extract(p.data,'$.url') AS url, json_extract(p.data,'$.source') AS source,
      json_extract(p.data,'$.source_job_id') AS source_job_id,
      json_extract(p.data,'$.source_metadata.ats_identity.provider') AS provider,
      json_extract(p.data,'$.source_metadata.ats_identity.board') AS board,
      json_extract(p.data,'$.source_metadata.ats_identity.job_id') AS job_id,
      json_extract(p.data,'$.source_metadata.ats_identity.eu') AS eu
    FROM (SELECT rowid AS r, lower(data) AS text FROM postings_cache LIMIT -1) m
    JOIN postings_cache p ON p.rowid = m.r
    LEFT JOIN applications a ON a.posting_id = p.id
    WHERE (${list.map(() => 'instr(m.text, ?) > 0').join(' OR ')}) AND json_valid(p.data)`, list);
  if (key !== null) lastIdentityRows.set(db, { key, rows: [...rows] });
  return rows;
}

/** Every public board the feed has ever shown for the watched companies. */
export function boardsFor(rows: IdentityRow[], watched: WatchedCompany[]): Board[] {
  const boards = new Map<string, Board>();
  const keys = rows.map((row) => companyKey(row.company));
  for (const company of watched) {
    const key = companyKey(company.name);
    for (const [index, row] of rows.entries()) {
      if (row.slug !== company.slug && (!key || keys[index] !== key)) continue;
      const identity = identityOf(row);
      if (!identity) continue;
      const id = boardKey(identity);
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

/** Big boards run to several megabytes, so a slow connection needs real time. */
const BOARD_TIMEOUT_MS = 45_000;

async function getJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BOARD_TIMEOUT_MS);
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
      url: str(job.absolute_url) ?? '', // Only the first-published time: the update time would pass an old job off as new.
      postedAt: isoDate(job.first_published),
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
  for (let pageNo = 0; ; pageNo++) {
    if (pageNo >= MAX_SR_PAGES) throw new Error(`${board.board} lists more jobs than expected`);
    const offset = pageNo * 100;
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
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return jobs;
}

export const readBoard: BoardFetcher = (board) => {
  switch (board.provider) {
    case 'greenhouse': return readGreenhouse(board);
    case 'lever': return readLever(board);
    case 'ashby': return readAshby(board);
    case 'smartrecruiters': return readSmartRecruiters(board);
    case 'workday': return readWorkdayBoard(board.board).then((jobs) => jobs.map((job) => ({ jobId: job.jobId, title: cleanTitle(job.title),
      location: normalizeLocation(job.location), locations: job.locations.map(normalizeLocation).filter(Boolean), url: job.url,
      postedAt: null, employmentType: job.employmentType, department: null })));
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

interface Health {
  /** Per board: passes failed in a row, and when it was last read. */
  fails: Record<string, number>;
  ok: Record<string, string>;
  /** Per watched company: the boards its open jobs sit on, and whether those cover most of them. */
  companies: Record<string, { boards: string[]; direct: boolean }>;
}
function readHealth(key = HEALTH_KEY): Health {
  const table = <T>(value: unknown): Record<string, T> => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, T> : {};
  let value: Partial<Record<keyof Health, unknown>> = {};
  try { value = table(JSON.parse(localStorage.getItem(key) ?? '{}')); } catch { /* start afresh */ }
  return { fails: table(value.fails), ok: table(value.ok), companies: table(value.companies) };
}

export interface WatchStatus {
  /**
   * direct: its job boards are read from here. feed: they can't be, so its roles
   * come with the job list. retrying: a board didn't answer last time.
   * pending: not looked at yet.
   */
  kind: 'direct' | 'feed' | 'retrying' | 'pending';
  /** Some of its boards did answer. */
  partial: boolean;
  /** When every one of its boards had last been read. */
  checkedAt: string | null;
}

/** How each watched company is being watched right now, by slug. */
export function watchStatuses(): (slug: string) => WatchStatus {
  const { fails, ok, companies } = readHealth();
  return (slug) => {
    const company = Object.hasOwn(companies, slug) ? companies[slug] : undefined;
    if (!company || !Array.isArray(company.boards)) return { kind: 'pending', partial: false, checkedAt: null };
    if (!company.direct) return { kind: 'feed', partial: false, checkedAt: null };
    const times = company.boards.map((board) => ok[board]);
    const checkedAt = times.every((time) => typeof time === 'string') ? [...times].sort()[0] ?? null : null;
    const failing = company.boards.filter((board) => (fails[board] ?? 0) > 0);
    return { kind: failing.length ? 'retrying' : checkedAt ? 'direct' : 'pending', partial: failing.length > 0 && failing.length < company.boards.length, checkedAt };
  };
}

/** Work out how newly watched companies can be followed, without waiting for a pass. */
export async function refreshWatchStatuses(db: Database): Promise<void> {
  const watched = readWatchlist();
  if (watched.length) writeHealth(await identityRows(db, watched), watched, readHealth());
  window.dispatchEvent(new Event(HOT_WATCH_EVENT));
}

let preparing = false;
/** True from launch or wake until the first pass is done. */
export function hotWatchPreparing(): boolean { return preparing; }
export function setHotWatchPreparing(value: boolean): void {
  if (preparing === value) return;
  preparing = value;
  window.dispatchEvent(new Event(HOT_WATCH_EVENT));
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
  const all = rows ?? await identityRows(db, []);
  const feedByKey = new Map<string, string>();
  for (const row of all) {
    if (row.id.startsWith(HOT_PREFIX) || row.id.startsWith('local-')) continue;
    const identity = identityOf(row);
    // A closed feed copy doesn't replace a job the board lists again.
    if (identity && !row.closed_at) feedByKey.set(jobKey(identity.provider, identity.board, identity.jobId), row.id);
  }
  let merged = 0;
  for (const row of all) {
    if (!row.id.startsWith(HOT_PREFIX)) continue;
    const identity = identityOf(row);
    const feedId = identity && feedByKey.get(jobKey(identity.provider, identity.board, identity.jobId));
    if (!feedId) continue;
    const tracked = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM applications WHERE posting_id = ?', [feedId]);
    // Both copies are in the tracker: keep each with its own notes.
    if (tracked?.n && row.status) continue;
    const statements: { sql: string; params: SqlValue[] }[] = [];
    if (!tracked?.n) {
      statements.push(
        { sql: 'UPDATE applications SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
        { sql: 'UPDATE application_outcome_events SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
        { sql: 'UPDATE application_stage_events SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
        { sql: 'UPDATE posting_changes SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
        { sql: 'UPDATE prep_notes SET posting_id = ? WHERE posting_id = ?', params: [feedId, row.id] },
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
  /** Reads a find's description, so it opens with something to read. Skipped when a test supplies its own boards. */
  describe?: (id: string, board: Board, jobId: string, url?: string) => Promise<string | null>;
  /** Whether a Workday job no search found is still posted. Only "gone" closes it. */
  jobState?: (url: string) => Promise<'open' | 'gone' | 'unknown'>;
  /** Read only boards of these kinds. */
  providers?: Provider[];
  /** Where this pass keeps how each board did: the Workday sweep keeps its own. */
  healthKey?: string;
  now?: Date;
}

const boardUrl = (board: Board, jobId: string): string => ({
  greenhouse: `https://boards.greenhouse.io/${board.board}/jobs/${jobId}`,
  lever: `https://jobs.${board.eu ? 'eu.' : ''}lever.co/${board.board}/${jobId}`,
  ashby: `https://jobs.ashbyhq.com/${board.board}/${jobId}`,
  smartrecruiters: `https://jobs.smartrecruiters.com/${board.board}/${jobId}`,
  // A Workday address carries the job's place too, so it comes from the job itself.
  workday: '',
})[board.provider];

function boardDescriptions(): NonNullable<HotWatchOptions['describe']> {
  const fetcher = new DescriptionFetcher();
  return async (id, board, jobId, url) => (await fetcher.fetchOne({ id, url: url ?? boardUrl(board, jobId), source: board.provider,
    source_job_id: jobId, company_slug: board.companySlug, ats: board.provider })).description;
}

/** The same role in the same place at the same company: probably one job listed twice. */
function positionKey(company: string | null, title: string | null | undefined, location: string | null | undefined): string {
  const words = (title ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return `${companyKey(company)}|${words}|${postingLocations(location ? [location] : []).join(';').toLowerCase()}`;
}

/** One hot watch pass over every board of every watched company. */
export async function runHotWatch(db: Database, options: HotWatchOptions = {}): Promise<HotWatchResult> {
  const watched = options.watched ?? readWatchlist();
  const fetcher = options.fetcher ?? readBoard;
  const now = (options.now ?? new Date()).toISOString();
  const empty: HotWatchResult = { boards: 0, failedBoards: 0, finds: [], closed: 0, merged: 0 };
  if (!watched.length) return empty;

  let rows = await identityRows(db, watched);
  const merged = await mergeHotRows(db, rows);
  if (merged) rows = await identityRows(db, watched);

  const boards = boardsFor(rows, watched).filter((board) => !options.providers || options.providers.includes(board.provider));
  const known = new Set<string>();
  const hotOpenByBoard = new Map<string, Map<string, string>>();
  const hotUrl = new Map<string, string>();
  const hotClosed = new Map<string, { id: string; closedAt: string }>();
  // Closed jobs in the tracker, by board key: open again if the board says so.
  const trackedClosed = new Map<string, string[]>();
  const openPositions = new Set<string>();
  for (const row of rows) {
    if (!row.closed_at && !row.id.startsWith('local-')) openPositions.add(positionKey(row.company, row.title, row.location));
    const identity = identityOf(row);
    if (!identity) continue;
    const key = jobKey(identity.provider, identity.board, identity.jobId);
    // A closed job isn't known: boards reopen roles. One in the tracker already has its place there.
    if (row.closed_at && row.status) trackedClosed.set(key, [...trackedClosed.get(key) ?? [], row.id]);
    else if (row.closed_at) {
      if (row.id.startsWith(HOT_PREFIX)) hotClosed.set(key, { id: row.id, closedAt: row.closed_at });
      continue;
    }
    known.add(key);
    if (row.id.startsWith(HOT_PREFIX) && !row.closed_at) {
      const boardId = boardKey(identity);
      const open = hotOpenByBoard.get(boardId) ?? new Map<string, string>();
      open.set(identity.jobId, row.id);
      hotOpenByBoard.set(boardId, open);
      if (row.url) hotUrl.set(row.id, row.url);
    }
  }

  const seen = readSeen();
  const finds: HotFind[] = [];
  const toDescribe: { id: string; board: Board; jobId: string; url: string }[] = [];
  const jobState = options.jobState ?? workdayJobState;
  const health = readHealth(options.healthKey);
  const fails: Record<string, number> = {};
  const ok: Record<string, string> = { ...health.ok };
  let failedBoards = 0;
  let closed = 0;
  let reappeared = 0;
  const queue = [...boards];
  const lastHit = new Map<string, number>();

  const work = async (): Promise<void> => {
    for (let board = queue.shift(); board; board = queue.shift()) {
      const wait = (lastHit.get(board.provider) ?? 0) + MIN_HOST_DELAY_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastHit.set(board.provider, Date.now());
      const boardId = boardKey(board);
      // Workday takes several requests a board: once an hour is fresh enough.
      if (board.provider === 'workday' && Date.parse(now) - Date.parse(health.ok[boardId] ?? '') < WORKDAY_EVERY_MS) continue;
      let jobs: BoardJob[];
      try { jobs = await fetcher(board); } catch {
        failedBoards++;
        fails[boardId] = (health.fails[boardId] ?? 0) + 1;
        continue;
      }
      ok[boardId] = now;

      const listed = new Set(jobs.map((job) => job.jobId));
      const statements: { sql: string; params: SqlValue[] }[] = [];
      // A hot find the board no longer lists has closed.
      for (const [jobId, id] of hotOpenByBoard.get(boardId) ?? []) {
        if (listed.has(jobId)) continue;
        // Workday is read by search, which can miss a job: only one that is really gone closes.
        if (board.provider === 'workday' && await jobState(hotUrl.get(id) ?? '').catch(() => 'unknown' as const) !== 'gone') continue;
        statements.push({ sql: 'UPDATE postings_cache SET closed_at = ? WHERE id = ?', params: [now, id] }); closed++;
      }
      for (const job of jobs) {
        const key = jobKey(board.provider, board.board, job.jobId);
        // An application whose posting is back: it opens again quietly, whatever stage it is at.
        for (const id of trackedClosed.get(key) ?? []) {
          statements.push({ sql: 'UPDATE postings_cache SET closed_at = NULL WHERE id = ?', params: [id] });
          reappeared++;
        }
        trackedClosed.delete(key);
        if (known.has(key) || !job.title || !job.url) continue;
        if (!isStudentPosting(job.title, job.employmentType) || !isUsLocation(job.location, job.locations)) continue;
        // The feed already shows this role under another listing, and it decides whether they are two.
        if (openPositions.has(positionKey(board.companyName, job.title, job.location))) continue;
        known.add(key);
        const reopened = hotClosed.get(key);
        if (reopened) {
          const away = Date.parse(now) - Date.parse(reopened.closedAt) >= DAY_MS;
          statements.push({ sql: `UPDATE postings_cache SET closed_at = NULL${away ? ', first_seen_at = ?' : ''} WHERE id = ?`,
            params: away ? [now, reopened.id] : [reopened.id] });
          // Back after a day or more is news. A shorter gap is a board that blinked.
          if (away) finds.push({ id: reopened.id, title: job.title, company: board.companyName, url: job.url, postedAt: job.postedAt });
          else reappeared++;
          continue;
        }
        const id = HOT_PREFIX + await sha16(`${board.provider}:${board.companySlug}:${job.jobId}`);
        const posting = toPosting(id, board, job, now);
        statements.push({ sql: `INSERT OR IGNORE INTO postings_cache (id, data, description, first_seen_at, closed_at, synced_at)
          VALUES (?, ?, NULL, ?, NULL, ?)`, params: [id, JSON.stringify(posting), now, now] });
        if (!seen.has(key)) { seen.add(key); finds.push({ id, title: job.title, company: board.companyName, url: job.url, postedAt: job.postedAt }); }
        toDescribe.push({ id, board, jobId: job.jobId, url: job.url });
      }
      if (statements.length) await db.batch(statements);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_BOARDS, boards.length) }, work));

  writeSeen(seen);
  const describe = options.describe ?? (options.fetcher ? null : boardDescriptions());
  if (describe) {
    for (const { id, board, jobId, url } of toDescribe.slice(0, MAX_DESCRIPTIONS_PER_PASS)) {
      const text = await describe(id, board, jobId, url).catch(() => null);
      if (text) await db.run("UPDATE postings_cache SET description = ?, data = json_set(data, '$.description_status', 'available') WHERE id = ?", [text, id]);
    }
  }
  writeHealth(rows, watched, { fails, ok }, options.healthKey);
  return { boards: boards.length, failedBoards, finds, closed: closed + reappeared, merged };
}

/** Remember how each board did, and which companies' boards can be read from here at all. */
function writeHealth(rows: IdentityRow[], watched: WatchedCompany[], seen: Pick<Health, 'fails' | 'ok'>, key = HEALTH_KEY): void {
  const health: Health = { fails: {}, ok: {}, companies: {} };
  for (const company of watched) {
    const key = companyKey(company.name);
    const own = rows.filter((row) => !row.id.startsWith('local-') && (row.slug === company.slug || (key && companyKey(row.company) === key)));
    const open = own.filter((row) => !row.closed_at);
    const boardOf = (row: IdentityRow): string[] => { const identity = identityOf(row); return identity ? [boardKey(identity)] : []; };
    // A board with nothing open may be one the company has left, so it only counts when there is no other.
    const boards = [...new Set((open.length ? open : own).flatMap(boardOf))];
    const listed = open.filter((row) => !row.id.startsWith(HOT_PREFIX));
    // Most of what it posts has to be on those boards for "we read their job boards" to be true.
    health.companies[company.slug] = { boards, direct: boards.length > 0 && listed.filter((row) => boardOf(row).length).length * 2 >= listed.length };
    for (const board of boards) {
      if (seen.fails[board]) health.fails[board] = seen.fails[board];
      if (seen.ok[board]) health.ok[board] = seen.ok[board];
    }
  }
  try { localStorage.setItem(key, JSON.stringify(health)); } catch { /* the label waits for the next pass */ }
}

/** Tell the user: always in the app, and as a desktop notification when it is in the background. */
export async function announceHotFinds(finds: HotFind[]): Promise<void> {
  if (!finds.length) return;
  window.dispatchEvent(new CustomEvent<HotFind[]>(HOT_FINDS_EVENT, { detail: finds }));
  if (!alertsOn() || document.visibilityState === 'visible') return;
  try {
    if (!await notificationsGranted()) return;
    const companies = [...new Set(finds.map((find) => find.company))];
    const body = finds.length === 1
      ? `${finds[0]!.title} at ${finds[0]!.company}${finds[0]!.postedAt ? `, posted ${timeAgo(finds[0]!.postedAt)}` : ''}`
      : `${String(finds.length)} new roles at ${companies.slice(0, 2).join(' and ')}${companies.length > 2 ? ` + ${String(companies.length - 2)} more` : ''}`;
    await sendNotice('New at a company you watch', body, 'nightjar-hot-watch', finds.length === 1 && finds[0]!.id ? { kind: 'job', id: finds[0]!.id, company: companies[0]! }
      : companies.length === 1 ? { kind: 'company', name: companies[0]! } : { kind: 'jobs' });
  } catch { /* A failed notification never fails the watch. */ }
}

// ── The Workday sweep ────────────────────────────────────────────────

/** How often the sweep runs, and how many boards it reads each time. */
export const WORKDAY_SWEEP_EVERY_MS = 12 * 60 * 60_000;
export const WORKDAY_SWEEP_BOARDS = 6;
/** A Workday board the hourly collector hasn't read for this long is one the sweep may read. */
const SWEEP_STALE_MINUTES = 24 * 60;
const SWEEP_HEALTH_KEY = 'nightjar_workday_sweep_health';

interface FeedHealth { sources?: Record<string, { healthy?: boolean; age_minutes?: number | null }> }

/** The Workday boards the hourly collector hasn't read in a day, by company slug, from its public health file. */
export function staleWorkdaySlugs(health: FeedHealth): string[] {
  return Object.entries(health.sources ?? {})
    .filter(([key, s]) => key.startsWith('workday:') && (!s.healthy || (s.age_minutes ?? Infinity) > SWEEP_STALE_MINUTES))
    .map(([key]) => key.slice('workday:'.length));
}

/**
 * Some Workday boards refuse the hourly collector (a bot check, every time), so their
 * jobs go stale for everyone. Twice a day this computer reads a few of them, picked at
 * random so many computers share the work, exactly as hot watch reads a watched
 * company's board: new internships are added, and one of its finds closes only when
 * Workday says it is gone. Nothing is announced: nobody asked to watch these.
 */
export async function runWorkdaySweep(db: Database, slugs: string[], options: Pick<HotWatchOptions, 'fetcher' | 'jobState' | 'now'> & { pick?: (slugs: string[]) => string[] } = {}): Promise<HotWatchResult> {
  // Watched companies are read by hot watch already.
  const watched = new Set(readWatchlist().map((c) => c.slug));
  const chosen = (options.pick ?? pickAtRandom)(slugs.filter((slug) => !watched.has(slug)));
  if (!chosen.length) return { boards: 0, failedBoards: 0, finds: [], closed: 0, merged: 0 };
  const names = await db.query<{ slug: string; company: string | null }>(
    `SELECT DISTINCT json_extract(data,'$.company_slug') AS slug, json_extract(data,'$.company') AS company FROM postings_cache
     WHERE json_valid(data) AND json_extract(data,'$.source') = 'workday' AND json_extract(data,'$.company_slug') IN (${chosen.map(() => '?').join(',')})`, chosen);
  const companies = names.filter((n) => n.company).map((n) => ({ slug: n.slug, name: n.company!, since: '' }));
  return runHotWatch(db, { ...options, watched: companies, providers: ['workday'], healthKey: SWEEP_HEALTH_KEY });
}

function pickAtRandom(slugs: string[]): string[] {
  const all = [...slugs];
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all.slice(0, WORKDAY_SWEEP_BOARDS);
}
