import { expect, it } from 'vitest';
import { bySize } from './batch';

it('gives each text its own vector back, whatever order it was worked in', async () => {
  const texts = ['a much longer text here', 'b', 'ccc', 'dd', 'a longer one'];
  // A stand-in model: each vector is the text's length and first letter code.
  const run = async (batch: string[]): Promise<Float32Array> => Float32Array.from(batch.flatMap((t) => [t.length, t.charCodeAt(0)]));
  const out = await bySize(texts, 2, run, 2);
  texts.forEach((t, i) => { expect(out[i * 2]).toBe(t.length); expect(out[i * 2 + 1]).toBe(t.charCodeAt(0)); });
});
