import type { Database } from '@/db/database';
import type { SqlStatement, SqlValue } from '@/db/types';
import { companyKey } from '@/lib/company-key';
import { isDay } from '@/lib/dates';
import { stageEvent } from '@/outcomes/outcome-service';
import { outcomeForStatus, type PipelineStatus } from '@/outcomes/types';

// Bringing a tracker in from somewhere else. Nothing here writes until
// applyImport: reading, matching and planning only describe what would happen.

export const MAX_IMPORT_ROWS = 3000;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export type Source = 'nightjar' | 'simplify' | 'huntr' | 'teal' | 'other';
export const SOURCE_NAMES: Record<Source, string> = {
  nightjar: 'Nightjar', simplify: 'Simplify', huntr: 'Huntr', teal: 'Teal', other: 'your spreadsheet',
};

export const FIELDS = ['company', 'title', 'stage', 'url', 'location', 'applied', 'added', 'due', 'next', 'notes', 'archived',
  'outcome', 'outcomeAt', 'outcomeNotes', 'rounds', 'deadline'] as const;
export type Field = (typeof FIELDS)[number];
export type Mapping = Partial<Record<Field, number>>;

/** Column names seen in real exports, best first: a file can have both "Date Applied" and "Created At". */
const NAMES: Record<Field, string[]> = {
  company: ['company', 'company name', 'employer', 'organization', 'organisation'],
  title: ['job title', 'title', 'role', 'position', 'job position', 'position title', 'role title', 'job name', 'job'],
  stage: ['stage', 'status', 'list', 'list name', 'application status', 'job status', 'column', 'pipeline stage'],
  url: ['job url', 'url', 'job link', 'link', 'job posting url', 'posting url', 'posting link', 'job posting', 'application link', 'apply url'],
  location: ['location', 'job location', 'locations', 'city'],
  applied: ['date applied', 'applied date', 'applied at', 'applied on', 'application date', 'applied'],
  added: ['added', 'date added', 'date saved', 'saved date', 'created at', 'created', 'status date', 'date'],
  due: ['next step due', 'next action at', 'follow up', 'follow up date', 'due', 'due date'],
  next: ['next step', 'next action', 'next steps'],
  notes: ['notes', 'note', 'comments', 'comment'],
  archived: ['archived', 'is archived'],
  outcome: ['outcome'], outcomeAt: ['outcome date', 'outcome at'], outcomeNotes: ['outcome notes'],
  rounds: ['interview rounds'], deadline: ['deadline', 'application deadline'],
};
const plain = (header: string): string => header.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function guessMapping(headers: string[]): Mapping {
  const names = headers.map(plain);
  const mapping: Mapping = {};
  const used = new Set<number>();
  for (const field of FIELDS) {
    for (const name of NAMES[field]) {
      const at = names.findIndex((header, i) => header === name && !used.has(i));
      if (at >= 0) { mapping[field] = at; used.add(at); break; }
    }
  }
  return mapping;
}

export function detectSource(headers: string[]): Source {
  const names = new Set(headers.map(plain));
  const all = (...wanted: string[]): boolean => wanted.every((name) => names.has(name));
  if (all('next step due', 'interview rounds') || all('next action at', 'interview rounds')) return 'nightjar';
  if (all('job title', 'company name', 'applied date', 'status date')) return 'simplify';
  if (names.has('excitement') || names.has('job position') || all('min salary', 'max salary')) return 'teal';
  if (names.has('list') || names.has('list name') || names.has('board')) return 'huntr';
  return 'other';
}

/** The stage a word from another tracker means here, or null when it isn't a word we know. */
export function stageFor(word: string): PipelineStatus | null {
  const text = plain(word);
  if (!text) return null;
  if (/\b(not applied|not yet|to apply|will apply|applying|wish ?list|saved?|bookmark(ed)?|interested|new|draft|backlog|to do|todo)\b/.test(text) && !/\bnot interested\b/.test(text)) return 'saved';
  if (/\b(reject(ed|ion)?|not selected|declined|unsuccessful|denied|not interested|closed)\b/.test(text)) return 'rejected';
  if (/\b(ghosted|no response|no reply|withdrawn|withdrew)\b/.test(text)) return 'ghosted';
  if (/\b(offer(ed|s)?|accepted|hired|negotiat(ing|ion))\b/.test(text)) return 'offer';
  if (/\b(oa|online assessment|assessment|coding (test|challenge)|take home|hackerrank|codesignal)\b/.test(text)) return 'oa';
  if (/\b(on ?site|final|superday)\b/.test(text)) return 'onsite';
  if (/\b(interview(s|ed|ing)?|phone|screen(ed|ing)?|recruiter)\b/.test(text)) return 'phone';
  if (/\b(applied|submitted|in review|under review|in progress|pending|application sent|active)\b/.test(text)) return 'applied';
  return null;
}

