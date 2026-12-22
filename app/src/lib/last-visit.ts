import { useSyncExternalStore } from 'react';

// When the user last had Nightjar in front of them, so Home can show what
// arrived in between. It moves only while the window is visible: hours spent
// closed, hidden or asleep all count as being away.

const KEY = 'nightjar_last_visit';
const AWAY_MS = 20 * 60_000;
const listeners = new Set<() => void>();
let awaySince: string | null = null;
let started = false;

function read(): number {
  try { return Date.parse(localStorage.getItem(KEY) ?? ''); } catch { return NaN; }
}

/** Note that the user is here. After a real absence, remember when it began. */
export function noteVisit(now = Date.now()): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  const last = read();
  if (Number.isFinite(last) && now - last > AWAY_MS) {
    awaySince = new Date(last).toISOString();
    listeners.forEach((listener) => listener());
  }
  try { localStorage.setItem(KEY, new Date(now).toISOString()); } catch { /* storage can be unavailable */ }
}

/** Keep the visit current while the window is in front. */
export function trackVisits(): () => void {
  if (started) return () => undefined;
  started = true;
  noteVisit();
  const note = (): void => noteVisit();
  const timer = setInterval(note, 60_000);
  document.addEventListener('visibilitychange', note);
  window.addEventListener('focus', note);
  return () => {
    started = false;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', note);
    window.removeEventListener('focus', note);
  };
}

/** When the user left before this visit, or null when they haven't been away. */
export function useAwaySince(): string | null {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => awaySince);
}

export function resetVisits(): void { awaySince = null; started = false; }
