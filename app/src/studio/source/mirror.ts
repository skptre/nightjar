/**
 * Carries line changes from the PDF into the file it was made from.
 *
 * The file is read as one long run of letters, each knowing where it sits in the source. A line is found by its
 * letters alone, so any template and any custom command works. Only letters that change are taken out and put in:
 * everything around them, such as bold or a macro, is never touched. The result is read back before it is trusted.
 */

/** One letter as a reader sees it, and the piece of source that draws it. */
export interface Glyph { char: string; from: number; to: number }
/** How one kind of file is read, and how plain words are written in it. */
export interface Format { read: (source: string) => Glyph[]; write: (words: string, before: string) => string }

const plain = (s: string): string => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Quotes and dashes come out of a PDF in many shapes. */
const same = (s: string): string => s.normalize('NFKC').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[–—−]/g, '-').replace(/∼/g, '~');

interface Letters { text: string; at: number[] }
function letters(glyphs: readonly Glyph[]): Letters {
  let text = ''; const at: number[] = [];
  glyphs.forEach((g, i) => { for (const c of plain(g.char)) { text += c; at.push(i); } });
  return { text, at };
}

/** Where each line stands, as [first, last] letters. Lines are looked for in reading order, then anywhere. */
function locate(glyphs: readonly Glyph[], lines: readonly { id: string; text: string }[]): Map<string, [number, number]> {
  const { text, at } = letters(glyphs), out = new Map<string, [number, number]>(), taken: [number, number][] = [];
  let from = 0;
  for (const line of lines) {
    const want = plain(line.text);
    if (want.length < 3) continue;
    const free = (i: number): boolean => !taken.some(([a, b]) => i < b && i + want.length > a);
    const seek = (start: number): number => { let i = text.indexOf(want, start); while (i >= 0 && !free(i)) i = text.indexOf(want, i + 1); return i; };
    let i = seek(from);
    if (i < 0) {
      i = seek(0);
      // Out of order and more than one to choose from: better to say so than to change the wrong one.
      if (i >= 0 && seek(i + 1) >= 0) i = -1;
    }
    if (i < 0) continue;
    if (i >= from) from = i + want.length;
    taken.push([i, i + want.length]);
    let a = at[i]!, b = at[i + want.length - 1]!;
    // Marks at the edges belong to the line: an opening bracket, a closing full stop.
    const tail = /[^\p{L}\p{N}]*$/u.exec(line.text.trim())![0].length, head = /^[^\p{L}\p{N}]*/u.exec(line.text.trim())![0].length;
    for (let k = 0; k < tail && /[^\s\p{L}\p{N}]/u.test(glyphs[b + 1]?.char ?? ' '); k++) b++;
    for (let k = 0; k < head && /[^\s\p{L}\p{N}]/u.test(glyphs[a - 1]?.char ?? ' '); k++) a--;
    out.set(line.id, [a, b]);
  }
  return out;
}

/** The words two texts share, in order. */
function shared(a: readonly string[], b: readonly string[]): [number, number][] {
  const n = a.length, m = b.length, best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i]![j] = same(a[i]!) === same(b[j]!) ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(a[i]!) === same(b[j]!)) { out.push([i, j]); i++; j++; }
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++; else j++;
  }
  return out;
}