/** Words whose exact meaning has no stage of its own here, so the note keeps them. */
const KEEP_WORD = /\b(withdr|accepted|declined|hired|negotiat|not interested)/i;

const EMPTY = /^(n\/?a|null|none|undefined|-+|—)$/i;
const clean = (value: string | undefined): string => {
  const text = (value ?? '').trim();
  return EMPTY.test(text) ? '' : text;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SLASH = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\D.*)?$/;
const day = (year: number, month: number, date: number): string => {
  const value = `${String(year < 100 ? 2000 + year : year)}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
  return isDay(value) ? value : '';
};

/** A date in any usual spelling as YYYY-MM-DD, or '' when it isn't one. */
export function readDate(value: string, dayFirst = false): string {
  const text = value.trim();
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (match) {
    // An impossible day stays impossible, whatever time follows it.
    if (!day(Number(match[1]), Number(match[2]), Number(match[3]))) return '';
    // A moment with a time zone belongs to the user's own day.
    if (/T.*(Z|[+-]\d\d:?\d\d)$/.test(text) && !/T00:00(:00(\.0+)?)?(Z|\+00:?00)$/.test(text) && Number.isFinite(Date.parse(text))) {
      const local = new Date(text);
      return day(local.getFullYear(), local.getMonth() + 1, local.getDate());
    }
    return day(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  match = SLASH.exec(text);
  if (match) {
    const [a, b] = [Number(match[1]), Number(match[2])];
    return dayFirst ? day(Number(match[3]), b, a) : day(Number(match[3]), a, b);
  }
  match = /^(?:[a-z]{3,9},?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(text);
  if (match) return day(Number(match[3]), MONTHS.indexOf(match[1]!.slice(0, 3).toLowerCase()) + 1, Number(match[2]));
  match = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4})/i.exec(text);
  if (match) return day(Number(match[3]), MONTHS.indexOf(match[2]!.slice(0, 3).toLowerCase()) + 1, Number(match[1]));
  return '';
}

/** 25/12/2026 can only be day first; one such date settles it for the whole file. */
function isDayFirst(values: string[]): boolean {
  let first = false;
  for (const value of values) {
    const match = SLASH.exec(value.trim());
    if (!match) continue;
    if (Number(match[2]) > 12) return false;
    if (Number(match[1]) > 12) first = true;
  }
  return first;
}

const TRACKING = /^(utm_.*|ref|refid|src|source|gh_src|lever-source.*|lever-origin|trk|trackingid|fbclid|gclid|mc_.*|jr_id|iis|iisn|codes)$/i;
/** One key per posting, whatever tracking tags or apply-page endings a link picked up. */
export function urlKey(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol)) return '';
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let path = url.pathname.toLowerCase().replace(/\/+$/, '');
  // Greenhouse numbers and the long ids of Lever and Ashby are unique everywhere, so a
  // company's own careers page and its job board come out as the same posting.
  const greenhouse = url.searchParams.get('gh_jid') ?? (host.endsWith('greenhouse.io') ? /\/jobs\/(\d+)/.exec(path)?.[1] ?? url.searchParams.get('token') : null);
  if (greenhouse && /^\d{5,}$/.test(greenhouse)) return `greenhouse:${greenhouse}`;
  const unique = /(?:lever\.co|ashbyhq\.com)$/.test(host) ? /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/.exec(path)?.[0] : null;
  if (unique) return `id:${unique}`;
  if (host.endsWith('myworkdayjobs.com')) path = path.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/)/, '').replace(/\/apply(\/.*)?$/, '');
  else path = path.replace(/\/(apply|application|thanks)$/, '');
  const query = [...url.searchParams].filter(([key]) => !TRACKING.test(key)).map(([key, item]) => `${key.toLowerCase()}=${item.toLowerCase()}`).sort().join('&');
  // A bare site or careers page says nothing about which job it was.
  if (!query && path.split('/').filter(Boolean).length < 2) return '';
  return `${host}${path}${query ? `?${query}` : ''}`;
}

const words = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const roleKey = (company: string, title: string): string => `${companyKey(company)}|${words(title)}`;

export interface ImportItem {
  company: string; title: string; url: string; location: string; status: PipelineStatus; notes: string;
  applied: string; added: string; next: string; due: string; deadline: string;
  outcome: string; outcomeAt: string; outcomeNotes: string; rounds: number;
  /** Dates in the file that could not be read, left blank unless the user fills them in. */
  unread?: UnreadDate[];
}
export type DateField = 'applied' | 'added' | 'due' | 'deadline' | 'outcomeAt';
export interface UnreadDate { key: string; field: DateField; column: number; value: string }
export interface ReadResult {
  items: ImportItem[];
  /** Rows with no company or no role: nothing to track. */
  incomplete: number;
  archived: number;
  /** Every stage word in the file, with how many rows use it and what it was taken to mean. */
  stages: { word: string; count: number; status: PipelineStatus; known: boolean }[];
}
export interface ReadOptions { includeArchived?: boolean; stages?: Record<string, PipelineStatus> }

export function readRows(rows: string[][], mapping: Mapping, options: ReadOptions = {}): ReadResult {
  const get = (row: string[], field: Field): string => mapping[field] === undefined ? '' : clean(row[mapping[field]]);
  const dates: DateField[] = ['applied', 'added', 'due', 'deadline', 'outcomeAt'];
  const dayFirst = isDayFirst(rows.flatMap((row) => dates.map((field) => get(row, field))));
  const date = (row: string[], field: Field): string => readDate(get(row, field), dayFirst);
  // Our own export marks text that a spreadsheet would run as a formula.
  const text = (row: string[], field: Field): string => get(row, field).replace(/^'(?=\s*[=+\-@])/, '');
  const items: ImportItem[] = [];
  const stages = new Map<string, ReadResult['stages'][number]>();
  let incomplete = 0, archived = 0;
  for (const [index, row] of rows.entries()) {
    const company = text(row, 'company'), title = text(row, 'title');
    if (!company || !title) { incomplete++; continue; }
    const word = get(row, 'stage'), applied = date(row, 'applied');
    const isArchived = /^(yes|true|1|y|archived)$/i.test(get(row, 'archived')) || /^archived$/i.test(word);
    if (isArchived) { archived++; if (!options.includeArchived) continue; }
    // With no stage, or one we don't know, an applied date is the best evidence there is.
    const known = stageFor(word);
    const status = options.stages?.[word] ?? known ?? (applied ? 'applied' : 'saved');
    if (word) {
      const seen = stages.get(word);
      if (seen) seen.count++;
      else stages.set(word, { word, count: 1, status, known: known !== null });
    }
    const link = text(row, 'url');
    const notes = [KEEP_WORD.test(word) ? `Stage before import: ${word}` : '', text(row, 'notes')].filter(Boolean).join('\n\n');
    const rounds = Math.trunc(Number(get(row, 'rounds')));
    const unread = dates.flatMap((field) => {
      const value = get(row, field);
      return value && !date(row, field) ? [{ key: `${String(index)}:${field}`, field, column: mapping[field]!, value }] : [];
    });
    items.push({
      ...(unread.length ? { unread } : {}),
      company, title, url: /^https?:\/\//i.test(link) ? link : /^[\w-]+(\.[\w-]+)+\//.test(link) ? `https://${link}` : '',
      location: text(row, 'location'), status, notes, applied, added: date(row, 'added'), next: text(row, 'next'), due: date(row, 'due'),
      deadline: date(row, 'deadline'), outcome: get(row, 'outcome'), outcomeAt: date(row, 'outcomeAt'),
      outcomeNotes: text(row, 'outcomeNotes'), rounds: Number.isFinite(rounds) ? Math.max(0, Math.min(20, rounds)) : 0,
    });
  }
  return { items, incomplete, archived, stages: [...stages.values()].sort((a, b) => b.count - a.count) };
}

