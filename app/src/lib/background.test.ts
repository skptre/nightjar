import { afterEach, expect, it, vi } from 'vitest';
import { holdBackgroundWork, whenCalm, yieldToUser } from './background';

afterEach(() => { vi.useRealTimers(); });

it('holds background work until the launch animation lets go', async () => {
  const release = holdBackgroundWork();
  let ran = false;
  const work = whenCalm().then(() => { ran = true; });
  await Promise.resolve();
  expect(ran).toBe(false);
  release();
  await work;
  expect(ran).toBe(true);
});

it('waits for a pause in input, but never longer than its cap', async () => {
  vi.useFakeTimers();
  const scroll = setInterval(() => window.dispatchEvent(new Event('scroll')), 50);
  window.dispatchEvent(new Event('scroll'));
  let done = false;
  void yieldToUser().then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(600);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(600);
  expect(done).toBe(true);
  clearInterval(scroll);
});
