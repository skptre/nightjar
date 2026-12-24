import { useSyncExternalStore } from 'react';
import { isTauri } from '@/lib/platform';
import { saveLocalValue } from '@/lib/storage';

// The whole window scales, the way a browser's zoom does, so nothing is left small.
const KEY = 'nightjar_text_size';
const EVENT = 'nightjar:text-size';
export const TEXT_SIZES = [90, 100, 110, 125, 140] as const;
export function textSize(): number {
  const value = Number(localStorage.getItem(KEY));
  return (TEXT_SIZES as readonly number[]).includes(value) ? value : 100;
}
export async function applyTextSize(): Promise<void> {
  if (!isTauri()) return;
  try { await (await import('@tauri-apps/api/webview')).getCurrentWebview().setZoom(textSize() / 100); } catch { /* stays at the usual size */ }
}
export function setTextSize(size: number): void {
  saveLocalValue(KEY, String(size));
  void applyTextSize();
  window.dispatchEvent(new Event(EVENT));
}
export function stepTextSize(by: 1 | -1): void {
  const at = (TEXT_SIZES as readonly number[]).indexOf(textSize());
  setTextSize(TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, at + by))]!);
}
export function useTextSize(): number {
  return useSyncExternalStore((listener) => { window.addEventListener(EVENT, listener); return () => window.removeEventListener(EVENT, listener); }, textSize);
}
