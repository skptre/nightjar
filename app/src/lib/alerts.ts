import { useSyncExternalStore } from 'react';
import { requestNotificationPermission } from '@/sync/notifications';

// One switch for every desktop notification Nightjar sends.
const KEY = 'nightjar_watch_alerts';
const EVENT = 'nightjar:alerts';
export const alertsOn = (): boolean => localStorage.getItem(KEY) === 'true';
export function useAlertsOn(): boolean {
  return useSyncExternalStore((listener) => { window.addEventListener(EVENT, listener); return () => window.removeEventListener(EVENT, listener); }, alertsOn);
}
export function setAlerts(on: boolean): void { localStorage.setItem(KEY, String(on)); window.dispatchEvent(new Event(EVENT)); }

/** Asks the system for permission if it's needed, then turns alerts on. Says what stopped it otherwise. */
export async function turnOnAlerts(): Promise<string | null> {
  if (alertsOn()) return null;
  try {
    if (await requestNotificationPermission() !== 'granted') return 'Notifications are blocked. Allow them in your system settings.';
    setAlerts(true);
    return null;
  } catch { return 'Notifications are unavailable here. Updates still appear on Home.'; }
}
