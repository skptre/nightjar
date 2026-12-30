/**
 * Reads a resume PDF down to single letters, finds its bullets, and swaps the
 * words of one bullet in place. Everything else on the page is left as it was:
 * the old letters are taken out of the drawing instructions, and the new ones
 * are drawn on the same baselines with the font already inside the file.
 */
import { partsOf } from '../split';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream,
  type PDFObject, type PDFPage,
} from 'pdf-lib';
import { Encodings, Font, FontNames } from '@pdf-lib/standard-fonts';

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** a applied first, then b. */
const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];

type Token =
  | { t: 'num'; v: number } | { t: 'name'; v: string } | { t: 'str'; v: number[] }
  | { t: 'arr'; v: Token[] } | { t: 'op'; v: string } | { t: 'raw'; v: string };
interface Op { op: string; args: Token[]; start: number; end: number }

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

function readOps(src: Uint8Array): Op[] {
  const ops: Op[] = [];
  let i = 0;
  const text = (a: number, b: number): string => String.fromCharCode(...src.subarray(a, b));
  const skip = (): void => {
    while (i < src.length) {
      if (SPACE.has(src[i]!)) i++;
      else if (src[i] === 37) while (i < src.length && src[i] !== 10 && src[i] !== 13) i++;
      else break;
    }
  };
  const word = (): string => {
    const a = i;
    while (i < src.length && !SPACE.has(src[i]!) && !DELIM.has(src[i]!)) i++;
    return text(a, i);
  };
  const literal = (): number[] => {
    const out: number[] = [];
    let depth = 1;
    i++;
    while (i < src.length) {
      const c = src[i++]!;
      if (c === 92) {
        const n = src[i++]!;
        const named: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
        const ch = String.fromCharCode(n);
        if (named[ch] !== undefined) out.push(named[ch]);
        else if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && src[i]! >= 48 && src[i]! <= 55; k++) v = v * 8 + src[i++]! - 48;
          out.push(v & 255);
        } else if (n === 13) { if (src[i] === 10) i++; } else if (n !== 10) out.push(n);
      } else if (c === 40) { depth++; out.push(c); } else if (c === 41) { if (--depth === 0) break; out.push(c); } else out.push(c);
    }
    return out;
  };
  const hex = (): number[] => {
    i++;
    let s = '';
    while (i < src.length && src[i] !== 62) { const c = String.fromCharCode(src[i++]!); if (/[0-9a-f]/i.test(c)) s += c; }
    i++;
    if (s.length % 2) s += '0';
    return s.match(/../g)?.map((h) => parseInt(h, 16)) ?? [];
  };
  const token = (): Token | null => {
    skip();
    if (i >= src.length) return null;
    const c = src[i]!;
    if (c === 40) return { t: 'str', v: literal() };
    if (c === 60 && src[i + 1] !== 60) return { t: 'str', v: hex() };
    if (c === 60) {
      // A dictionary (marked content properties): kept only as something to step over.
      const a = i; let depth = 0;
      while (i < src.length) {
        if (src[i] === 60 && src[i + 1] === 60) { depth++; i += 2; } else if (src[i] === 62 && src[i + 1] === 62) { depth--; i += 2; if (!depth) break; } else if (src[i] === 40) literal(); else i++;
      }
      return { t: 'raw', v: text(a, i) };
    }
    if (c === 47) { i++; return { t: 'name', v: word() }; }
    if (c === 91) {
      i++;
      const v: Token[] = [];
      for (;;) { skip(); if (i >= src.length) break; if (src[i] === 93) { i++; break; } const n = token(); if (!n) break; v.push(n); }
      return { t: 'arr', v };
    }
    if (DELIM.has(c)) { i++; return { t: 'raw', v: String.fromCharCode(c) }; }
    const w = word();
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(w) ? { t: 'num', v: Number(w) } : { t: 'op', v: w };
  };
  let args: Token[] = [];
  let start = -1;
  for (;;) {
    skip();
    const at = i;
    const tk = token();
    if (!tk) break;
    if (start < 0) start = at;
    if (tk.t !== 'op' || tk.v === 'true' || tk.v === 'false' || tk.v === 'null') { args.push(tk); continue; }
    if (tk.v === 'BI') {
      // An inline picture: step over its bytes.
      while (i < src.length && !(src[i] === 69 && src[i + 1] === 73 && SPACE.has(src[i - 1]!) && (i + 2 >= src.length || SPACE.has(src[i + 2]!)))) i++;
      i += 2;
    }
    ops.push({ op: tk.v, args, start, end: i });
    args = []; start = -1;
  }
  return ops;
}

export interface PdfFont {
  key: string; name: string; bytes: 1 | 2; bold: boolean; italic: boolean;
  text: Map<number, string>; width: (code: number) => number;
  /** Text to code; only letters really present in the file. */
  codes: Map<string, number>;
  /** Pair spacing seen in this file, in thousandths. */
  kerns: Map<string, number>;
}

function parseToUnicode(src: string): Map<number, string> {
  const map = new Map<number, string>();
  const uni = (h: string): string => (h.match(/.{4}/g) ?? []).map((x) => String.fromCharCode(parseInt(x, 16))).join('');
  for (const block of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of block[1]!.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f\s]+)>/gi)) map.set(parseInt(m[1]!, 16), uni(m[2]!.replace(/\s/g, '')));
  for (const block of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of block[1]!.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
      const a = parseInt(m[1]!, 16), b = parseInt(m[2]!, 16);
      if (m[4]) [...m[4].matchAll(/<([0-9a-f]+)>/gi)].forEach((x, k) => map.set(a + k, uni(x[1]!)));
      else for (let c = a; c <= b && c - a < 65536; c++) {
        const base = uni(m[3]!);
        map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + c - a));
      }
    }
  return map;
}

const NAMES: Record<string, string> = Object.fromEntries((
  'space: |exclam:!|quotedbl:"|numbersign:#|dollar:$|percent:%|ampersand:&|quotesingle:\'|quoteright:’|quoteleft:‘|parenleft:(|parenright:)|asterisk:*|plus:+|comma:,|hyphen:-|sfthyphen:-|minus:−|period:.|slash:/|'
  + 'zero:0|one:1|two:2|three:3|four:4|five:5|six:6|seven:7|eight:8|nine:9|colon::|semicolon:;|less:<|equal:=|greater:>|question:?|at:@|bracketleft:[|backslash:\\|bracketright:]|asciicircum:^|underscore:_|grave:`|braceleft:{|braceright:}|asciitilde:~|'
  + 'quotedblleft:“|quotedblright:”|quotedblbase:„|quotesinglbase:‚|endash:–|emdash:—|bullet:•|openbullet:◦|periodcentered:·|ellipsis:…|fi:fi|fl:fl|ff:ff|ffi:ffi|ffl:ffl|f_i:fi|f_l:fl|f_f:ff|f_f_i:ffi|f_f_l:ffl|t_i:ti|t_t:tt|dagger:†|section:§|degree:°|multiply:×|plusminus:±|lessequal:≤|greaterequal:≥|arrowright:→|trademark:™|registered:®|copyright:©|bar:|'
  + 'eacute:é|egrave:è|ecircumflex:ê|edieresis:ë|aacute:á|agrave:à|acircumflex:â|adieresis:ä|atilde:ã|aring:å|ccedilla:ç|ntilde:ñ|oacute:ó|ograve:ò|ocircumflex:ô|odieresis:ö|otilde:õ|oslash:ø|iacute:í|igrave:ì|icircumflex:î|idieresis:ï|dotlessi:ı|uacute:ú|ugrave:ù|ucircumflex:û|udieresis:ü|Eacute:É|Aacute:Á|Odieresis:Ö|Udieresis:Ü|germandbls:ß|ae:æ|'
  + 'blacksquare:■|square:□|triangleright:▷|asteriskmath:∗|diamond:◆|circle:○'
).split('|').filter(Boolean).map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }));
NAMES['bar'] = '|';

