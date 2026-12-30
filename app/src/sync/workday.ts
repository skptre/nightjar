import { isTauri } from '@/lib/platform';
import { isStudentPosting } from './hot-watch-filter';

/*
 * Workday's public job API, read from this computer.
 *
 * Workday's boards answer people's own connections, but not the web view's fetch
 * (they send no CORS headers), so in the app every request goes through the
 * native workday_request command (src-tauri/src/workday.rs), which says it is
 * Nightjar and follows no redirects. A board that answers with a bot check is
 * left alone: nothing here tries to get past one.
 *
 * A board is read by internship search, as the hourly collector does
 * (poller/sources/workday.py): Workday's search is loose, so a few words find every
 * internship. A small board is read whole. A job no search finds is looked up on
 * its own before anyone treats it as closed.
 */

export const SEARCH_TERMS = ['intern', 'internship', 'student', 'summer', 'coop', 'trainee', 'apprentice'] as const;
/** A board this size or smaller is read whole: a few pages cost no more than searching. */
export const SEARCH_MIN_TOTAL = 100;
/** Workday lists at most this many results for one search. */
const RESULT_CAP = 2000;
const PAGE = 20;
/** A board needing more pages than this, even read by search, is left to the hourly collector. */
const MAX_PAGES = 60;
const PACE_MS = 700;
/** Search is ranked, titles first: this many pages in a row without an internship and the word is done. */
const QUIET_PAGES = 2;
/** Jobs listed only as "3 Locations" are looked up to learn where; at most this many a board a pass. */
const MAX_PLACE_LOOKUPS = 10;

export interface WorkdayReply { status: number; body: string; challenged: boolean }

/** The board refused with a bot check: leave it alone, don't retry. */
export class WorkdayBotCheck extends Error {}

/** One request to Workday's public job API. */
export async function workdayRequest(url: string, body?: unknown): Promise<WorkdayReply> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<WorkdayReply>('workday_request', { url, body: text ?? null });
  }
  // Outside the app (tests, the browser build) a plain fetch, which Workday's CORS mostly refuses.
  const response = await fetch(url, text === undefined ? { headers: { Accept: 'application/json' } }
    : { method: 'POST', body: text, headers: { Accept: 'application/json', 'Content-Type': 'application/json' } });
  return { status: response.status, body: await response.text(), challenged: response.headers.get('cf-mitigated') === 'challenge' };
}

export interface WorkdayBoardRef { host: string; tenant: string; site: string }

