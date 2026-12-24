import type { PipelineStatus } from '@/outcomes/types';
import { dayOf } from '@/lib/dates';

// Each stored status keeps its own label; colors follow the six tracker stages
// (Saved, Applied, Assessment, Interviewing, Offer, Closed).
export type StageTone = 'saved' | 'applied' | 'assess' | 'interview' | 'offer' | 'closed';
export interface StageMeta { value: PipelineStatus; label: string; tone: StageTone }

export const STAGES: readonly StageMeta[] = [
  { value: 'saved', label: 'Saved', tone: 'saved' },
  { value: 'applied', label: 'Applied', tone: 'applied' },
  { value: 'oa', label: 'Assessment', tone: 'assess' },
  { value: 'phone', label: 'Phone interview', tone: 'interview' },
  { value: 'onsite', label: 'Final interview', tone: 'interview' },
  { value: 'offer', label: 'Offer', tone: 'offer' },
  { value: 'rejected', label: 'Rejected', tone: 'closed' },
  { value: 'ghosted', label: 'No response', tone: 'closed' },
];

export const TONE_DOT: Record<StageTone, string> = {
  saved: 'rgba(var(--fg-rgb),.35)', applied: 'var(--st-applied)', assess: 'var(--st-assess)',
  interview: 'var(--st-interview)', offer: 'var(--st-offer)', closed: 'rgba(var(--fg-rgb),.22)',
};

/** The next date that matters for an application. A closing date only does until it's sent. */
export function nextDate(row: { status: string; next_action_at: string | null; deadline: string | null }): { at: string; kind: 'next' | 'deadline' } | null {
  if (row.status === 'rejected' || row.status === 'ghosted') return null;
  const next = dayOf(row.next_action_at), deadline = row.status === 'saved' ? dayOf(row.deadline) : '';
  if (!next && !deadline) return null;
  return deadline && (!next || deadline < next) ? { at: deadline, kind: 'deadline' } : { at: next, kind: 'next' };
}

/** A stage set by mistake and put right soon after never happened. */
const SLIP_MS = 10 * 60_000;
export function realSteps<T extends { status: string; at: string }>(events: readonly T[]): T[] {
  return events.filter((event, i) => { const next = events[i + 1]; const gap = next ? Date.parse(next.at) - Date.parse(event.at) : NaN; return !(gap >= 0 && gap < SLIP_MS); })
    .filter((event, i, kept) => event.status !== kept[i - 1]?.status);
}

/** What the next step and its date are called at each stage. */
export function stepWords(status: string): { date: string; step: string; card: string } {
  switch (status) {
    case 'oa': return { date: 'Assessment due', step: 'Finish the assessment', card: 'Assessment due' };
    case 'phone': case 'onsite': return { date: 'Interview date', step: 'Prepare for the interview', card: 'Interview' };
    case 'offer': return { date: 'Reply by', step: 'Decide on the offer', card: 'Answer the offer' };
    case 'saved': return { date: 'Remind me on', step: 'What happens next?', card: 'Look at this again' };
    default: return { date: 'Remind me on', step: 'Follow up', card: 'Follow up' };
  }
}

export function stageOf(status: string): StageMeta {
  return STAGES.find(stage => stage.value === status) ?? STAGES[0]!;
}

/** Stage dot as it reads on the inverted toast (neutral stages blend into the pill). */
export function toastDot(status: string): string {
  const tone = stageOf(status).tone;
  return tone === 'saved' || tone === 'closed' ? 'color-mix(in srgb, var(--bg) 45%, var(--fg))' : TONE_DOT[tone];
}

/** A stored due value ("2026-10-03" or a full ISO time) as a local date at noon. */
export function dueDate(value: string): Date {
  return new Date(`${dayOf(value)}T12:00:00`);
}

function days(value: string): number {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime();
  return Math.round((dueDate(value).getTime() - today) / 86400000);
}

export function shortDate(value: string): string {
  return dueDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** "In 2 days · Oct 3", "Tomorrow · Oct 2", "3 days ago · Sep 28". Hot when it's close or late. */
export function relativeDue(value: string): { label: string; rel: string; hot: boolean } {
  const d = days(value);
  const rel = d < -1 ? `${String(-d)} days ago` : d === -1 ? 'Yesterday' : d === 0 ? 'Today' : d === 1 ? 'Tomorrow'
    : d === 7 ? 'In 1 week' : d < 14 ? `In ${String(d)} days` : `In ${String(Math.round(d / 7))} weeks`;
  return { label: `${rel} · ${shortDate(value)}`, rel, hot: d <= 3 };
}