function fromName(name: string): string {
  if (NAMES[name] !== undefined) return NAMES[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  const uni = /^uni([0-9A-F]{4})$/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  return uni ? String.fromCodePoint(parseInt(uni[1]!, 16)) : '';
}

/** For fonts that come without a letter table: the encoding they declare, or the one inside the font. */
function declaredLetters(get: (d: PDFDict, n: string) => PDFObject | undefined, dict: PDFDict): Map<number, string> {
  const map = new Map<number, string>();
  const table = (label: string): void => { const d = new TextDecoder(label); for (let c = 32; c < 256; c++) map.set(c, d.decode(Uint8Array.of(c))); };
  const enc = get(dict, 'Encoding');
  const base = String(enc instanceof PDFDict ? get(enc, 'BaseEncoding') ?? '' : enc ?? '');
  const holder = get(dict, 'FontDescriptor');
  const file = holder instanceof PDFDict ? get(holder, 'FontFile') : undefined;
  if (base === '/MacRomanEncoding') table('macintosh');
  else if (base === '/WinAnsiEncoding') table('windows-1252');
  else if (file instanceof PDFRawStream) {
    const head = new TextDecoder('latin1').decode(decodePDFRawStream(file).decode().subarray(0, 20000)).split('eexec')[0]!;
    for (const m of head.matchAll(/dup\s+(\d+)\s*\/([\w.]+)\s+put/g)) { const t = fromName(m[2]!); if (t) map.set(Number(m[1]), t); }
    if (/Encoding\s+StandardEncoding/.test(head)) for (let c = 32; c < 127; c++) map.set(c, c === 39 ? '’' : c === 96 ? '‘' : String.fromCharCode(c));
  } else if (String(get(dict, 'Subtype')) === '/TrueType' || !file) for (let c = 32; c < 127; c++) map.set(c, String.fromCharCode(c));
  const changes = enc instanceof PDFDict ? get(enc, 'Differences') : undefined;
  if (changes instanceof PDFArray) {
    let at = 0;
    for (const x of changes.asArray()) { if (x instanceof PDFNumber) at = x.asNumber(); else if (x instanceof PDFName) map.set(at++, fromName(x.decodeText())); }
  }
  return map;
}

/** Every PDF reader has these fourteen fonts, so files may use them without saying how wide the letters are. */
function builtInWidths(name: string, text: ReadonlyMap<number, string>): Map<number, number> {
  const bold = /bold|demi/i.test(name), italic = /ital|obli/i.test(name);
  const pick = /courier/i.test(name) ? [FontNames.Courier, FontNames.CourierBold, FontNames.CourierOblique, FontNames.CourierBoldOblique]
    : /times|roman|serif|georgia|garamond/i.test(name) && !/sans/i.test(name) ? [FontNames.TimesRoman, FontNames.TimesRomanBold, FontNames.TimesRomanItalic, FontNames.TimesRomanBoldItalic]
      : [FontNames.Helvetica, FontNames.HelveticaBold, FontNames.HelveticaOblique, FontNames.HelveticaBoldOblique];
  const font = Font.load(pick[(bold ? 1 : 0) + (italic ? 2 : 0)]!), out = new Map<number, number>();
  for (const [code, s] of text) {
    const point = s.codePointAt(0);
    if (point === undefined || !Encodings.WinAnsi.canEncodeUnicodeCodePoint(point)) continue;
    out.set(code, font.getWidthOfGlyph(Encodings.WinAnsi.encodeUnicodeCodePoint(point).name) ?? 0);
  }
  return out;
}

const num = (o: PDFObject | undefined): number | undefined => (o instanceof PDFNumber ? o.asNumber() : undefined);

function readFont(doc: PDFDocument, key: string, dict: PDFDict): PdfFont {
  const get = (d: PDFDict, n: string): PDFObject | undefined => doc.context.lookup(d.get(PDFName.of(n)));
  const name = String(get(dict, 'BaseFont') ?? '').replace(/^\/([A-Z]{6}\+)?/, '');
  const composite = String(get(dict, 'Subtype')) === '/Type0';
  const widths = new Map<number, number>();
  let fallback = 0;
  if (composite) {
    const child = doc.context.lookup((get(dict, 'DescendantFonts') as PDFArray).get(0)) as PDFDict;
    fallback = num(get(child, 'DW')) ?? 1000;
    const w = get(child, 'W');
    if (w instanceof PDFArray) {
      const list = w.asArray().map((x) => doc.context.lookup(x));
      for (let i = 0; i < list.length;) {
        const a = num(list[i])!; const next = list[i + 1];
        if (next instanceof PDFArray) { next.asArray().forEach((x, k) => widths.set(a + k, num(doc.context.lookup(x)) ?? 0)); i += 2; }
        else { const b = num(next)!; const v = num(list[i + 2]) ?? 0; for (let c = a; c <= b; c++) widths.set(c, v); i += 3; }
      }
    }
  } else {
    const first = num(get(dict, 'FirstChar')) ?? 0;
    const w = get(dict, 'Widths');
    if (w instanceof PDFArray) w.asArray().forEach((x, k) => widths.set(first + k, num(doc.context.lookup(x)) ?? 0));
  }
  const codes = new Map<string, number>();
  const tu = get(dict, 'ToUnicode');
  const text = tu instanceof PDFRawStream ? parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(tu).decode())) : new Map<number, string>();
  if (!composite) for (const [c, t] of declaredLetters(get, dict)) if (!text.get(c)) text.set(c, t);
  if (!composite && !widths.size) {
    for (const [c, w] of builtInWidths(name, text)) widths.set(c, w);
    // Nothing is carried in the file, so every letter is available.
    if (!(get(dict, 'FontDescriptor') instanceof PDFDict)) for (const [c, t] of text) if (t.trim() && !codes.has(t)) codes.set(t, c);
  }
  return {
    key, name, bytes: composite ? 2 : 1, text, codes, kerns: new Map(),
    bold: /bold|black|semibold|cmbx|bx\d/i.test(name), italic: /ital|obli|cmti|cmsl/i.test(name),
    width: (c) => widths.get(c) ?? fallback,
  };
}

