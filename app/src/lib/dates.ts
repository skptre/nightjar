// Two kinds of value live in the same date columns: calendar days typed by the
// user ("2026-12-18") and moments recorded by the app (full ISO times, in UTC).
// A moment has to be read in the user's own timezone, or an evening in New York
// shows up as tomorrow.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** A real calendar day in a year someone could mean. Rejects "0007-03-01" and "2026-02-31". */
export function isDay(value: string): boolean {
  const match = DAY.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  const date = new Date(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day;
}

/** The user's own calendar day for a moment. */
export function localDay(date: Date = new Date()): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// "2026-12-18T14:30:00.000Z", with or without seconds and a time zone.
const MOMENT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/**
 * A full timestamp on a day that exists. Date.parse alone reads February 31 as
 * March 3, and the year 7 as a real year.
 */
export function isMoment(value: string): boolean {
  const match = MOMENT.exec(value);
  return Boolean(match) && isDay(match![1]!) && Number.isFinite(Date.parse(value));
}

/**
 * Any stored date value as a local calendar day, or '' when it isn't a date.
 * A moment is always read in the user's timezone, midnight UTC included: files
 * from other tools that mean a plain day are turned into one as they come in.
 */
export function dayOf(value: string | null | undefined): string {
  if (!value) return '';
  if (isDay(value)) return value;
  return isMoment(value) ? localDay(new Date(value)) : '';
}

/** Whether a stored value reads as a date: a real day, or a full timestamp. */
export function isStoredDate(value: string): boolean {
  return isDay(value) || isMoment(value);
}

/** "just now", "20 minutes ago", "3 hours ago", "2 days ago", then the date. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(then)) return '';
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  const say = (n: number, unit: string): string => `${String(n)} ${unit}${n === 1 ? '' : 's'} ago`;
  if (minutes < 2) return 'just now';
  if (minutes < 60) return say(minutes, 'minute');
  if (minutes < 60 * 24) return say(Math.floor(minutes / 60), 'hour');
  const days = Math.floor(minutes / 1440);
  return days < 14 ? say(days, 'day') : new Date(then).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Easy days to put something off to. */
export function laterChoices(today = new Date()): [label: string, day: string][] {
  const after = (days: number): string => localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, 12));
  return [['Tomorrow', after(1)], ['In 3 days', after(3)], ['Next week', after(7)]];
}
