/** The Word or LaTeX file a resume's PDF was made from. Every change on the page goes into it too. */
import { found, mirror, type Format } from './mirror';
import { TEX } from './tex';
import { keepSpaces, WORD } from './docx';
import { readEntry, replaceEntry } from './zip';

export type SourceKind = 'word' | 'latex';
export const KIND_NAMES: Record<SourceKind, string> = { word: 'Word', latex: 'LaTeX' };
export const ENDINGS: Record<SourceKind, string> = { word: 'docx', latex: 'tex' };
export const kindOf = (fileName: string): SourceKind | null => (/\.docx$/i.test(fileName) ? 'word' : /\.tex$/i.test(fileName) ? 'latex' : null);
type Line = { id: string; text: string };
const DOCUMENT = 'word/document.xml', FORMATS: Record<SourceKind, Format> = { word: WORD, latex: TEX };

async function open(kind: SourceKind, bytes: Uint8Array): Promise<string> {
  const text = kind === 'word' ? await readEntry(bytes, DOCUMENT) : bytes;
  if (!text) throw new Error('source');
  return new TextDecoder('utf-8', { fatal: true }).decode(text);
}
/** Whether this file is where the resume came from: nearly every line has to be in it. */
export async function belongs(kind: SourceKind, bytes: Uint8Array, lines: readonly Line[]): Promise<boolean> {
  const long = lines.filter((l) => l.text.length > 12);
  return long.length > 0 && found(await open(kind, bytes), FORMATS[kind], long) >= long.length * 0.7;
}
/** The file with these wordings in it, and the lines that have to be changed by hand. */
export async function writeSource(kind: SourceKind, bytes: Uint8Array, lines: readonly Line[], words: ReadonlyMap<string, string>): Promise<{ bytes: Uint8Array; missed: string[] }> {
  const { source, done, missed } = mirror(await open(kind, bytes), FORMATS[kind], lines, words);
  if (!done.length) return { bytes, missed };
  const text = new TextEncoder().encode(kind === 'word' ? keepSpaces(source) : source);
  return { bytes: kind === 'word' ? await replaceEntry(bytes, DOCUMENT, text) : text, missed };
}