export interface Glyph {
  s: string; code: number; font: PdfFont; x: number; y: number; w: number; size: number;
  /** Which instruction drew it, and which letter of that instruction it was. */
  op: number; n: number;
  color: string;
}
export interface Word { text: string; x: number; end: number; y: number; font: PdfFont; size: number; glyphs: Glyph[] }
export interface Line { y: number; x: number; end: number; words: Word[] }
export interface Bullet { id: string; page: number; lines: Line[]; text: string; size: number; right: number }
/** Where the pen was when an instruction drew letters. */
interface Shown { ctm: Matrix; tm: Matrix; tlm: Matrix; y: number }
/** A drawn shape or picture: the instructions that make it, and the box it covers on the page. */
interface Shape { from: number; to: number; ctm: Matrix; x0: number; x1: number; y0: number; y1: number; clip: boolean }
export interface PageText { index: number; shown: Map<number, Shown>; shapes: Shape[]; columns: number; ops: Op[]; src: Uint8Array; glyphs: Glyph[]; lines: Line[]; bullets: Bullet[]; fonts: Map<string, PdfFont>; unreadable: number; hidden: number; /** Letters live in a nested drawing, which can't be edited. */ nested: boolean }

const MARKS = /^[•◦▪▫‣●○∙·⁃–—\-*∗➢►▸■□❖✓]$/;

function pageSource(doc: PDFDocument, page: PDFPage): Uint8Array {
  const c = page.node.Contents();
  const parts: Uint8Array[] = [];
  const add = (s: PDFObject | undefined): void => {
    if (s instanceof PDFRawStream) parts.push(decodePDFRawStream(s).decode());
    else if (s instanceof PDFStream) parts.push(s.getContents());
  };
  if (c instanceof PDFArray) c.asArray().forEach((r) => add(doc.context.lookup(r))); else add(c);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; out[at++] = 10; }
  return out;
}

export function readPage(doc: PDFDocument, index: number): PageText {
  const page = doc.getPage(index);
  const src = pageSource(doc, page);
  const ops = readOps(src);
  const fonts = new Map<string, PdfFont>();
  const res = page.node.Resources()?.lookup(PDFName.of('Font'));
  if (res instanceof PDFDict) for (const [k, r] of res.entries()) {
    const d = doc.context.lookup(r);
    if (d instanceof PDFDict) fonts.set(k.decodeText(), readFont(doc, k.decodeText(), d));
  }
  const glyphs: Glyph[] = [];
  const dots: { x: number; y: number }[] = [];
  let unreadable = 0, hidden = 0;
  interface State { ctm: Matrix; font?: PdfFont | undefined; hidden: boolean; size: number; tc: number; tw: number; tz: number; tl: number; rise: number; color: string }
  let g: State = { ctm: IDENTITY, hidden: false, size: 0, tc: 0, tw: 0, tz: 1, tl: 0, rise: 0, color: '0 g' };
  const stack: State[] = [];
  let tm: Matrix = IDENTITY, tlm: Matrix = IDENTITY;
  let path: [number, number][] = [];
  const n = (o: Op, i: number): number => { const a = o.args[i]; return a?.t === 'num' ? a.v : 0; };
  const move = (x: number, y: number): void => { tlm = mul([1, 0, 0, 1, x, y], tlm); tm = tlm; };

  const shown = new Map<number, Shown>(), shapes: Shape[] = [];
  let pathFrom = -1, clip = false;
  const show = (at: number, items: Token[]): void => {
    const font = g.font;
    shown.set(at, { ctm: g.ctm, tm, tlm, y: mul(tm, g.ctm)[5] });
    if (!font) return;
    let count = 0, prev = '', gap = 0;
    for (const it of items) {
      if (it.t === 'num') { tm = mul([1, 0, 0, 1, (-it.v / 1000) * g.size * g.tz, 0], tm); gap += it.v; continue; }
      if (it.t !== 'str') continue;
      for (let i = 0; i + font.bytes <= it.v.length; i += font.bytes) {
        const code = font.bytes === 2 ? it.v[i]! * 256 + it.v[i + 1]! : it.v[i]!;
        const s = font.text.get(code) ?? '';
        const w = font.width(code) / 1000;
        const m = mul([g.size * g.tz, 0, 0, g.size, 0, g.rise], mul(tm, g.ctm));
        const scale = Math.hypot(m[2], m[3]);
        if (!s) unreadable++;
        if (g.hidden) hidden++;
        glyphs.push({ s, code, font, x: m[4], y: m[5], w: w * Math.hypot(m[0], m[1]), size: scale, op: at, n: count++, color: g.color });
        if (s && s.trim()) {
          const known = font.codes.get(s);
          if (known === undefined) font.codes.set(s, code);
          // Small in-word nudges are the font's own pair spacing; bigger gaps are word spaces.
          if (prev && gap && Math.abs(gap) < 180) font.kerns.set(prev + s, gap);
        } else if (s) font.codes.set(' ', code);
        prev = s.trim() ? s : ''; gap = 0;
        tm = mul([1, 0, 0, 1, (w * g.size + g.tc + (font.bytes === 1 && code === 32 ? g.tw : 0)) * g.tz, 0], tm);
      }
    }
  };

  const shape = (from: number, to: number, points: readonly (readonly [number, number])[]): void => {
    const on = points.map(([x, y]) => mul([1, 0, 0, 1, x, y], g.ctm)), xs = on.map((m) => m[4]), ys = on.map((m) => m[5]);
    if (on.length) shapes.push({ from, to, ctm: g.ctm, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), clip });
  };
  ops.forEach((o, at) => {
    if (pathFrom < 0 && ['m', 're'].includes(o.op)) pathFrom = at;
    if (o.op === 'W' || o.op === 'W*') clip = true;
    if (/^(f\*?|F|[bB]\*?|[sS]|n)$/.test(o.op)) { if (pathFrom >= 0) shape(pathFrom, at, path); pathFrom = -1; clip = false; }
    if (o.op === 'Do' || o.op === 'BI' || o.op === 'EI') shape(at, at, [[0, 0], [1, 1]]);
    switch (o.op) {
      case 'q': stack.push({ ...g }); break;
      case 'Q': g = stack.pop() ?? g; break;
      case 'cm': g.ctm = mul([n(o, 0), n(o, 1), n(o, 2), n(o, 3), n(o, 4), n(o, 5)], g.ctm); break;
      case 'g': case 'rg': case 'k': case 'sc': case 'scn': case 'cs':
        if (o.args.every((a) => a.t === 'num')) g.color = `${o.args.map((a) => (a as { v: number }).v).join(' ')} ${o.op === 'sc' || o.op === 'scn' ? ({ 1: 'g', 3: 'rg', 4: 'k' }[o.args.length] ?? 'g') : o.op}`;
        break;
      case 'BT': tm = tlm = IDENTITY; break;
      case 'Tf': { const f = o.args[0]; g.font = f?.t === 'name' ? fonts.get(f.v) : undefined; g.size = n(o, 1); break; }
      case 'Tc': g.tc = n(o, 0); break;
      case 'Tw': g.tw = n(o, 0); break;
      case 'Tz': g.tz = n(o, 0) / 100; break;
      case 'TL': g.tl = n(o, 0); break;
      case 'Ts': g.rise = n(o, 0); break;
      case 'Tr': g.hidden = n(o, 0) === 3; break;
      case 'Td': move(n(o, 0), n(o, 1)); break;
      case 'TD': g.tl = -n(o, 1); move(n(o, 0), n(o, 1)); break;
      case 'Tm': tm = tlm = [n(o, 0), n(o, 1), n(o, 2), n(o, 3), n(o, 4), n(o, 5)]; break;
      case 'T*': move(0, -g.tl); break;
      case 'Tj': show(at, o.args); break;
      case 'TJ': show(at, o.args[0]?.t === 'arr' ? o.args[0].v : []); break;
      case "'": move(0, -g.tl); show(at, o.args); break;
      case '"': g.tw = n(o, 0); g.tc = n(o, 1); move(0, -g.tl); show(at, o.args.slice(2)); break;
      case 'm': case 'l': path.push([n(o, 0), n(o, 1)]); break;
      case 'c': path.push([n(o, 0), n(o, 1)], [n(o, 2), n(o, 3)], [n(o, 4), n(o, 5)]); break;
      case 'v': case 'y': path.push([n(o, 0), n(o, 1)], [n(o, 2), n(o, 3)]); break;
      case 're': path.push([n(o, 0), n(o, 1)], [n(o, 0) + n(o, 2), n(o, 1) + n(o, 3)]); break;
      case 'f': case 'F': case 'f*': case 'B': case 'S': case 's': case 'n': case 'B*': case 'b': case 'b*': {
        if (path.length && o.op.toLowerCase().startsWith('f')) {
          const p = path.map(([x, y]) => mul([1, 0, 0, 1, x, y], g.ctm)).map((m) => [m[4], m[5]] as const);
          const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
          const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
          // Word processors and browsers draw the bullet itself as a small shape.
          if (w > 1 && w < 8 && h > 1 && h < 8 && w / h < 2 && h / w < 2) dots.push({ x: Math.max(...xs), y: (Math.min(...ys) + Math.max(...ys)) / 2 });
        }
        path = []; break;
      }
      default: break;
    }
  });

  const lines: Line[] = [], bullets: Bullet[] = [], columns = splitColumns(toLines(glyphs), page.getWidth());
  for (const column of columns) {
    lines.push(...column);
    bullets.push(...findBullets(index, column, dots, bullets.length));
  }
  return { shown, shapes, columns: columns.length, index, ops, src, glyphs, lines, bullets, fonts, unreadable, hidden, nested: hasNestedText(doc, page) };
}

