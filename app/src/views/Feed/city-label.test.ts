import { expect, it } from 'vitest';
import { cityLabel, type PostingRowData } from './PostingRow';

const label = (locations: string[], mode?: 'onsite' | 'hybrid' | 'remote'): string =>
  cityLabel({ locations, location: '', highlights: mode ? { mode } : null } as unknown as PostingRowData);

it('adds the work mode after the place, and stands alone when there is no place', () => {
  expect(label(['Austin, TX'], 'hybrid')).toBe('Austin, TX · Hybrid');
  expect(label(['Austin, TX'])).toBe('Austin, TX');
  expect(label([], 'onsite')).toBe('On-site');
  expect(label(['Remote in USA'], 'remote')).toBe('Remote');
  expect(label([])).toBe('Not listed');
});
