/*
 * The model's vectors, kept so no text is worked out twice. Each is stored as 384 small
 * whole numbers (about half a kilobyte of text), which changes a closeness by less than
 * a hundredth.
 */
import type { Database } from '@/db/types';
import { DIM, MODEL_ID, embed } from './model';

/** A short, stable name for a text. */
export function textKey(text: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x85ebca6b); }
  return `${MODEL_ID}:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}
export function pack(v: Float32Array): string {
  const bytes = new Uint8Array(DIM);
  for (let i = 0; i < DIM; i++) bytes[i] = Math.max(-127, Math.min(127, Math.round(v[i]! * 127))) & 0xff;
  let s = ''; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s);
}
export function unpack(text: string): Float32Array | null {
  let s: string; try { s = atob(text); } catch { return null; }
  if (s.length !== DIM) return null;
  const v = new Float32Array(DIM); let n = 0;
  for (let i = 0; i < DIM; i++) { const x = s.charCodeAt(i); v[i] = (x > 127 ? x - 256 : x) / 127; n += v[i]! * v[i]!; }
  n = Math.sqrt(n) || 1; for (let i = 0; i < DIM; i++) v[i]! /= n;
  return v;
}

/** Vectors for these texts: from what was kept, the rest from the model (then kept). Null when the model can't run. */
/** New vectors waiting to be kept, written together: some databases save the whole file on every write. */
export interface Unsaved { vectors: [string, Float32Array][]; asks: [string, string, string][] }
export const unsaved = (): Unsaved => ({ vectors: [], asks: [] });
export async function keep(db: Database, pending: Unsaved): Promise<void> {
  if (!pending.vectors.length && !pending.asks.length) return;
  const { vectors, asks } = pending;
  pending.vectors = []; pending.asks = [];
  await db.transaction(async (tx) => {
    for (const [text, v] of vectors) await tx.run('INSERT OR REPLACE INTO match_vectors (key, vector) VALUES (?, ?)', [textKey(text), pack(v)]);
    for (const row of asks) await tx.run('INSERT OR REPLACE INTO match_asks (posting_id, source, asks) VALUES (?, ?, ?)', row);
  });
}

export async function vectorsFor(db: Database | null, texts: readonly string[], memory: Map<string, Float32Array>, pending?: Unsaved): Promise<Map<string, Float32Array> | null> {
  const want = [...new Set(texts)].filter((t) => !memory.has(t));
  if (want.length && db) {
    const keys = want.map(textKey), byKey = new Map(want.map((t, i) => [keys[i]!, t]));
    // The desktop database takes at most 256 values a query.
    for (let i = 0; i < keys.length; i += 200) {
      const part = keys.slice(i, i + 200);
      const rows = await db.query<{ key: string; vector: string }>(`SELECT key, vector FROM match_vectors WHERE key IN (${part.map(() => '?').join(',')})`, part);
      for (const r of rows) { const v = unpack(r.vector); if (v) memory.set(byKey.get(r.key)!, v); }
    }
  }
  const missing = want.filter((t) => !memory.has(t));
  if (missing.length) {
    const made = await embed(missing);
    if (!made) return null;
    missing.forEach((t, i) => memory.set(t, made[i]!));
    if (pending) for (let i = 0; i < missing.length; i++) pending.vectors.push([missing[i]!, made[i]!]);
    else if (db) await keep(db, { vectors: missing.map((t, i) => [t, made[i]!]), asks: [] });
  }
  return memory;
}
