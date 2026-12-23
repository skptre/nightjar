// Nightjar's own JSON export, read as the same table a CSV gives, so both go
// through one preview and one set of checks.

const COLUMNS: [header: string, key: string][] = [
  ['Company', 'company'], ['Job Title', 'title'], ['Stage', 'status'], ['Date Applied', 'applied_at'], ['Location', 'location'],
  ['Job URL', 'url'], ['Next Step', 'next_action'], ['Next Step Due', 'next_action_at'], ['Deadline', 'deadline'], ['Notes', 'notes'],
  ['Interview Rounds', 'interview_rounds'], ['Outcome', 'outcome'], ['Outcome Date', 'outcome_at'], ['Outcome Notes', 'outcome_notes'],
  ['Added', 'created_at'],
];

export function parseTrackerJson(text: string): string[][] {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('That file is damaged or isn’t really JSON.'); }
  const file = data as { format?: unknown; applications?: unknown } | null;
  if (file?.format === 'nightjar-workspace') throw new Error('That’s a full backup, not a tracker. Restore it in Settings, under Your data.');
  if (!Array.isArray(file?.applications)) throw new Error('Nightjar can read its own JSON export, but not this one. A CSV works from anywhere else.');
  const rows = file.applications.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
  return [COLUMNS.map(([header]) => header), ...rows.map((row) => COLUMNS.map(([, key]) => {
    const value = row[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  }))];
}
