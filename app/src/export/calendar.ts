import type { Database } from '@/db/types';
import { dayOf, localDay } from '@/lib/dates';
import { stepWords } from '@/views/Pipeline/stages';

export interface CalendarEntry { uid: string; day: string; title: string; notes: string; url: string }

const escape = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** Calendar files allow 75 bytes a line; longer ones continue on the next, after a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = '', size = 0;
  for (const char of line) {
    const bytes = new TextEncoder().encode(char).length;
    if (size + bytes > 74) { out.push(part); part = ''; size = 0; }
    part += char; size += bytes;
  }
  return [...out, part].join('\r\n ');
}
const compact = (day: string): string => day.replace(/-/g, '');
const dayAfter = (day: string): string => { const [y, m, d] = day.split('-').map(Number); return localDay(new Date(y!, m! - 1, d! + 1, 12)); };

/** All-day events, each with a reminder at nine that morning. The same date keeps its id, so adding the file again updates it. */
export function calendarFile(entries: readonly CalendarEntry[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nightjar//Applications//EN', 'CALSCALE:GREGORIAN',
    ...entries.flatMap((entry) => ['BEGIN:VEVENT', `UID:${escape(entry.uid)}`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(entry.day)}`, `DTEND;VALUE=DATE:${compact(dayAfter(entry.day))}`, `SUMMARY:${escape(entry.title)}`,
      ...(entry.notes ? [`DESCRIPTION:${escape(entry.notes)}`] : []), ...(/^https?:\/\/\S+$/.test(entry.url) ? [`URL:${entry.url}`] : []), 'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escape(entry.title)}`, 'TRIGGER:PT9H', 'END:VALARM', 'END:VEVENT']),
    'END:VCALENDAR'];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Every date in the tracker from today on: closing dates while a job is only saved, and whatever comes next. */
export async function calendarEntries(db: Database, today = localDay()): Promise<CalendarEntry[]> {
  const rows = await db.query<{ posting_id: string; status: string; next_action: string | null; next_action_at: string | null; deadline: string | null; data: string }>(
    `SELECT a.posting_id, a.status, a.next_action, a.next_action_at, a.deadline, p.data FROM applications a
     INNER JOIN postings_cache p ON p.id = a.posting_id WHERE a.status NOT IN ('new', 'skipped', 'rejected', 'ghosted')`);
  return rows.flatMap((row) => {
    let job: { company?: string; title?: string; url?: string };
    try { job = JSON.parse(row.data) as typeof job; } catch { return []; }
    const entry = (kind: string, value: string | null, what: string): CalendarEntry[] => {
      const day = dayOf(value);
      return day && day >= today ? [{ uid: `${row.posting_id}-${kind}@nightjar`, day, title: `${what}: ${job.company ?? ''}`, notes: job.title ?? '', url: job.url ?? '' }] : [];
    };
    return [...(row.status === 'saved' ? entry('deadline', row.deadline, 'Last day to apply') : []),
      ...entry('next', row.next_action_at, row.next_action?.trim() || stepWords(row.status).card)];
  }).sort((a, b) => a.day.localeCompare(b.day));
}