interface Change { from: number; to: number; text: string }
interface Word { text: string; a: number; b: number }
/** What to take out and put in so the letters from `a` to `b` read as `words`. Null when it can't be done cleanly. */
function changes(glyphs: readonly Glyph[], [a, b]: [number, number], words: string, format: Format, source: string): Change[] | null {
  const old: Word[] = [];
  for (let i = a; i <= b; i++) {
    if (/\s/.test(glyphs[i]!.char)) continue;
    const last = old.at(-1);
    if (last && last.b === i - 1) { last.text += glyphs[i]!.char; last.b = i; } else old.push({ text: glyphs[i]!.char, a: i, b: i });
  }
  const next = words.trim().split(/\s+/), keep = shared(old.map((w) => w.text), next), out: Change[] = [];
  const stops: [number, number][] = [...keep, [old.length, next.length]];
  let i = 0, j = 0;
  for (const [x, y] of stops) {
    const gone = old.slice(i, x), fresh = next.slice(j, y).join(' ');
    if (gone.length || fresh) {
      const before = old[i - 1], after = old[x];
      if (gone.length && fresh) {
        const first = gone[0]!, last = gone.at(-1)!;
        out.push({ from: glyphs[first.a]!.from, to: glyphs[first.a]!.from, text: format.write(fresh, source) }, ...cut(glyphs, first.a, last.b));
      } else if (gone.length) {
        // One neighbouring space goes too.
        const first = before ? before.b + 1 : gone[0]!.a, last = before ? gone.at(-1)!.b : after ? after.a - 1 : gone.at(-1)!.b;
        out.push(...cut(glyphs, first, last));
      } else if (before) out.push({ from: glyphs[before.b]!.to, to: glyphs[before.b]!.to, text: ` ${format.write(fresh, source)}` });
      else if (after) out.push({ from: glyphs[after.a]!.from, to: glyphs[after.a]!.from, text: `${format.write(fresh, source)} ` });
    }
    i = x + 1; j = y + 1;
  }
  // Letters drawn by one piece of source, such as a formula, change together or not at all.
  const gone = new Set(out.filter((c) => c.to > c.from).map((c) => `${String(c.from)}-${String(c.to)}`));
  for (const c of out) for (const g of glyphs) if (c.to > c.from && g.from < c.to && g.to > c.from && !gone.has(`${String(g.from)}-${String(g.to)}`)) return null;
  return out;
}
function cut(glyphs: readonly Glyph[], a: number, b: number): Change[] {
  const seen = new Set<number>(), out: Change[] = [];
  for (let i = a; i <= b; i++) { const g = glyphs[i]!; if (g.to > g.from && !seen.has(g.from)) { seen.add(g.from); out.push({ from: g.from, to: g.to, text: '' }); } }
  return out;
}

function apply(source: string, list: readonly Change[]): string {
  // From the end, so earlier places stay where they were. New words go in before what they replace is taken out.
  let out = source;
  for (const c of [...list].map((x, i) => ({ ...x, i })).sort((p, q) => q.from - p.from || (q.to - q.from) - (p.to - p.from) || q.i - p.i)) out = out.slice(0, c.from) + c.text + out.slice(c.to);
  return out;
}

const read = (glyphs: readonly Glyph[]): string => same(glyphs.map((g) => g.char).join('')).replace(/\s+/g, ' ').trim();

export interface Mirrored { source: string; /** Lines whose new words are in the file. */ done: string[]; /** Lines that have to be changed by hand. */ missed: string[] }
/** Puts new wordings into the source. Each line goes in on its own and is read back, so one odd line can't spoil the rest. */
export function mirror(source: string, format: Format, lines: readonly { id: string; text: string }[], words: ReadonlyMap<string, string>): Mirrored {
  const done: string[] = [], missed: string[] = [];
  let now = source;
  const said = new Map(lines.map((l) => [l.id, l.text]));
  for (const { id, text } of lines) {
    const next = words.get(id);
    if (next === undefined || next === text) continue;
    const glyphs = format.read(now), spot = locate(glyphs, lines.map((l) => ({ id: l.id, text: said.get(l.id)! }))).get(id);
    const list = spot && changes(glyphs, spot, next, format, now);
    if (!spot || !list) { missed.push(id); continue; }
    const made = apply(now, list);
    const want = `${read(glyphs.slice(0, spot[0]))} ${same(next)} ${read(glyphs.slice(spot[1] + 1))}`.replace(/\s+/g, '');
    if (read(format.read(made)).replace(/\s+/g, '') !== want) { missed.push(id); continue; }
    now = made; said.set(id, next); done.push(id);
  }
  return { source: now, done, missed };
}
/** How many of these lines the file has. Tells whether it is the source of this resume at all. */
export const found = (source: string, format: Format, lines: readonly { id: string; text: string }[]): number => locate(format.read(source), lines).size;