/** The same items with the dates the user supplied for ones that could not be read. */
export function withDates<T extends ImportItem>(items: T[], supplied: Record<string, string>): T[] {
  return items.map((item) => (item.unread ?? []).reduce((next, { key, field }) =>
    isDay(supplied[key] ?? '') ? { ...next, [field]: supplied[key] } : next, item));
}

export interface PlannedItem extends ImportItem {
  /** The job already in Nightjar this row is about, so its description comes along. */
  postingId: string | null;
  /** It was hidden as "Not interested" before; the import brings it back. */
  hidden: boolean;
}
export interface ImportPlan { add: PlannedItem[]; tracked: ImportItem[]; repeated: number; linked: number }

/** Decide what each row would do. Anything already in the tracker is left exactly as it is. */
export async function planImport(db: Database, items: ImportItem[]): Promise<ImportPlan> {
  const rows = await db.query<{ id: string; company: string | null; title: string | null; url: string | null; status: string | null; closed_at: string | null }>(
    `SELECT p.id, json_extract(p.data,'$.company') company, json_extract(p.data,'$.title') title, json_extract(p.data,'$.url') url, p.closed_at, a.status
     FROM postings_cache p LEFT JOIN applications a ON a.posting_id = p.id WHERE json_valid(p.data)`);
  type Known = (typeof rows)[number];
  const byUrl = new Map<string, Known>(), byRole = new Map<string, Known[]>();
  const inTracker = (row: Known): boolean => row.status !== null && row.status !== 'new' && row.status !== 'skipped';
  for (const row of rows) {
    const link = urlKey(row.url ?? '');
    if (link) {
      const other = byUrl.get(link);
      if (!other || (inTracker(row) && !inTracker(other)) || (other.closed_at && !row.closed_at && !inTracker(other))) byUrl.set(link, row);
    }
    if (row.company && row.title) {
      const key = roleKey(row.company, row.title);
      byRole.set(key, [...byRole.get(key) ?? [], row]);
    }
  }
  const plan: ImportPlan = { add: [], tracked: [], repeated: 0, linked: 0 };
  const seen = new Set<string>(), claimed = new Set<string>();
  for (const item of items) {
    const link = urlKey(item.url), role = roleKey(item.company, item.title);
    const self = link || `${role}|${words(item.location)}|${item.applied}`;
    if (seen.has(self)) { plan.repeated++; continue; }
    seen.add(self);
    // Same role name with a different link is a different opening, so names only count when a link is missing.
    const sameRole = byRole.get(role) ?? [];
    const tracked = (link && byUrl.get(link) && inTracker(byUrl.get(link)!) ? byUrl.get(link) : undefined)
      ?? sameRole.find((row) => inTracker(row) && (!link || !urlKey(row.url ?? '')));
    if (tracked) { plan.tracked.push(item); continue; }
    const open = sameRole.filter((row) => !row.closed_at && !row.id.startsWith('local-'));
    const match = (link ? byUrl.get(link) : open.length === 1 ? open[0] : undefined);
    const usable = match && !claimed.has(match.id) ? match : undefined;
    if (usable) { claimed.add(usable.id); plan.linked++; }
    plan.add.push({ ...item, postingId: usable?.id ?? null, hidden: usable?.status != null });
  }
  return plan;
}

