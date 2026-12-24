import { expect, it } from 'vitest';
import { formatDescription } from './format';
import { findEvidence } from './evidence';

const quoteIn = (text: string, quote: string): string | null => {
  const blocks = formatDescription(text), at = findEvidence(blocks, quote);
  if (!at) return null;
  const block = blocks[at.block]!;
  return (at.item === null ? block.text! : block.items![at.item]!).slice(at.start, at.end);
};
it('finds the employer’s sentence a highlight was cut from', () => {
  expect(quoteIn('About us.\n\nYou will build tools for our labs. You will also write tests for every release.', 'Write tests for every release')).toContain('write tests for every release');
  expect(quoteIn('Requirements\n\n- Strong Python skills are required\n- Working knowledge of Docker and Kubernetes', 'Docker and Kubernetes')).toContain('Docker and Kubernetes');
});
it('marks nothing rather than the wrong line', () => {
  expect(quoteIn('We sell shoes. Come and work with us.', 'Design rocket engines for flight')).toBeNull();
});