function hasNestedText(doc: PDFDocument, page: PDFPage): boolean {
  const drawings = page.node.Resources()?.lookup(PDFName.of('XObject'));
  if (!(drawings instanceof PDFDict)) return false;
  return drawings.values().some((r) => {
    const x = doc.context.lookup(r);
    if (!(x instanceof PDFRawStream) || String(x.dict.get(PDFName.of('Subtype'))) !== '/Form') return false;
    const res = doc.context.lookup(x.dict.get(PDFName.of('Resources')));
    return res instanceof PDFDict && res.has(PDFName.of('Font'));
  });
}

/** Splits a page with a sidebar into its columns, so text side by side isn't read as one line. */
function splitColumns(lines: Line[], width: number): Line[][] {
  const part = (l: Line, words: Word[]): Line => ({ y: l.y, x: words[0]!.x, end: words.at(-1)!.end, words });
  for (let x = width * 0.22; x < width * 0.78; x += 4) {
    const crossing = lines.filter((l) => l.words.some((w, i) => (w.x < x && w.end > x) || (i > 0 && w.x > x && l.words[i - 1]!.end < x && w.x - l.words[i - 1]!.end < w.size * 0.9)));
    if (crossing.length > Math.max(3, lines.length * 0.12)) continue;
    const rest = lines.filter((l) => !crossing.includes(l));
    const left = rest.filter((l) => l.x < x).map((l) => part(l, l.words.filter((w) => w.x < x)));
    const right = rest.filter((l) => l.end > x).map((l) => part(l, l.words.filter((w) => w.x >= x)));
    if (left.length < 8 || right.length < 8) continue;
    // A real column has a shared left edge. Dates set against the right margin don't.
    const shared = (at: number[]): number => Math.max(...at.map((s) => at.filter((o) => Math.abs(o - s) < 2).length));
    const common = shared(right.map((l) => l.x));
    if (common < right.length * 0.35 || shared(right.map((l) => l.end)) >= common || right.reduce((n, l) => n + l.words.length, 0) < right.length * 3) continue;
    const top = Math.max(left[0]!.y, right[0]!.y);
    return [crossing.filter((l) => l.y > top), left, [...right, ...crossing.filter((l) => l.y <= top)].sort((a, b) => b.y - a.y)].filter((c) => c.length);
  }
  return [lines];
}

function toLines(glyphs: Glyph[]): Line[] {
  const rows: Glyph[][] = [];
  for (const gl of glyphs) {
    if (!gl.s) continue;
    const row = rows.find((r) => Math.abs(r[0]!.y - gl.y) < Math.max(1, gl.size * 0.18));
    if (row) row.push(gl); else rows.push([gl]);
  }
  raise(rows);
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const words: Word[] = [];
    let cur: Word | null = null;
    for (const gl of row) {
      if (!gl.s.trim()) { cur = null; continue; }
      if (cur && gl.x - cur.end < gl.size * 0.16) { cur.text += gl.s; cur.end = gl.x + gl.w; cur.glyphs.push(gl); }
      else { cur = { text: gl.s, x: gl.x, end: gl.x + gl.w, y: gl.y, font: gl.font, size: gl.size, glyphs: [gl] }; words.push(cur); }
    }
    // The row stands where most of its letters do. A bullet mark may sit a little higher than the words after it.
    const y = baseline(row);
    for (const w of words) w.y = y;
    return { y, x: words[0]?.x ?? 0, end: words.at(-1)?.end ?? 0, words };
  }).filter((l) => l.words.length).sort((a, b) => b.y - a.y);
}

function baseline(row: readonly Glyph[]): number {
  const seen = row.filter((g) => g.s.trim()), near = (g: Glyph): number => seen.filter((o) => Math.abs(o.y - g.y) < 0.05).reduce((n, o) => n + o.size, 0);
  let best = seen[0] ?? row[0]!, most = 0;
  for (const g of seen) { if (Math.abs(g.y - best.y) < 0.05 && most) continue; const n = near(g); if (n > most) { most = n; best = g; } }
  return best.y;
}