export interface ImportReceipt {
  postingIds: string[];
  /** Rows that were replaced ("Not interested" marks), to put back on undo. */
  replaced: Record<string, SqlValue>[];
}
const APPLICATION_COLUMNS = ['posting_id', 'status', 'applied_at', 'deadline', 'notes', 'next_action', 'next_action_at',
  'outcome', 'outcome_at', 'interview_rounds', 'outcome_notes', 'created_at', 'updated_at'];
const OUTCOMES = new Set(['interview', 'offer', 'rejection', 'ghosted', 'withdrawn']);

/** Write the plan in one go: all of it lands, or none of it. */
export async function applyImport(db: Database, plan: ImportPlan, source: Source, now = new Date()): Promise<ImportReceipt> {
  if (!plan.add.length) return { postingIds: [], replaced: [] };
  const at = now.toISOString();
  const receipt: ImportReceipt = { postingIds: [], replaced: [] };
  const hidden = plan.add.filter((item) => item.hidden && item.postingId).map((item) => item.postingId!);
  for (let i = 0; i < hidden.length; i += 200) {
    const ids = hidden.slice(i, i + 200);
    receipt.replaced.push(...await db.query<Record<string, SqlValue>>(`SELECT * FROM applications WHERE posting_id IN (${ids.map(() => '?').join(',')})`, ids));
  }
  const statements: SqlStatement[] = [];
  plan.add.forEach((item, index) => {
    const id = item.postingId ?? `local-${crypto.randomUUID()}`;
    receipt.postingIds.push(id);
    // The tracker lists newest first, so dates from the file keep its order. Same-day rows keep the file's own order.
    const since = Date.parse(`${item.added || item.applied}T12:00:00`);
    const created = new Date((Number.isFinite(since) ? Math.min(since, now.getTime()) : now.getTime()) - index * 10).toISOString();
    if (!item.postingId) {
      const data = JSON.stringify({ id, company: item.company, title: item.title, url: item.url, source: 'manual', imported_from: source, company_slug: '',
        location: item.location, locations: item.location ? [item.location] : [], first_seen_at: created, closed_at: null });
      statements.push({ sql: 'INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)', params: [id, data, created, at] });
    }
    const outcome = OUTCOMES.has(item.outcome) ? item.outcome : outcomeForStatus(item.status);
    const outcomeAt = outcome ? item.outcomeAt || item.added || item.applied || at : null;
    const appliedAt = item.applied || null;
    statements.push({
      sql: `INSERT INTO applications (${APPLICATION_COLUMNS.join(',')}) VALUES (${APPLICATION_COLUMNS.map(() => '?').join(',')})
        ON CONFLICT(posting_id) DO UPDATE SET ${APPLICATION_COLUMNS.slice(1).map((c) => `${c}=excluded.${c}`).join(',')}`,
      params: [id, item.status, appliedAt, item.deadline || null, item.notes || null, item.next || null, item.due || null,
        outcome, outcomeAt, item.rounds, item.outcomeNotes || null, created, at],
    });
    // Only stages the file gives a date for are history; the rest isn't guessed.
    if (appliedAt && item.status !== 'saved') statements.push(stageEvent(id, 'applied', appliedAt));
    if (outcome && item.outcomeAt && item.status !== 'applied') statements.push(stageEvent(id, item.status, item.outcomeAt));
    if (outcome) {
      statements.push({ sql: 'INSERT INTO application_outcome_events (posting_id,outcome,occurred_at,interview_rounds,notes) VALUES (?,?,?,?,?)',
        params: [id, outcome, outcomeAt, item.rounds, item.outcomeNotes || null] });
    }
  });
  await db.batch(statements);
  return receipt;
}

