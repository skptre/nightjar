import { expect, it } from 'vitest';
import { wingPath } from './wing-morph';

it('flaps from the resting mark and back to it', () => {
  expect(wingPath(0)).toMatch(/^M3\.00 17\.50C/);
  expect(wingPath(1)).toBe(wingPath(0));
  expect(wingPath(0.5)).not.toBe(wingPath(0));
  // Before the start and after the end it simply rests.
  expect(wingPath(-1)).toBe(wingPath(0));
  expect(wingPath(2)).toBe(wingPath(1));
});

it('draws a valid path between sampled frames', () => {
  for (let p = 0; p <= 1; p += 0.013) {
    const path = wingPath(p);
    expect(path.match(/C/g)).toHaveLength(8);
    expect(path).not.toContain('NaN');
  }
});