/** The little raised circle of "7°", which TeX draws with a sign that isn't a degree. */
const CIRCLES = /^[◦○∘]$/;
/** Small raised or lowered letters ("7°", "x²") belong to the row they hang on, not to one of their own. */
function raise(rows: Glyph[][]): void {
  for (const row of [...rows]) {
    const seen = row.filter((g) => g.s.trim());
    if (!seen.length || seen.length > 12) continue;
    const host = rows.find((r) => r !== row && seen.every((g) => r.some((h) => {
      const up = g.y - h.y, gap = g.x - h.x - h.w;
      return h.s.trim() && g.size < h.size * 0.88 && up > -h.size * 0.35 && up < h.size * 0.62 && gap > -h.size * 0.15 && gap < h.size * 0.35;
    }) || seen.some((o) => o !== g && Math.abs(o.x + o.w - g.x) < g.size * 0.35)) && seen.some((g) => r.some((h) => h.s.trim() && g.size < h.size * 0.88 && Math.abs(g.y - h.y) < h.size * 0.62 && Math.abs(g.x - h.x - h.w) < h.size * 0.35)));
    if (!host) continue;
    for (const g of seen) if (CIRCLES.test(g.s) && g.y > baseline(host)) g.s = '°';
    host.push(...row);
    rows.splice(rows.indexOf(row), 1);
  }
}

function findBullets(page: number, lines: Line[], dots: { x: number; y: number }[], already: number): Bullet[] {
  const out: Bullet[] = [];
  const right = Math.max(...lines.map((l) => l.end));
  const startsBullet = (l: Line): number => {
    if (l.words.length > 1 && MARKS.test(l.words[0]!.text)) return 1;
    const size = l.words[0]!.size;
    return dots.some((d) => d.x < l.x && l.x - d.x < size * 2.5 && d.y > l.y - size * 0.1 && d.y < l.y + size * 0.9) ? 0 : -1;
  };
  for (let i = 0; i < lines.length; i++) {
    const from = startsBullet(lines[i]!);
    if (from < 0) continue;
    const cut = (l: Line, skip: number): Line => { const w = l.words.slice(skip); return { y: l.y, x: w[0]!.x, end: w.at(-1)!.end, words: w }; };
    const first = cut(lines[i]!, from);
    const mine = [first];
    const size = first.words.at(-1)!.size;
    while (i + 1 < lines.length) {
      const next = lines[i + 1]!, last = mine.at(-1)!;
      if (startsBullet(next) >= 0 || Math.abs(next.x - first.x) > 1.5 || last.y - next.y > size * 1.75 || Math.abs(next.words[0]!.size - size) > 0.3) break;
      mine.push(next); i++;
    }
    // A wide hole means columns (a job title with its date), not a sentence.
    if (mine.some((l) => l.words.some((w, k) => k > 0 && w.x - l.words[k - 1]!.end > size * 2.5))) continue;
    out.push({ id: `p${page}b${already + out.length}`, page, lines: mine, size, right, text: mine.map((l) => l.words.map((w) => w.text).join(' ')).join(' ') });
  }
  return out;
}

export type EditProblem = { kind: 'letters'; letters: string[] } | { kind: 'length'; count: number; allowed: number };
/** One stretch of letters in one font. `kern` is taken off before the letter, in thousandths. */
interface Run { font: PdfFont; codes: { code: number; kern: number }[]; /** Only for letters smaller than their word, or off its baseline. */ size?: number; rise?: number }
export interface Placed { text: string; runs: Run[]; size: number; color: string; width: number; space: number; was?: number }
/** Finds a complete copy of a font when the resume only carries some of its letters. */
export type FullFont = (font: PdfFont) => PdfFont | undefined;

