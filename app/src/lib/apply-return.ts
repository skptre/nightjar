import { useSyncExternalStore } from 'react';

// Opening an employer's page isn't applying. When the user comes back, Nightjar
// asks once, and records nothing unless they say so.

export interface AppliedMaybe { id: string; title: string; company: string; at: number }
const KEY = 'nightjar_apply_opened';
/** Back sooner than this, and they only glanced at the page. */
const GLANCE_MS = 12_000;
/** Older than this, and asking would only confuse. */
const FORGET_MS = 3 * 86400000;

let asking: AppliedMaybe[] = [];
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((listener) => listener());

function read(): AppliedMaybe[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is AppliedMaybe => {
      const job = item as AppliedMaybe | null;
      return typeof job?.id === 'string' && typeof job.title === 'string' && typeof job.company === 'string' && typeof job.at === 'number';
    }) : [];
  } catch { return []; }
}
function write(jobs: AppliedMaybe[]): void {
  try { if (jobs.length) localStorage.setItem(KEY, JSON.stringify(jobs.slice(-10))); else localStorage.removeItem(KEY); } catch { /* then it isn't asked */ }
}

/** The employer's page was opened to apply. */
export function noteApplyOpened(job: { id: string; title: string; company: string }, now = Date.now()): void {
  asking = asking.filter((item) => item.id !== job.id);
  write([...read().filter((item) => item.id !== job.id), { id: job.id, title: job.title, company: job.company, at: now }]);
  emit();
}

/** The user is looking at Nightjar again: take what there is to ask about, so each is asked once. */
export function noteReturn(now = Date.now()): void {
  const jobs = read();
  const ready = jobs.filter((job) => now - job.at >= GLANCE_MS);
  if (!ready.length) return;
  write(jobs.filter((job) => now - job.at < GLANCE_MS));
  const fresh = ready.filter((job) => now - job.at < FORGET_MS);
  asking = [...asking.filter((job) => !fresh.some((other) => other.id === job.id)), ...fresh];
  emit();
}

export function answered(id: string): void {
  asking = asking.filter((job) => job.id !== id);
  write(read().filter((job) => job.id !== id));
  emit();
}
export function useApplyQuestions(): AppliedMaybe[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => asking);
}
export function resetApplyReturn(): void { asking = []; emit(); }
