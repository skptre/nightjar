import { describe, expect, it } from 'vitest';
import { dayOf, isDay, isStoredDate, localDay } from './dates';

describe('calendar days', () => {
  it('accepts real days and rejects half-typed or impossible ones', () => {
    expect(isDay('2027-01-15')).toBe(true);
    for (const bad of ['0002-01-15', '0202-01-15', '2026-02-31', '2026-13-01', '', 'not-a-date', '2026-1-5']) expect(isDay(bad)).toBe(false);
  });
  it('reads a moment in the local timezone and leaves plain days alone', () => {
    const evening = new Date(2026, 11, 18, 23, 30);
    expect(dayOf(evening.toISOString())).toBe('2026-12-18');
    expect(localDay(evening)).toBe('2026-12-18');
    expect(dayOf('2026-12-18')).toBe('2026-12-18');
    // Midnight UTC is a moment like any other: the evening before in New York.
    expect(dayOf('2026-12-18T00:00:00.000Z')).toBe(localDay(new Date(Date.UTC(2026, 11, 18))));
    for (const bad of ['0007-03-01T00:00:00Z', '2026-02-31T12:00:00Z', '2026-12-18T25:00:00Z']) expect(dayOf(bad)).toBe('');
    expect(dayOf('0007-03-01')).toBe('');
    expect(dayOf('nonsense')).toBe('');
    expect(dayOf(null)).toBe('');
  });
  it('knows which stored values are dates', () => {
    expect(isStoredDate('2026-12-18')).toBe(true);
    expect(isStoredDate('2026-12-18T10:00:00.000Z')).toBe(true);
    for (const bad of ['not-a-date', '0007-01-01', '12/18/2026', '5', '0007-03-01T00:00:00Z', '2026-02-31T12:00:00Z', '2026-12-18Tnoon']) expect(isStoredDate(bad)).toBe(false);
  });
});