/** Signs that look the same count as the same, whichever one was typed. */
export const alikeSigns = (w: string): string => w.replace(/[∼˜]/g, '~').replace(/[◦∘]/g, '°').replace(/[‐‑]/g, '-').replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
const bare = (w: string): string => w.toLowerCase().replace(/^[^\p{L}\d+#]+|[^\p{L}\d+#]+$/gu, '');

/** Draws text in a font, borrowing letters it lacks from its twins and then from a complete copy. */
function encode(said: string, font: PdfFont, family: PdfFont[], page: PageText): { runs: Run[]; width: number } | string[] {
  // Signs like "∼" and "×" often live in a font of their own.
  const signs = [...page.fonts.values()], text = signs.some((o) => o.codes.has('∼')) ? said.replaceAll('~', '∼') : said;
  const runs: Run[] = [];
  const missing: string[] = [];
  let width = 0, prev = '';
  for (let i = 0; i < text.length;) {
    let hit = '', use = font;
    search: for (const candidate of [font, ...family, ...signs]) for (const len of [3, 2, 1]) {
      const s = text.slice(i, i + len);
      if (signs.includes(candidate) && candidate !== font && !family.includes(candidate) && !/^[^\p{L}\d\s]$/u.test(s)) continue;
      if (s.length === len && candidate.codes.has(s)) { hit = s; use = candidate; break search; }
    }
    if (!hit) { missing.push(text[i]!); i++; prev = ''; continue; }
    const last = runs.at(-1), same = last?.font === use;
    const kern = same && prev ? use.kerns.get(prev + hit) ?? 0 : 0;
    const letter = { code: use.codes.get(hit)!, kern };
    if (same) last!.codes.push(letter); else runs.push({ font: use, codes: [letter] });
    width += (use.width(letter.code) - kern) / 1000;
    prev = hit; i += hit.length;
  }
  return missing.length ? missing : { runs, width };
}

/** An untouched word, letter for letter as it was drawn. */
function copyWord(w: Word): { runs: Run[]; width: number } {
  const runs: Run[] = [];
  let at = w.x;
  for (const gl of w.glyphs) {
    const size = Math.abs(gl.size - w.size) < 0.05 ? undefined : gl.size, rise = Math.abs(gl.y - w.y) < 0.05 ? undefined : gl.y - w.y;
    const kern = ((at - gl.x) / gl.size) * 1000;
    const letter = { code: gl.code, kern: Math.abs(kern) < 0.6 ? 0 : kern };
    const last = runs.at(-1);
    if (last?.font === gl.font && last.size === size && last.rise === rise) last.codes.push(letter); else runs.push({ font: gl.font, codes: [letter], ...(size === undefined ? {} : { size }), ...(rise === undefined ? {} : { rise }) });
    at = gl.x + gl.w;
  }
  return { runs, width: (at - w.x) / w.size };
}

/** TeX lets a word gap give up a third. A fifth can't be seen. */
const SQUEEZE = 0.2;
/** What draws a bullet's mark, for a height above the baseline of its first row. */
export type Mark = (y: number) => string;
function markOf(page: PageText, b: Bullet): Mark | undefined {
  const row = b.lines[0]!, g = page.glyphs.filter((o) => MARKS.test(o.s) && Math.abs(o.y - row.y) < Math.max(2, b.size * 0.3) && o.x < row.x).sort((o, p) => p.x - o.x)[0];
  if (g) return (y) => `BT ${g.color} 1 0 0 1 ${f(g.x)} ${f(y + g.y - row.y)} Tm /${g.font.key} ${f(g.size)} Tf <${g.code.toString(16).padStart(g.font.bytes * 2, '0')}> Tj ET\n`;
  // Browsers draw the dot as a shape.
  const s = page.shapes.find((o) => !o.clip && o.x1 < row.x && o.x1 > row.x - b.size * 2.5 && o.x1 - o.x0 > 1 && o.x1 - o.x0 < b.size * 0.7 && Math.abs((o.x1 - o.x0) - (o.y1 - o.y0)) < 0.4 && o.y0 > row.y - 1 && o.y1 < row.y + b.size);
  const ops = s ? page.ops.slice(s.from, s.to + 1).map((o) => o.op) : [];
  if (!s || !ops.some((o) => /^f\*?$/i.test(o))) return undefined;
  const w = s.x1 - s.x0, r = w / 2, k = r * 0.5523, x = s.x0 + r, up = s.y0 - row.y, color = row.words[0]!.glyphs[0]!.color;
  if (!ops.includes('c')) return (y) => `${color} ${f(s.x0)} ${f(y + up)} ${f(w)} ${f(w)} re f\n`;
  return (y) => { const m = y + up + r, p = (...v: number[]): string => v.map(f).join(' '); return `${color} ${p(x + r, m)} m ${p(x + r, m + k, x + k, m + r, x, m + r)} c ${p(x - k, m + r, x - r, m + k, x - r, m)} c ${p(x - r, m - k, x - k, m - r, x, m - r)} c ${p(x + k, m - r, x + r, m - k, x + r, m)} c f\n`; };
}

/** How the name of a job or project is drawn here, and how it stands among its neighbours. */
export interface Title { glyph: Glyph; x: number; /** Down to it from the row above. */ above: number; /** From its last row down to the first bullet. */ below: number }
export function titleOf(page: PageText, b: Bullet): Title | undefined {
  const rows = page.lines, inside = (l: Line): boolean => page.bullets.some((o) => o.lines.some((x) => Math.abs(x.y - l.y) < 0.6));
  let i = rows.findIndex((l) => Math.abs(l.y - b.lines[0]!.y) < 0.6);
  while (i > 0 && inside(rows[i]!)) i--;
  const last = rows[i], first = rows[i + 1];
  if (!last || !first || inside(last)) return undefined;
  let top = i;
  while (top > 0 && !inside(rows[top - 1]!) && Math.abs(rows[top - 1]!.words[0]!.size - b.size) < 0.6 && rows[top - 1]!.y - rows[top]!.y < b.size * 1.5) top--;
  const glyph = rows[top]!.words[0]!.glyphs[0]!, x = rows[top]!.x;
  // Anything larger is the heading of the section.
  if (Math.abs(glyph.size - b.size) > 1.2) return undefined;
  const gaps = rows.flatMap((l, k) => { const g = l.words[0]!.glyphs[0]!; return k > 0 && !inside(l) && inside(rows[k - 1]!) && g.font === glyph.font && Math.abs(g.size - glyph.size) < 0.2 && Math.abs(l.x - x) < 1 ? [rows[k - 1]!.y - l.y] : []; });
  const below = last.y - first.y;
  return { glyph, x, below, above: gaps.length ? Math.min(...gaps) : below * 1.3 };
}

/**
 * Works out where the new words go. Words that stay keep their own style, such as a bold tool name.
 * `loose` says the line took a new row for only a word or two.
 */
export function layOut(page: PageText, b: Bullet, text: string, full?: FullFont): { lines: Placed[][]; loose: boolean; mark?: Mark; starts?: number[]; titles?: number[]; title?: Title } | EditProblem {
  // One more row than before at most. Whether the page has the height for it is decided once every edit is known.
  const split = partsOf(text), parts = split.map((p) => p.text), maxRows = b.lines.length + (parts.length > 1 ? parts.length + 1 : 1);
  // A second bullet needs the mark the first one has.
  const mark = parts.length > 1 ? markOf(page, b) : undefined;
  if (parts.length > 1 && !mark) return { kind: 'length', count: maxRows, allowed: b.lines.length };
  const title = split.some((p) => p.title) ? titleOf(page, b) : undefined;
  if (!title && split.some((p) => p.title)) return { kind: 'length', count: maxRows, allowed: b.lines.length };
  const heads = new Set<number>(), named = new Set<number>();
  split.reduce((n, p, i) => { if (i) heads.add(n); const to = n + p.text.split(/\s+/).length; if (p.title) for (let k = n; k < to; k++) named.add(k); return to; }, 0);
  const old = b.lines.flatMap((l) => l.words);
  const letters = old.flatMap((w) => w.glyphs);
  const tally = new Map<PdfFont, number>();
  letters.forEach((g) => tally.set(g.font, (tally.get(g.font) ?? 0) + 1));
  const main = [...tally].sort((x, y) => y[1] - x[1])[0]![0];
  const plain = letters.find((g) => g.font === main)!;
  const family = (font: PdfFont): PdfFont[] => {
    const twins = [...page.fonts.values()].filter((o) => o !== font && o.name === font.name);
    const whole = full?.(font);
    return whole ? [...twins, whole] : twins;
  };
  const exact = new Map<string, Word[]>(), close = new Map<string, Word[]>();
  const put = (m: Map<string, Word[]>, k: string, w: Word): void => { m.set(k, [...(m.get(k) ?? []), w]); };
  old.forEach((w) => { put(exact, alikeSigns(w.text), w); put(close, bare(w.text), w); });
  // Set flush on the right, as LaTeX and many templates do: learned from every bullet on the page.
  const filled = page.bullets.filter((o) => Math.abs(o.right - b.right) < 2).flatMap((o) => o.lines.slice(0, -1));
  const flush = filled.length > 0 && filled.filter((l) => b.right - l.end < 1.2).length >= filled.length * 0.8;
  const between = (rows: Line[]): number[] => rows.flatMap((l) => l.words.slice(1).map((w, k) => w.x - l.words[k]!.end)).sort((x, y) => x - y);
  // Stretched rows say nothing about the natural gap; the last row of a bullet does.
  const loose = between(page.bullets.filter((o) => Math.abs(o.size - b.size) < 0.3).map((o) => o.lines.at(-1)!));
  const gaps = flush && loose.length ? loose : between(b.lines);
  const gap = Math.min(b.size * 0.4, Math.max(b.size * 0.2, gaps[Math.floor(gaps.length / 2)] ?? b.size * 0.28));
  const missing = new Set<string>();
  const words: Placed[] = parts.join(' ').split(/\s+/).map((w, at) => {
    if (title && named.has(at)) {
      const enc = encode(w, title.glyph.font, family(title.glyph.font), page);
      if (Array.isArray(enc)) { enc.forEach((c) => missing.add(c)); return { text: w, runs: [], size: title.glyph.size, color: title.glyph.color, width: 0, space: gap }; }
      return { text: w, runs: enc.runs, size: title.glyph.size, color: title.glyph.color, width: enc.width * title.glyph.size, space: gap };
    }
    const twin = exact.get(alikeSigns(w))?.shift();
    if (twin) {
      const c = copyWord(twin);
      return { text: w, runs: c.runs, size: twin.size, color: twin.glyphs[0]!.color, width: c.width * twin.size, space: gap, was: old.indexOf(twin) };
    }
    // The same word with other punctuation keeps its style; the punctuation is plain.
    const like = close.get(bare(w))?.[0];
    const styled = like?.glyphs.find((g) => /[\p{L}\d]/u.test(g.s)) ?? plain;
    const core = like ? /^([^\p{L}\d+#]*)(.*?)([^\p{L}\d+#]*)$/u.exec(w)! : null;
    const parts: [string, PdfFont][] = core ? [[core[1]!, main], [core[2]!, styled.font], [core[3]!, main]] : [[w, main]];
    const runs: Run[] = [];
    let width = 0;
    for (const [part, font] of parts) {
      if (!part) continue;
      const enc = encode(part, font, family(font), page);
      if (Array.isArray(enc)) { enc.forEach((c) => missing.add(c)); continue; }
      runs.push(...enc.runs); width += enc.width;
    }
    return { text: w, runs, size: styled.size, color: styled.color, width: width * styled.size, space: gap };
  });
  if (missing.size) return { kind: 'letters', letters: [...missing] };
  // Neighbours that stay neighbours keep the exact gap they had.
  words.forEach((w, i) => {
    const next = words[i + 1];
    if (w.was === undefined || next?.was !== w.was + 1) return;
    const a = old[w.was]!, z = old[next.was]!;
    if (Math.abs(a.y - z.y) < 0.6 && (!flush || a.y === b.lines.at(-1)!.y)) w.space = z.x - a.end;
  });
  const left = b.lines[0]!.x, max = b.right - left + 0.5;
  // Greedy, as word processors do it. `tight` is how much of each word gap may be given up.
  const breakUp = (tight: number): Placed[][] => {
    const rows: Placed[][] = [[]];
    let used = 0;
    for (const [i, w] of words.entries()) {
      if (heads.has(i)) { rows.push([w]); used = w.width; continue; }
      const row = rows.at(-1)!, space = (row.at(-1)?.space ?? 0) * (1 - tight);
      if (row.length && used + space + w.width > max) { rows.push([w]); used = w.width; } else { used += space + w.width; row.push(w); }
    }
    return rows;
  };
  let lines = breakUp(0);
  // One word spilling over isn't worth a row when the gaps can absorb it.
  for (const tight of [0.06, 0.1, 0.14, SQUEEZE]) {
    const last = lines.at(-1)!, filled = last.reduce((t, w) => t + w.width + w.space, 0) / max;
    if (lines.length === 1 || (lines.length <= maxRows && filled > 0.3)) break;
    const tighter = breakUp(tight);
    if (tighter.length < lines.length) { lines = tighter; break; }
  }
  for (const row of lines) {
    const natural = row.reduce((t, w, i) => t + w.width + (i < row.length - 1 ? w.space : 0), 0), over = natural - max;
    const gapsHere = row.slice(0, -1).reduce((t, w) => t + w.space, 0);
    if (over > 0 && gapsHere > 0) row.forEach((w) => { w.space *= 1 - over / gapsHere; });
  }
  if (lines.length > maxRows) return { kind: 'length', count: lines.length, allowed: b.lines.length };
  // Match text that was set flush on the right.
  const begins = new Set([...heads].map((i) => words[i])), names = new Set([...named].map((i) => words[i])), opens = lines.flatMap((row, k) => (begins.has(row[0]) ? [k] : [])), titles = opens.filter((k) => names.has(lines[k]![0])), starts = opens.filter((k) => !titles.includes(k));
  if (flush) for (const [k, row] of lines.slice(0, -1).entries()) {
    if (opens.includes(k + 1)) continue;
    const natural = row.reduce((s, w) => s + w.width, 0);
    const space = (b.right - left - natural) / Math.max(1, row.length - 1);
    if (space < gap * 1.7) row.forEach((w) => { w.space = space; });
  }
  const end = lines.at(-1)!.reduce((t, w, i, row) => t + w.width + (i < row.length - 1 ? w.space : 0), 0);
  return { lines, loose: !mark && lines.length > b.lines.length && end < max * 0.25, ...(mark ? { mark, starts } : {}), ...(title ? { titles, title } : {}) };
}

const f = (v: number): string => String(Math.round(v * 10000) / 10000);
/** New words for one line, and the baseline each of their rows goes on. */
export interface Placement { bullet: Bullet; lines: Placed[][]; ys: number[]; /** Rows that begin a bullet of their own, and the mark they get. */ starts?: number[]; mark?: Mark; /** Rows that name a new project. */ titles?: number[]; title?: Title }
/** How far whatever stood at this height moves, up being positive. */
export type Shift = (y: number) => number;
/** Writes the edits for one page into the document. Every edit must already have been laid out and given its place. */
export function writeEdits(doc: PDFDocument, page: PageText, edits: Placement[], shift: Shift): void {
  const gone = new Map<number, Set<number>>();
  let added = '';
  for (const { bullet, lines, ys, starts, mark, titles, title } of edits) {
    for (const l of bullet.lines) {
      const a = l.x - 0.5, z = l.end + 0.5, own = new Set(l.words.flatMap((w) => w.glyphs));
      // Spaces between the old words go too, and the ones Word leaves after the last, or they would end up inside the new words in copied text.
      const beyond = Math.min(...page.glyphs.filter((gl) => Math.abs(gl.y - l.y) < 0.6 && gl.x >= z && gl.s.trim()).map((gl) => gl.x));
      for (const gl of page.glyphs) if (own.has(gl) || (Math.abs(gl.y - l.y) < 0.6 && gl.x >= a && gl.x < (gl.s.trim() ? z : beyond))) {
        if (!gone.has(gl.op)) gone.set(gl.op, new Set());
        gone.get(gl.op)!.add(gl.n);
      }
    }
    if (mark) for (const k of starts ?? []) added += mark(ys[k]!);
    lines.forEach((row, k) => {
      let x = title && titles?.includes(k) ? title.x : (bullet.lines[k] ?? bullet.lines.at(-1)!).x;
      row.forEach((w, i) => {
        const hex = (c: number, font: PdfFont): string => c.toString(16).padStart(font.bytes * 2, '0');
        const drawn = w.runs.map((r, n) => {
          const space = n === w.runs.length - 1 && i < row.length - 1 ? r.font.codes.get(' ') : undefined;
          return `${r.rise ? `${f(r.rise)} Ts ` : ''}/${r.font.key} ${f(r.size ?? w.size)} Tf [${r.codes.map((c) => `${c.kern ? f(c.kern) : ''}<${hex(c.code, r.font)}>`).join('')}${space === undefined ? '' : `<${hex(space, r.font)}>`}] TJ${r.rise ? ' 0 Ts' : ''}`;
        }).join(' ');
        added += `BT ${w.color} 1 0 0 1 ${f(x)} ${f(ys[k]!)} Tm ${drawn} ET\n`;
        x += w.width + w.space;
      });
    });
  }
  const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const m6 = (m: Matrix): string => m.map((v) => String(Math.round(v * 1e6) / 1e6)).join(' ');
  /** A move down the page, said in the coordinates in force at that point. */
  const local = (ctm: Matrix, dy: number): Matrix => mul(mul(ctm, [1, 0, 0, 1, 0, dy]), invert(ctm));
  const before = new Map<number, string>(), after = new Map<number, string>(), instead = new Map<number, string>();
  for (const s of page.shapes) {
    // A frame around the whole page, or a line down its side, stays where it is.
    const top = shift(s.y1), low = shift(s.y0), dy = shift((s.y0 + s.y1) / 2);
    if (!dy || ((top !== low || top !== dy) && s.y1 - s.y0 > 40)) continue;
    before.set(s.from, `${m6(local(s.ctm, dy))} cm\n`); after.set(s.to, `\n${m6(local(s.ctm, -dy))} cm\n`);
  }
  let astray = false;
  page.ops.forEach((op, index) => {
    if (['Td', 'TD', 'Tm', 'T*', 'BT'].includes(op.op)) astray = false;
    const at = page.shown.get(index), numbers = gone.get(index);
    if (!at) return;
    const dy = shift(at.y);
    if (!dy && !astray && !numbers) return;
    let body = numbers ? withoutLetters(op, page, index, numbers) : '';
    if (dy || astray) {
      const args = op.op === '"' ? op.args.slice(2) : op.args;
      if (!body) body = op.op === 'TJ' || op.op === 'Tj' ? latin(page.src, op) : `${op.op === '"' ? `${f((op.args[0] as { v: number }).v)} Tw ${f((op.args[1] as { v: number }).v)} Tc ` : ''}[${args.map((a) => a.t === 'str' ? `<${a.v.map((c) => c.toString(16).padStart(2, '0')).join('')}>` : '').join('')}] TJ`;
      else body = body.replace(/^(.*?)T\* /, '$1');
      body = `${m6(mul(at.tm, local(at.ctm, dy)))} Tm ${body} ${m6(at.tlm)} Tm`;
      astray = true;
    }
    instead.set(index, body);
  });
  const chunks: Uint8Array[] = [];
  let at = 0;
  page.ops.forEach((op, index) => {
    const a = before.get(index), i = instead.get(index), z = after.get(index);
    if (a === undefined && i === undefined && z === undefined) return;
    chunks.push(page.src.subarray(at, op.start));
    // Files may leave no space between two instructions.
    chunks.push(enc(`\n${a ?? ''}`));
    chunks.push(i === undefined ? page.src.subarray(op.start, op.end) : enc(i));
    if (z !== undefined) chunks.push(enc(z));
    chunks.push(enc('\n'));
    at = op.end;
  });
  chunks.push(page.src.subarray(at));
  // Drawn last, in plain page coordinates whatever the page's own scaling was.
  const all = [enc('q\n'), ...chunks, enc(`\nQ\nq 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr\n${added}Q\n`)];
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  const node = doc.getPage(page.index).node;
  node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(out)));
  // Links go along with their words.
  const links = node.Annots();
  if (links) for (const r of links.asArray()) {
    const link = doc.context.lookup(r);
    if (!(link instanceof PDFDict)) continue;
    for (const key of ['Rect', 'QuadPoints']) {
      const box = doc.context.lookup(link.get(PDFName.of(key)));
      if (!(box instanceof PDFArray)) continue;
      const v = box.asArray().map((x) => num(doc.context.lookup(x)) ?? 0), dy = shift((v[1]! + v[key === 'Rect' ? 3 : 7]!) / 2);
      if (dy) link.set(PDFName.of(key), doc.context.obj(v.map((n, i) => (i % 2 ? n + dy : n))));
    }
  }
}
const latin = (src: Uint8Array, op: Op): string => { let s = ''; for (let i = op.start; i < op.end; i++) s += String.fromCharCode(src[i]!); return s; };
const invert = (m: Matrix): Matrix => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};

/** The same instruction with some letters replaced by blank movement of equal width. */
function withoutLetters(o: Op, page: PageText, index: number, numbers: Set<number>): string {
  const items = o.op === 'TJ' ? (o.args[0]?.t === 'arr' ? o.args[0].v : []) : o.args.filter((a) => a.t === 'str');
  const font = page.glyphs.find((gl) => gl.op === index)!.font;
  let count = 0, body = '';
  for (const it of items) {
    if (it.t === 'num') { body += ` ${f(it.v)} `; continue; }
    if (it.t !== 'str') continue;
    for (let i = 0; i + font.bytes <= it.v.length; i += font.bytes) {
      const code = font.bytes === 2 ? it.v[i]! * 256 + it.v[i + 1]! : it.v[i]!;
      body += numbers.has(count++) ? ` ${f(-font.width(code))} ` : `<${code.toString(16).padStart(font.bytes * 2, '0')}>`;
    }
  }
  const lead = o.op === "'" ? 'T* ' : o.op === '"' ? `${f((o.args[0] as { v: number }).v)} Tw ${f((o.args[1] as { v: number }).v)} Tc T* ` : '';
  return `${lead}[${body}] TJ`;
}

/** The letters a resume line can need. */
const LETTERS = [...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)), ...'“”‘’–—•éèêëáàâäãåçñóòôöõøíìîïúùûüÉÁÖÜßæ×±≥≤°→'];

/** Adds a complete font to a page, ready for `layOut` to borrow letters from. Only letters it uses count. */
export async function addWholeFont(doc: PDFDocument, page: PageText, like: PdfFont, bytes: Uint8Array): Promise<PdfFont | null> {
  let font;
  try { font = await doc.embedFont(bytes, { subset: true, features: { liga: false, kern: false } }); } catch { return null; }
  const have = new Set(font.getCharacterSet());
  const key = `NJ${page.fonts.size}`;
  const widths = new Map<number, number>();
  const out: PdfFont = { key, name: `${like.name}+whole`, bytes: 2, bold: like.bold, italic: like.italic, text: new Map(), codes: new Map(), kerns: new Map(), width: (c) => widths.get(c) ?? 0 };
  for (const s of LETTERS) {
    if (!have.has(s.codePointAt(0)!)) continue;
    const code = parseInt(font.encodeText(s).asString(), 16);
    out.codes.set(s, code); out.text.set(code, s); widths.set(code, font.widthOfTextAtSize(s, 1000));
  }
  doc.getPage(page.index).node.setFontDictionary(PDFName.of(key), font.ref);
  page.fonts.set(key, out);
  return out;
}
