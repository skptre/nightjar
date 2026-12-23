/**
 * Let input and paint run between bounded chunks of background work. A message,
 * not a timer: timers wait at least 4 ms each, and a full second each while the
 * window is out of sight.
 */
export function yieldToUI(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise(resolve => setTimeout(resolve, 0));
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}

/**
 * Yield during CPU work too; a fixed row count can hide very long postings.
 * Work nobody is waiting for passes `background`, and steps aside after every
 * slice for as long as the user is moving, scrolling or typing.
 */
export function createUIYield(background = false): () => Promise<void> {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < (background ? 5 : 8)) return;
    if (background) await yieldToUser(ACTIVE_WAIT_MS); else await yieldToUI();
    started = performance.now();
  };
}

const holds = new Set<Promise<void>>();
/** Keep heavy background work off the main thread while something the user is watching runs. Returns the release. */
export function holdBackgroundWork(): () => void {
  let release = (): void => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  holds.add(hold);
  return () => { holds.delete(hold); release(); };
}
/** Resolves once nothing is holding background work back. */
export async function whenCalm(): Promise<void> {
  while (holds.size) await Promise.all(holds);
}

const QUIET_MS = 250;
const MAX_WAIT_MS = 1000;
const ACTIVE_WAIT_MS = 120;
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
export async function yieldToUser(maxWait = MAX_WAIT_MS): Promise<void> {
  await yieldToUI();
  await whenCalm();
  const deadline = performance.now() + maxWait;
  for (let now = performance.now(); now - lastInput < QUIET_MS && now < deadline; now = performance.now()) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}
