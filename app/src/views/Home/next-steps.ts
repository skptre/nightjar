import { dayOf } from '@/lib/dates';
import { dueDate, relativeDue, stepWords } from '@/views/Pipeline/stages';

export interface TrackedJob {
  id: string; company: string; title: string; status: string;
  next: string | null; nextAt: string | null; deadline: string | null;
  /** When the user last touched it. */
  updated: string; closed: boolean; closedAt?: string | null;
}
export interface NextStep { key: string; when: string; hot: boolean; what: string; title: string | null; company: string | null; to: string;
  /** Can be put off: the application, and the date it had. */
  later?: { id: string; was: string | null }; }

const DAY = 86400000;
const AHEAD_DAYS = 7;
/** A closing date nobody met stops being news after this; a step the user wrote down never does. */
const STALE_DEADLINE_DAYS = 7;
const CLOSED_NEWS_DAYS = 14;
const OPEN_STAGES = new Set(['saved', 'applied', 'oa', 'phone', 'onsite', 'offer']);
const link = (id: string): string => `/applications?job=${encodeURIComponent(id)}`;

/**
 * What the tracker needs from the user this week, most urgent first: dates coming up
 * or missed, then stages that run on a clock but have no date yet, then saved jobs
 * left waiting. Nothing here is a guess about the company.
 */
export function nextSteps(jobs: TrackedJob[], now = new Date()): NextStep[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime();
  const daysTo = (value: string): number => Math.round((dueDate(value).getTime() - today) / DAY);
  const dated: { at: string; step: NextStep }[] = [];
  const undated: NextStep[] = [];
  const closed: NextStep[] = [];
  const waiting: TrackedJob[] = [];
  for (const job of jobs) {
    if (!OPEN_STAGES.has(job.status)) continue;
    if (job.status === 'saved' && job.closed) {
      // Gone before it was applied to: worth knowing once, for a while.
      if (now.getTime() - Date.parse(job.closedAt ?? '') < CLOSED_NEWS_DAYS * DAY) closed.push({ key: job.id, when: 'Posting closed', hot: false, title: job.title, company: job.company, to: link(job.id), what: 'No longer taking applications' });
      continue;
    }
    // A deadline is for applying, so it only matters until then.
    const deadline = job.status === 'saved' && dayOf(job.deadline) && daysTo(job.deadline!) >= -STALE_DEADLINE_DAYS ? job.deadline! : null;
    const next = dayOf(job.nextAt) ? job.nextAt! : null;
    const due = [next, deadline].filter((at): at is string => at !== null).sort()[0];
    if (due && daysTo(due) <= AHEAD_DAYS) {
      const { label, hot } = relativeDue(due);
      dated.push({ at: due, step: { key: job.id, when: label, hot, title: job.title, company: job.company, to: link(job.id), ...(due === next ? { later: { id: job.id, was: job.nextAt } } : {}),
        what: due === next ? job.next || stepWords(job.status).card : 'Apply before it closes' } });
    } else if (!due && (job.status === 'oa' || job.status === 'phone' || job.status === 'onsite')) {
      undated.push({ key: job.id, when: 'No date yet', hot: false, title: job.title, company: job.company, to: link(job.id),
        what: job.status === 'oa' ? 'Add when your assessment is due' : 'Add your interview date' });
    } else if (!due && job.status === 'saved' && !job.closed && now.getTime() - Date.parse(job.updated) > 5 * DAY) waiting.push(job);
  }
  dated.sort((a, b) => a.at.localeCompare(b.at));
  const steps = [...dated.map((item) => item.step), ...undated, ...closed];
  if (waiting.length === 1) steps.push({ key: 'waiting', when: 'Saved a while ago', hot: false, what: 'Apply, or let it go', title: waiting[0]!.title, company: waiting[0]!.company, to: link(waiting[0]!.id), later: { id: waiting[0]!.id, was: null } });
  else if (waiting.length) steps.push({ key: 'waiting', when: 'Saved a while ago', hot: false, what: `${String(waiting.length)} roles still waiting for you to apply`, title: null, company: null, to: '/applications?view=saved' });
  return steps;
}

export interface StageCount { label: string; count: number; to: string }
/** The tracker at a glance, in the order an application moves. */
export function stageCounts(jobs: TrackedJob[]): StageCount[] {
  const count = (...statuses: string[]): number => jobs.filter((job) => statuses.includes(job.status)).length;
  return [
    { label: 'Saved', count: count('saved'), to: '/applications?view=saved' },
    { label: 'Applied', count: count('applied'), to: '/applications?view=active' },
    { label: 'Assessment', count: count('oa'), to: '/applications?view=active' },
    { label: 'Interviewing', count: count('phone', 'onsite'), to: '/applications?view=active' },
    { label: 'Offers', count: count('offer'), to: '/applications?view=offer' },
  ];
}
