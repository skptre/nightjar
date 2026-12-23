import { useSyncExternalStore } from 'react';
import { companyKey } from '@/lib/company-key';
import type { FileRef } from '@/sync/feed-sync';
import bundled from './index.json';

/*
 * Company logos. A reviewed set ships inside the app (public/logos, listed in
 * index.json by company key), so they show at once and offline. The feed publishes
 * the same set, and logos added since this version was built are fetched from there
 * and kept locally. The app never asks anyone else for a picture.
 */

const SHIPPED: Record<string, string> = bundled;
const STORE_KEY = 'nightjar_logos';
const INDEX_KEY = 'nightjar_logos_index';
const MAX_STORED = 300;
const MAX_PER_SYNC = 60;
const NAME = /^[a-f0-9]{16}$/;

/** Company key → [file name, data URL]. */
type Stored = Record<string, [string, string]>;

function readStored(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Stored;
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => Array.isArray(v) && NAME.test(v[0]) && v[1].startsWith('data:image/webp;base64,')));
  } catch { return {}; }
}

let stored: Stored | null = null;
const listeners = new Set<() => void>();
const current = (): Stored => (stored ??= readStored());
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

// Boards name themselves "Acme Inc.", "Acme University Recruiting" or "Internships at Acme".
const LEAD = /^(?:the|careers at|internships at|co ops at|jobs at) /;
const TAIL = / (?:inc|incorporated|llc|ltd|limited|corp|corporation|company|co|plc|careers?(?: page)?|internships?|(?:university|campus|early careers?) recruit(?:ing|ment)|early careers?)$/;

/** The key a company's logo is filed under, trying the exact name before a plainer one. */
export function logoKey(name: string, has: (key: string) => boolean): string | null {
  let key = companyKey(name);
  for (let i = 0; i < 4 && key; i++) {
    if (has(key)) return key;
    const plainer = TAIL.test(key) ? key.replace(TAIL, '') : key.replace(LEAD, '');
    if (plainer === key) break;
    key = plainer;
  }
  return null;
}

const found = new Map<string, string | null>();
export function logoFor(name: string): string | null {
  let url = found.get(name);
  if (url === undefined) {
    const extra = current();
    const key = logoKey(name, (k) => Object.hasOwn(extra, k) || Object.hasOwn(SHIPPED, k));
    url = key === null ? null : extra[key]?.[1] ?? `/logos/${SHIPPED[key]!}.webp`;
    found.set(name, url);
  }
  return url;
}

export function useLogo(name: string): string | null {
  return useSyncExternalStore(subscribe, () => logoFor(name));
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  // Hashed as a typed array: Node 20's crypto turns down a bare buffer from another realm, as in the tests.
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function dataUrl(bytes: ArrayBuffer): string {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return `data:image/webp;base64,${btoa(text)}`;
}

/** Fetch logos the app didn't ship with, for companies this person can actually see. */
export async function refreshLogos(baseUrl: string, ref: FileRef | undefined, companies: () => Promise<string[]>,
  load: <T>(baseUrl: string, ref: FileRef) => Promise<T>): Promise<number> {
  if (!ref) return 0;
  let last: string | null = null;
  try { last = localStorage.getItem(INDEX_KEY); } catch { return 0; }
  const names = await companies();
  // The same index and the same companies as last time: nothing new to fetch.
  const mark = `${ref.sha256}:${String(names.length)}:${String(names.reduce((n, name) => n + name.length, 0))}`;
  if (last === mark) return 0;

  const index = await load<Record<string, unknown>>(baseUrl, ref);
  const has = (key: string): boolean => typeof index[key] === 'string' && NAME.test(index[key]);
  const next: Stored = { ...current() };
  // An app update may have brought these along.
  for (const [key, [file]] of Object.entries(next)) if (SHIPPED[key] === file) delete next[key];
  const wanted = new Map<string, string>();
  for (const name of names) {
    const key = logoKey(name, has);
    if (key && index[key] !== SHIPPED[key] && index[key] !== next[key]?.[0]) wanted.set(key, index[key] as string);
  }
  const batch = [...wanted].slice(0, MAX_PER_SYNC);
  let failed = false;
  await Promise.all(batch.map(async ([key, file]) => {
    try {
      const response = await fetch(`${baseUrl}/logos/${file}.webp`);
      if (!response.ok) { failed = true; return; }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > 40_000 || !(await sha256(bytes)).startsWith(file)) return;
      next[key] = [file, dataUrl(bytes)];
    } catch { failed = true; }
  }));
  const kept = Object.fromEntries(Object.entries(next).slice(-MAX_STORED));
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(kept));
    if (!failed && wanted.size <= batch.length) localStorage.setItem(INDEX_KEY, mark);
  } catch { return 0; }
  stored = kept;
  found.clear();
  for (const listener of listeners) listener();
  return batch.length;
}

/** Forget what was read from storage (after "Clear local data", and in tests). */
export function resetLogos(): void { stored = null; found.clear(); }