/** "acme.wd5.myworkdayjobs.com/Careers" -> its parts, or null. */
export function workdayBoard(token: string): WorkdayBoardRef | null {
  const match = /^(([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com)\/([^/?#\s]+)$/i.exec(token);
  return match?.[1] && match[2] && match[3] ? { host: match[1], tenant: match[2], site: match[3] } : null;
}

export interface WorkdayJob {
  jobId: string;
  title: string;
  location: string;
  locations: string[];
  url: string;
  path: string;
  employmentType: string | null;
}

type Json = Record<string, unknown>;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function ask(url: string, body?: unknown): Promise<Json> {
  const reply = await workdayRequest(url, body);
  if (reply.challenged) throw new WorkdayBotCheck(url);
  if (reply.status !== 200) throw new Error(`Workday answered ${String(reply.status)}`);
  const data: unknown = JSON.parse(reply.body);
  if (typeof data !== 'object' || data === null) throw new Error('Workday answered with something unexpected');
  return data as Json;
}

const jobIdOf = (path: string): string => path.replace(/\/+$/, '').split('/').pop() ?? path;

/** The public address of a job, keeping the career-site part of the path. */
export function publicUrl(board: WorkdayBoardRef, path: string): string {
  return `https://${board.host}/${board.site}${path.startsWith('/') ? path : `/${path}`}`;
}

const TIME_TYPES = new Set(['full time', 'full-time', 'part time', 'part-time', 'contract', 'temporary', 'regular']);

function toJob(board: WorkdayBoardRef, raw: Json): WorkdayJob | null {
  const path = typeof raw.externalPath === 'string' ? raw.externalPath : '';
  const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim() : '';
  if (!path.startsWith('/job/') || !title) return null;
  const bullets = Array.isArray(raw.bulletFields) ? raw.bulletFields.filter((b): b is string => typeof b === 'string') : [];
  const location = (typeof raw.locationsText === 'string' ? raw.locationsText : '').trim();
  const kind = bullets.map((b) => b.toLowerCase().trim()).find((b) => TIME_TYPES.has(b));
  return { jobId: jobIdOf(path), title, location, locations: location ? [location] : [], url: publicUrl(board, path), path,
    employmentType: kind ? kind.replace('-', ' ') : null };
}

class TooBroad extends Error {}

/** Every job one search (or, with no words, the whole board) lists. */
async function list(board: WorkdayBoardRef, searchText: string, pages = { left: MAX_PAGES }, facets: Record<string, string[]> = {}): Promise<WorkdayJob[]> {
  const api = `https://${board.host}/wday/cxs/${board.tenant}/${board.site}/jobs`;
  const jobs = new Map<string, WorkdayJob>();
  let total = Infinity;
  let quiet = 0;
  for (let offset = 0; offset < total; offset += PAGE) {
    if (pages.left-- <= 0) throw new Error('This board lists more jobs than a pass reads');
    const data = await ask(api, { appliedFacets: facets, limit: PAGE, offset, searchText });
    if (offset === 0) {
      total = typeof data.total === 'number' ? data.total : 0;
      // On someone's own computer, a word that overflows goes straight to the US-only search.
      if (searchText && total >= RESULT_CAP && !Object.keys(facets).length) throw new TooBroad(searchText);
    }
    const page = Array.isArray(data.jobPostings) ? data.jobPostings : [];
    if (!page.length) break;
    let interns = 0;
    for (const raw of page) {
      const job = typeof raw === 'object' && raw !== null ? toJob(board, raw as Json) : null;
      if (!job) continue;
      jobs.set(job.jobId, job);
      if (isStudentPosting(job.title, job.employmentType)) interns++;
    }
    await pause(PACE_MS);
    if (searchText) {
      quiet = interns ? 0 : quiet + 1;
      if (quiet >= QUIET_PAGES) break;
      if (offset + page.length >= RESULT_CAP) throw new TooBroad(searchText);
    }
  }
  return [...jobs.values()];
}

/** The search's own country filter set to the United States, if the board has one. */
async function usFacet(api: string, term: string): Promise<Record<string, string[]> | null> {
  const data = await ask(api, { appliedFacets: {}, limit: 1, offset: 0, searchText: term });
  const pending: unknown[] = Array.isArray(data.facets) ? [...data.facets] : [];
  while (pending.length) {
    const facet = pending.pop() as Json | null;
    if (!facet || typeof facet !== 'object') continue;
    const values: unknown[] = Array.isArray(facet.values) ? facet.values : [];
    if (facet.facetParameter === 'locationCountry') {
      const us = values.find((v): v is Json => typeof v === 'object' && v !== null
        && /^(united states(?: of america)?|usa|us)$/i.test(String((v as Json).descriptor ?? '').trim()) && typeof (v as Json).id === 'string');
      return us ? { locationCountry: [us.id as string] } : null;
    }
    pending.push(...values.filter((v) => typeof v === 'object' && v !== null && 'facetParameter' in v));
  }
  return null;
}

interface Detail { title: string; locations: string[] }

async function detail(board: WorkdayBoardRef, path: string): Promise<Detail | 'gone' | null> {
  let reply: WorkdayReply;
  try { reply = await workdayRequest(`https://${board.host}/wday/cxs/${board.tenant}/${board.site}${path}`); } catch { return null; }
  if (reply.challenged) return null;
  if (reply.status === 404 || reply.status === 410) return 'gone';
  if (reply.status !== 200) return null;
  try {
    const info = (JSON.parse(reply.body) as Json).jobPostingInfo as Json | undefined;
    if (!info || typeof info.title !== 'string') return null;
    if (info.posted === false) return 'gone';
    const country = typeof (info.country as Json | undefined)?.descriptor === 'string' ? (info.country as Json).descriptor as string : '';
    const places = [info.location, ...(Array.isArray(info.additionalLocations) ? info.additionalLocations : [])]
      .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()) && !/^\d+ Locations?$/i.test(p.trim()));
    if (country && places[0] && !/united states|usa|\bus\b/i.test(places[0])) places[0] = `${places[0]}, ${country}`;
    return { title: info.title, locations: places.length ? places : country ? [country] : [] };
  } catch { return null; }
}

/**
 * The board's internships, and every other job its search words found. Throws when the
 * board can't be read whole this pass (a bot check, an error, or more than a pass reads).
 */
export async function readWorkdayBoard(token: string): Promise<WorkdayJob[]> {
  const board = workdayBoard(token);
  if (!board) throw new Error('Not a Workday board');
  const api = `https://${board.host}/wday/cxs/${board.tenant}/${board.site}/jobs`;
  const head = await ask(api, { appliedFacets: {}, limit: 1, offset: 0, searchText: '' });
  const total = typeof head.total === 'number' ? head.total : 0;
  await pause(PACE_MS);
  const pages = { left: MAX_PAGES };
  let jobs: WorkdayJob[];
  if (total <= SEARCH_MIN_TOTAL) jobs = await list(board, '', pages);
  else {
    try {
      const found = new Map<string, WorkdayJob>();
      for (const term of SEARCH_TERMS) {
        let jobs: WorkdayJob[];
        try { jobs = await list(board, term, pages); } catch (error) {
          // More internships than Workday lists for one search: the feed is US-only, so ask for the US alone.
          const us = error instanceof TooBroad ? await usFacet(api, term) : null;
          if (!us) throw error;
          jobs = await list(board, term, pages, us);
        }
        for (const job of jobs) found.set(job.jobId, job);
      }
      jobs = [...found.values()];
    } catch (error) {
      if (!(error instanceof TooBroad)) throw error;
      jobs = await list(board, '', pages);
    }
  }
  // Where a student job is when the list says only "3 Locations".
  let lookups = 0;
  for (const job of jobs) {
    if (lookups >= MAX_PLACE_LOOKUPS || !/^\d+ Locations?$/i.test(job.location) || !isStudentPosting(job.title, job.employmentType)) continue;
    lookups++;
    const found = await detail(board, job.path);
    if (found && found !== 'gone' && found.locations.length) { job.locations = found.locations; job.location = found.locations[0] ?? ''; }
    await pause(PACE_MS);
  }
  return jobs;
}

/** A job no search found: still posted, gone, or unknown (then nothing is closed). */
export async function workdayJobState(url: string): Promise<'open' | 'gone' | 'unknown'> {
  const match = /^https:\/\/(([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com)\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?([^/]+)(\/job\/.+)$/i.exec(url);
  if (!match?.[1] || !match[2] || !match[3] || !match[4]) return 'unknown';
  const found = await detail({ host: match[1], tenant: match[2], site: match[3] }, match[4]);
  return found === 'gone' ? 'gone' : found ? 'open' : 'unknown';
}
