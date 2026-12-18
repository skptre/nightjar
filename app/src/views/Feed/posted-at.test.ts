import { describe, expect, it } from 'vitest';
import { postedAt } from './PostingRow';

describe('postedAt', () => {
  const found = '2026-12-18T12:00:00Z';
  it('uses the date the company posted', () => {
    expect(postedAt({ posted_at: '2026-11-06T10:00:00-05:00', first_seen_at: found })).toBe('2026-11-06T15:00:00.000Z');
  });
  it('falls back to when the job was found', () => {
    expect(postedAt({ posted_at: null, first_seen_at: found })).toBe(found);
    expect(postedAt({ posted_at: 'not a date', first_seen_at: found })).toBe(found);
    expect(postedAt({ posted_at: '2999-01-01T00:00:00Z', first_seen_at: found })).toBe(found);
  });
});
