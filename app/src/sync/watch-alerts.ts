import type { Database } from '@/db/database';
import { readWatchlist, type WatchedCompany } from '@/hooks/useWatchlist';
import { alertsOn } from '@/lib/alerts';
import { companyKey, sameCompany } from '@/lib/company-key';
import { dayOf, localDay } from '@/lib/dates';
import { explainFit, forYou } from '@/match/match';
import { loadProfile } from '@/profile/profile-store';
import type { Profile } from '@/profile/types';
import { CURRENT_JOBS_QUERY, parsePostingRow, type PostingQueryRow } from '@/views/Feed/feed-load';
import { filterPostings } from '@/views/Feed/filters';
import type { PostingRowData } from '@/views/Feed/PostingRow';
import { filtersOf, readSavedSearches } from '@/views/Feed/saved-searches';
import { seenSnapshot } from '@/views/Feed/seen';
import { nextDate, stepWords } from '@/views/Pipeline/stages';
import { notificationsGranted, sendNotice } from './notifications';
import { hotSeenKeys, jobKey, type HotFind } from './hot-watch';

const SEEN_KEY = 'nightjar_watch_alert_seen';
const REMINDED_KEY = 'nightjar_reminded';
/** More than this at once is the first download, not news. */
const FLOOD = 1500;

function readList(key: string): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}
const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;
/** "A", "A and B", "A, B and 2 more". */
function list(names: string[]): string {
  const all = [...new Set(names)];
  return all.length <= 2 ? all.join(' and ') : `${all.slice(0, 2).join(', ')} and ${String(all.length - 2)} more`;
}
/** Only with permission, and never on top of someone already looking at the app. */
async function mayNotify(): Promise<boolean> {
  if (!alertsOn() || document.visibilityState === 'visible') return false;
  try { return await notificationsGranted(); } catch { return false; }
}

/** Whether a job at a watched company is the kind the user asked to hear about. */
export function wantsRole(company: WatchedCompany, job: PostingRowData, profile: Profile | null): boolean {
  return company.only !== 'fit' || !profile || (forYou([job], profile).length > 0 && explainFit(job, profile).against.length === 0);
}

/** Hot watch finds, without those at companies where only fitting roles were asked for. */
export async function wantedFinds(db: Database, finds: HotFind[]): Promise<HotFind[]> {
  const picky = readWatchlist().filter((item) => item.only === 'fit');
  if (!finds.length || !picky.length) return finds;
  const profile = loadProfile(), jobs = new Map((await readNew(db, finds.map((find) => find.id))).map((job) => [job.id, job]));
  return finds.filter((find) => {
    const job = jobs.get(find.id), company = job && picky.find((item) => sameCompany(item, job));
    return !job || !company || wantsRole(company, job, profile);
  });
}

async function readNew(db: Database, ids: string[]): Promise<PostingRowData[]> {
  const jobs: PostingRowData[] = [];
  // The desktop database takes at most 256 values a query.
  for (let i = 0; i < ids.length; i += 200) {
    const some = ids.slice(i, i + 200);
    const rows = await db.query<PostingQueryRow>(`${CURRENT_JOBS_QUERY} AND p.id IN (${some.map(() => '?').join(',')})`, some);
    jobs.push(...rows.flatMap((row) => parsePostingRow(row) ?? []));
  }
  return jobs;
}

