import { dayOf } from '@/lib/dates';
import type { Database } from '@/db/types';
import { stageOf } from '@/views/Pipeline/stages';

export interface ApplicationRow {
  company: string;
  title: string;
  status: string;
  applied_at: string | null;
  deadline: string | null;
  location: string;
  url: string;
  category: string | null;
  eligibility_verdict: string | null;
  score: number | null;
  notes: string | null;
  next_action: string | null;
  next_action_at: string | null;
  outcome: string | null;
  outcome_at: string | null;
  interview_rounds: number;
  outcome_notes: string | null;
  created_at: string;
  updated_at: string;
}

/** Plain column names, so the file reads well in a spreadsheet and other trackers recognise it. */
const CSV_COLUMNS: [header: string, value: (row: ApplicationRow) => string | number | null][] = [
  ['Company', (r) => r.company],
  ['Job Title', (r) => r.title],
  ['Stage', (r) => stageOf(r.status).label],
  ['Date Applied', (r) => r.applied_at],
  ['Location', (r) => r.location],
  ['Job URL', (r) => r.url],
  ['Next Step', (r) => r.next_action],
  ['Next Step Due', (r) => r.next_action_at],
  ['Deadline', (r) => r.deadline],
  ['Notes', (r) => r.notes],
  ['Interview Rounds', (r) => r.interview_rounds],
  ['Outcome', (r) => r.outcome],
  ['Outcome Date', (r) => r.outcome_at],
  ['Outcome Notes', (r) => r.outcome_notes],
  ['Added', (r) => r.created_at],
  ['Updated', (r) => r.updated_at],
];

function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Spreadsheets run cells that start like a formula. A leading apostrophe keeps them as text.
  if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function formatDate(iso: string | null): string {
  return dayOf(iso) || (iso ?? '');
}

export async function queryApplicationRows(db: Database): Promise<ApplicationRow[]> {
  const rows = await db.query<{
    data: string;
    status: string;
    applied_at: string | null;
    deadline: string | null;
    category: string | null;
    eligibility: string | null;
    score: number | null;
    notes: string | null;
    next_action: string | null;
    next_action_at: string | null;
    outcome: string | null;
    outcome_at: string | null;
    interview_rounds: number;
    outcome_notes: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT p.data, a.status, a.applied_at, a.deadline,
            p.category, p.eligibility, p.score,
            a.notes, a.next_action, a.next_action_at,
            a.outcome, a.outcome_at, a.interview_rounds, a.outcome_notes,
            a.created_at, a.updated_at
     FROM applications a
     JOIN postings_cache p ON p.id = a.posting_id
     ORDER BY a.updated_at DESC`,
  );

  return rows.map((row) => {
    const posting = JSON.parse(row.data) as {
      company?: string;
      title?: string;
      location?: string;
      url?: string;
    };

    let verdict: string | null = null;
    if (row.eligibility) {
      try {
        const parsed = JSON.parse(row.eligibility) as { verdict?: string };
        verdict = parsed.verdict ?? null;
      } catch {
        verdict = null;
      }
    }

    return {
      company: posting.company ?? '',
      title: posting.title ?? '',
      status: row.status,
      applied_at: formatDate(row.applied_at),
      deadline: formatDate(row.deadline),
      location: posting.location ?? '',
      url: posting.url ?? '',
      category: row.category,
      eligibility_verdict: verdict,
      score: row.score,
      notes: row.notes,
      next_action: row.next_action,
      next_action_at: formatDate(row.next_action_at),
      outcome: row.outcome,
      outcome_at: formatDate(row.outcome_at),
      interview_rounds: row.interview_rounds,
      outcome_notes: row.outcome_notes,
      created_at: formatDate(row.created_at),
      updated_at: formatDate(row.updated_at),
    };
  });
}

/** The tracker as a spreadsheet. Import reads this same file back. */
export async function exportApplicationsCSV(db: Database): Promise<string> {
  // Jobs marked "Not interested" share the table but were never applications.
  const rows = (await queryApplicationRows(db)).filter((row) => row.status !== 'skipped' && row.status !== 'new');
  return [CSV_COLUMNS.map(([header]) => header).join(','),
    ...rows.map((row) => CSV_COLUMNS.map(([, value]) => escapeCSV(value(row))).join(','))].join('\n');
}