/** Take an import back: only what it added goes, and hidden jobs are hidden again. */
export async function undoImport(db: Database, receipt: ImportReceipt): Promise<void> {
  const statements: SqlStatement[] = [];
  for (let i = 0; i < receipt.postingIds.length; i += 200) {
    const ids = receipt.postingIds.slice(i, i + 200), marks = ids.map(() => '?').join(',');
    statements.push({ sql: `DELETE FROM application_outcome_events WHERE posting_id IN (${marks})`, params: ids });
    statements.push({ sql: `DELETE FROM application_stage_events WHERE posting_id IN (${marks})`, params: ids });
    statements.push({ sql: `DELETE FROM posting_changes WHERE posting_id IN (${marks})`, params: ids });
    statements.push({ sql: `DELETE FROM prep_notes WHERE posting_id IN (${marks})`, params: ids });
    statements.push({ sql: `DELETE FROM applications WHERE posting_id IN (${marks})`, params: ids });
    const made = ids.filter((id) => id.startsWith('local-'));
    if (!made.length) continue;
    const own = made.map(() => '?').join(',');
    statements.push({ sql: `DELETE FROM job_details_cache WHERE posting_id IN (${own})`, params: made });
    statements.push({ sql: `DELETE FROM postings_cache WHERE id IN (${own})`, params: made });
  }
  for (const row of receipt.replaced) {
    const columns = Object.keys(row);
    statements.push({ sql: `INSERT INTO applications (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, params: columns.map((c) => row[c] ?? null) });
  }
  if (statements.length) await db.batch(statements);
}
