import { describe, expect, it } from 'vitest';
import type { JobFit } from './engine';
import { worthAsking } from './worth';

const lines = [{ text: 'Built a maze robot', where: 'work' as const }, { text: 'Served customers', where: 'work' as const }];
const fit = (score: number, line: number, level: 'partly' | 'shown'): JobFit => ({ score, counted: 4, asked: score, background: 50, sharp: true, described: true,
  asks: [{ ask: { text: 'Robotics experience', kind: 'must' }, credit: 0.5, level, line, via: 'meaning' }] });

describe('worthAsking', () => {
  it('weighs lines that best-fit jobs lean on only partly', () => {
    const fits = new Map(Array.from({ length: 25 }, (_, i) => [`j${String(i)}`, fit(80 - i, i % 5 === 0 ? 1 : 0, i % 7 === 0 ? 'shown' : 'partly')]));
    const w = worthAsking(fits, lines);
    expect(w.get('Built a maze robot')!).toBeGreaterThan(w.get('Served customers')!);
  });
  it('says nothing before enough jobs are scored', () => {
    expect(worthAsking(new Map([['a', fit(80, 0, 'partly')]]), lines).size).toBe(0);
  });
});
