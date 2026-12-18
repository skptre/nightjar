/** Let input and paint run between bounded chunks of background work. */
export function yieldToUI(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/** Yield during CPU work too; a fixed row count can hide very long postings. */
export function createUIYield(): () => Promise<void> {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < 8) return;
    await yieldToUI();
    started = performance.now();
  };
}

let held: { promise: Promise<void>; release: () => void } | null = null;
/** Keep heavy background work off the main thread while something is animating. Returns the release. */
export function holdBackgroundWork(): () => void {
  let release = (): void => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  const hold = { promise, release };
  held?.release();
  held = hold;
  return () => { release(); if (held === hold) held = null; };
}
/** Resolves once nothing is holding background work back. */
export async function whenCalm(): Promise<void> {
  while (held) await held.promise;
}

const QUIET_MS = 250;
const MAX_WAIT_MS = 1000;
let lastInput = -Infinity;
if (typeof window !== 'undefined') {
  const touched = (): void => { lastInput = performance.now(); };
  for (const type of ['wheel', 'scroll', 'pointerdown', 'pointermove', 'keydown']) {
    window.addEventListener(type, touched, { capture: true, passive: true });
  }
}
/**
 * Between batches of background work: let the screen paint, and wait for a pause
 * if the user is scrolling, typing or pointing. Capped, so work always advances.
 */
export async function yieldToUser(): Promise<void> {
  await yieldToUI();
  const deadline = performance.now() + MAX_WAIT_MS;
  for (let now = performance.now(); now - lastInput < QUIET_MS && now < deadline; now = performance.now()) {
    await new Promise(resolve => setTimeout(resolve, 60));
  }
}