/** New jobs just arrived: tell the user about the ones they asked to hear about, each only once. */
export async function notifyNewJobs(db: Database, ids: string[]): Promise<void> {
  const watched = readWatchlist(), searches = readSavedSearches().filter((item) => item.alertSince);
  if (!ids.length || ids.length > FLOOD || !(watched.length || searches.length) || !await mayNotify()) return;
  const seen = readList(SEEN_KEY), told = new Set(seen);
  // Jobs hot watch already announced when it found them on the company's board.
  const announced = hotSeenKeys();
  const jobs = await readNew(db, [...new Set(ids)].filter((id) => !told.has(id)));
  if (!jobs.length) return;
  const profile = loadProfile();
  const identities = new Map((await identityRows(db, jobs)).map((row) => [row.id, row.key]));
  const said: string[] = [];
  const send = async (title: string, body: string, tag: string, target: Parameters<typeof sendNotice>[3], about: PostingRowData[]): Promise<void> => {
    try { await sendNotice(title, body, tag, target); said.push(...about.map((job) => job.id)); } catch { /* Notification failure must never fail job collection. */ }
  };

  const atWatched = jobs.filter((job) => {
    const company = watched.find((item) => sameCompany(item, job));
    return company && !announced.has(identities.get(job.id) ?? '') && wantsRole(company, job, profile);
  });
  if (atWatched.length) {
    const first = atWatched[0]!, companies = [...new Set(atWatched.map((job) => job.company))];
    await send('New at a company you watch', atWatched.length === 1 ? `${first.title} at ${first.company}` : `${plural(atWatched.length, 'new role')} at ${list(companies)}`, 'nightjar-watched-roles',
      atWatched.length === 1 ? { kind: 'job', id: first.id, company: first.company } : companies.length === 1 ? { kind: 'company', name: first.company } : { kind: 'jobs' }, atWatched);
  }

  const watchedKeys = new Set(watched.map((item) => companyKey(item.name)));
  const taken = new Set(said);
  const hits = searches.flatMap((search) => {
    const found = filterPostings(jobs, { ...filtersOf(search), newFrom: null }, { profile, watched: watchedKeys, seen: seenSnapshot() })
      .filter((job) => !taken.has(job.id) && job.first_seen_at > search.alertSince!);
    return found.length ? [{ search, found }] : [];
  });
  const found = [...new Map(hits.flatMap((hit) => hit.found).map((job) => [job.id, job])).values()];
  if (found.length) {
    const one = hits.length === 1 ? hits[0]!.search : null, first = found[0]!;
    await send(one ? `New for ${one.name}` : 'New for your saved searches', found.length === 1 ? `${first.title} at ${first.company}` : `${plural(found.length, 'new role')} at ${list(found.map((job) => job.company))}`,
      'nightjar-saved-searches', found.length === 1 ? { kind: 'job', id: first.id, company: first.company } : one ? { kind: 'search', id: one.id } : { kind: 'jobs' }, found);
  }
  if (said.length) localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, ...said].slice(-2000)));
}

async function identityRows(db: Database, jobs: PostingRowData[]): Promise<{ id: string; key: string }[]> {
  const out: { id: string; key: string }[] = [];
  for (let i = 0; i < jobs.length; i += 200) {
    const some = jobs.slice(i, i + 200).map((job) => job.id);
    const rows = await db.query<{ id: string; provider: string | null; board: string | null; job: string | null }>(`SELECT id, json_extract(data,'$.source_metadata.ats_identity.provider') AS provider,
      json_extract(data,'$.source_metadata.ats_identity.board') AS board, json_extract(data,'$.source_metadata.ats_identity.job_id') AS job FROM postings_cache WHERE id IN (${some.map(() => '?').join(',')})`, some);
    for (const row of rows) if (row.provider && row.board && row.job) out.push({ id: row.id, key: jobKey(row.provider, row.board, String(row.job)) });
  }
  return out;
}

/** Dates the user set in Tracker, on the morning they arrive. A closing date is also mentioned the day before. */
export async function remindDue(db: Database, now = new Date()): Promise<void> {
  if (now.getHours() < 9 || !await mayNotify()) return;
  const local = (offset: number): string => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12));
  const today = local(0), tomorrow = local(1);
  const rows = await db.query<{ id: string; status: string; next_action: string | null; next_action_at: string | null; deadline: string | null; company: string | null; title: string | null }>(
    `SELECT a.posting_id AS id, a.status, a.next_action, a.next_action_at, a.deadline, CASE WHEN json_valid(p.data) THEN json_extract(p.data,'$.company') END AS company,
     CASE WHEN json_valid(p.data) THEN json_extract(p.data,'$.title') END AS title
     FROM applications a JOIN postings_cache p ON p.id = a.posting_id WHERE a.next_action_at IS NOT NULL OR a.deadline IS NOT NULL`);
  const reminded = readList(REMINDED_KEY), done = new Set(reminded);
  const due = rows.flatMap((row) => {
    const next = nextDate(row);
    if (!next) return [];
    const day = dayOf(next.at), closing = next.kind === 'deadline';
    if (day !== today && !(closing && day === tomorrow)) return [];
    const key = `${row.id}|${day}|${today}`;
    return done.has(key) ? [] : [{ key, row, what: closing ? (day === today ? 'Closes today' : 'Closes tomorrow') : row.next_action?.trim() || stepWords(row.status).card }];
  });
  if (!due.length) return;
  const { row, what } = due[0]!;
  try {
    await sendNotice(due.length === 1 ? what : `${String(due.length)} things need you`, due.length === 1 ? `${row.title ?? 'Your application'} at ${row.company ?? 'a company'}` : list(due.map((item) => item.row.company ?? '').filter(Boolean)),
      'nightjar-due', due.length === 1 ? { kind: 'application', id: row.id } : { kind: 'tracker' });
    localStorage.setItem(REMINDED_KEY, JSON.stringify([...reminded, ...due.map((item) => item.key)].slice(-300)));
  } catch { /* It is still on Home. */ }
}
