import { expect, it } from 'vitest';
import { nextJob, upNext } from './next';

it('takes the open jobs after this one, in list order', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c', closed_at: '2026-12-01' }, { id: 'd', closed_at: null }, { id: 'e' }];
  expect(upNext(rows, 'b')).toEqual(['d', 'e']);
  expect(upNext(rows, 'e')).toEqual([]);
  expect(upNext(rows, 'gone')).toEqual([]);
  expect(upNext(rows, 'a', 2)).toEqual(['b', 'd']);
});

it('skips jobs already tailored for this resume', () => {
  expect(nextJob(['b', 'c', 'd'], new Set(['b']))).toEqual({ id: 'c', rest: ['d'] });
  expect(nextJob(['b'], new Set(['b']))).toBeNull();
  expect(nextJob([], new Set())).toBeNull();
});
