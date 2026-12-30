/*
 * The text model, asked from the page. When it can't run (no workers, the files are
 * missing, an old browser), every call answers null and the match falls back to shared
 * words, which is less sharp but still reads every ask.
 */
export const DIM = 384;
export const MODEL_ID = 'minilm-l6-q8';
export type ModelState = 'off' | 'loading' | 'ready' | 'failed';

let worker: Worker | null = null;
let state: ModelState = 'off';
let next = 0;
const waiting = new Map<number, { done: (v: Float32Array[] | null) => void; count: number }>();
const listeners = new Set<(s: ModelState) => void>();
const set = (s: ModelState): void => { state = s; for (const l of listeners) l(s); };

export const modelState = (): ModelState => state;
export function onModelState(listener: (s: ModelState) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }

function start(): Worker | null {
  if (worker || state === 'failed') return worker;
  if (typeof Worker === 'undefined' || globalThis.process?.env?.VITEST) { set('failed'); return null; }
  try {
    worker = new Worker(new URL('./model.worker.ts', import.meta.url), { type: 'module' });
  } catch { set('failed'); return null; }
  set('loading');
  worker.onmessage = (event: MessageEvent<{ id: number; vectors?: Float32Array; error?: string }>) => {
    const job = waiting.get(event.data.id); waiting.delete(event.data.id);
    if (!job) return;
    if (!event.data.vectors) { console.warn('[nightjar] text model failed:', event.data.error); set('failed'); job.done(null); return; }
    if (state !== 'ready') set('ready');
    const v = event.data.vectors;
    job.done(Array.from({ length: job.count }, (_, i) => v.subarray(i * DIM, (i + 1) * DIM)));
  };
  worker.onerror = (e) => { console.warn('[nightjar] text model worker failed:', e.message); set('failed'); for (const job of waiting.values()) job.done(null); waiting.clear(); };
  return worker;
}

/** Unit vectors for each text, in order; null when the model can't run here. */
export function embed(texts: readonly string[]): Promise<Float32Array[] | null> {
  if (!texts.length) return Promise.resolve([]);
  const w = start();
  if (!w) return Promise.resolve(null);
  return new Promise((done) => { const id = ++next; waiting.set(id, { done, count: texts.length }); w.postMessage({ id, texts: [...texts] }); });
}
