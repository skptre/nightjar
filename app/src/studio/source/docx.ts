/** Reads the words of a Word file from its XML, run by run, so each keeps its own look. */
import type { Format, Glyph } from './mirror';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function read(xml: string): Glyph[] {
  const out: Glyph[] = [];
  // Words struck out in tracked changes are `w:delText`, so they are never read. Field codes are `w:instrText`.
  // Word writes text boxes twice, the second time for old versions. Only the first is read, and the second is refused when written.
  const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)(?:\s[^>]*)?\/>|<w:noBreakHyphen\/>|<\/w:p>|<\/w:tc>/g;
  for (const m of xml.matchAll(re)) {
    if (m[1] === undefined) { const at = m.index; out.push({ char: m[0].startsWith('<w:noBreak') ? '-' : ' ', from: at, to: at }); continue; }
    let i = m.index + m[0].indexOf('>') + 1; const end = i + m[1].length;
    while (i < end) {
      const e = xml[i] === '&' ? /^&(?:#x([\da-f]+)|#(\d+)|(\w+));/i.exec(xml.slice(i, i + 12)) : null;
      const char = e ? e[1] ? String.fromCodePoint(parseInt(e[1], 16)) : e[2] ? String.fromCodePoint(Number(e[2])) : ENTITIES[e[3]!] ?? ' ' : String.fromCodePoint(xml.codePointAt(i)!);
      const size = e ? e[0].length : char.length;
      out.push({ char: char === '\u00a0' ? ' ' : char, from: i, to: i + size }); i += size;
    }
  }
  return out;
}
const write = (words: string): string => words.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export const WORD: Format = { read, write };

/** Word drops a space at the edge of a run unless told to keep it. */
export const keepSpaces = (xml: string): string => xml.replace(/<w:t>(\s[^<]*|[^<]*\s)<\/w:t>/g, '<w:t xml:space="preserve">$1</w:t>');
