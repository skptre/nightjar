import type { DescBlock } from './format';

// A highlight is always a shortened piece of the employer's own text, so its
// words appear in the posting in the same order. This finds the full sentence.

export interface Evidence { block: number; /** Which bullet, when the block is a list. */ item: number | null; start: number; end: number }

const WORD = /[\p{L}\p{N}+#]+/gu;
const wordsIn = (text: string): string[] => text.toLowerCase().match(WORD) ?? [];
/** Below this share of shared words it could be a different sentence, so nothing is marked. */
const ENOUGH = 0.8;

/** The share of `wanted` found in `text`, in order. */
function overlap(wanted: string[], text: string[]): number {
  if (!wanted.length || !text.length) return 0;
  let row = new Array<number>(text.length + 1).fill(0);
  for (const word of wanted) {
    const next = [0];
    for (let i = 0; i < text.length; i++) next.push(word === text[i] ? row[i]! + 1 : Math.max(row[i + 1]!, next[i]!));
    row = next;
  }
  return row.at(-1)! / wanted.length;
}

function sentences(text: string): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (const match of text.matchAll(/(?<!\b[A-Z]|e\.g|i\.e|etc|vs)[.!?](?=\s+\S)/g)) { out.push([from, match.index + 1]); from = match.index + 1; }
  out.push([from, text.length]);
  return out.map(([a, b]) => [a + (/^\s*/.exec(text.slice(a, b))?.[0].length ?? 0), b]);
}

export function findEvidence(blocks: readonly DescBlock[], quote: string): Evidence | null {
  const wanted = wordsIn(quote);
  if (wanted.length < 2) return null;
  let best: { at: Evidence; text: string; score: number } | null = null;
  const consider = (text: string, block: number, item: number | null): void => {
    const score = overlap(wanted, wordsIn(text));
    // The same line can appear twice; the shorter text holding all of it is the source.
    if (score >= ENOUGH && (!best || score > best.score || (score === best.score && text.length < best.text.length))) best = { at: { block, item, start: 0, end: text.length }, text, score };
  };
  blocks.forEach((block, index) => {
    if (block.kind === 'heading') return;
    if (block.kind === 'list') (block.items ?? []).forEach((text, item) => consider(text, index, item));
    else consider(block.text ?? '', index, null);
  });
  if (!best) return null;
  const found: { at: Evidence; text: string; score: number } = best;
  const parts = sentences(found.text).map(([start, end]) => ({ start, end, score: overlap(wanted, wordsIn(found.text.slice(start, end))) }));
  const top = parts.sort((a, b) => b.score - a.score || (a.end - a.start) - (b.end - b.start))[0]!;
  return top.score >= ENOUGH ? { ...found.at, start: top.start, end: top.end } : found.at;
}
