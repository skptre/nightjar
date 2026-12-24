import { expect, it } from 'vitest';
import { previewGroups } from './PostingRow';

it('shows every part the posting states, and leaves out the rest', () => {
  expect(previewGroups({ responsibilities: ['Build tools'], looks_for: ['Python'], degrees: ['BS'], auth: 'citizen' }, [])).toEqual([
    { label: 'Who can apply', lines: ['BS'], note: { text: 'US citizens only', warn: true } },
    { label: 'Responsibilities', lines: ['Build tools'], quoted: true },
    { label: 'What they look for', lines: ['Python'], quoted: true },
  ]);
  expect(previewGroups({ responsibilities: ['Build tools'] }, []).map(g => g.label)).toEqual(['Responsibilities']);
  expect(previewGroups(null, [])).toEqual([]);
});

it('falls back to the description, still with who can apply', () => {
  expect(previewGroups({ auth: 'no_sponsorship' }, ['Work on engines.']).map(g => g.label)).toEqual(['Who can apply', 'From the description']);
});
