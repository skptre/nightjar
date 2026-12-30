/** Reads LaTeX as the letters it draws. It never runs anything: commands are skipped, and what they hold is read. */
import type { Format, Glyph } from './mirror';

const NAMED: Record<string, string> = {
  textasciitilde: '~', textbackslash: '\\', textbar: '|', textless: '<', textgreater: '>', textendash: '–', textemdash: '—', textquotesingle: "'", ldots: '…', dots: '…', textregistered: '®', texttrademark: '™', textdegree: '°', textbullet: '•',
  sim: '~', approx: '≈', times: '×', pm: '±', rightarrow: '→', to: '→', leq: '≤', le: '≤', geq: '≥', ge: '≥', cdot: '·', mu: 'μ', degree: '°', bullet: '•', ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', aa: 'å', AA: 'Å', l: 'ł', LaTeX: 'LaTeX', TeX: 'TeX', quad: ' ', qquad: ' ', newline: ' ', par: ' ', hfill: ' ', item: ' ', and: ' ',
};
/** Commands whose first argument is an address, a size or a name, never words on the page. */
const UNSEEN = new Set(['href', 'hyperref', 'url', 'vspace', 'hspace', 'label', 'ref', 'cite', 'input', 'include', 'includegraphics', 'color', 'textcolor', 'definecolor', 'fontsize', 'setlength', 'addtolength', 'begin', 'end', 'usepackage', 'documentclass', 'pagestyle', 'thispagestyle', 'fontfamily', 'selectfont', 'rule', 'raisebox', 'newcommand', 'renewcommand', 'providecommand']);
const ACCENTS: Record<string, string> = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', c: '\u0327', v: '\u030c', u: '\u0306', '=': '\u0304', '.': '\u0307', H: '\u030b', k: '\u0328', r: '\u030a' };

/** The end of a `{…}` or `[…]` that opens at `i`. */
function close(s: string, i: number): number {
  const open = s[i]!, shut = open === '{' ? '}' : ']';
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === '\\') { k++; continue; }
    if (s[k] === '%') { while (k < s.length && s[k] !== '\n') k++; continue; }
    if (s[k] === open) depth++; else if (s[k] === shut && --depth === 0) return k + 1;
  }
  return s.length;
}

function read(s: string): Glyph[] {
  const out: Glyph[] = [];
  const put = (char: string, from: number, to: number): void => { out.push({ char, from, to }); };
  const start = s.indexOf('\\begin{document}');
  let i = start < 0 ? 0 : start + 16;
  const stop = s.indexOf('\\end{document}', i), end = stop < 0 ? s.length : stop;
  const skip = (k: number): number => { let j = k; while (/[ \t]/.test(s[j] ?? '')) j++; return j; };
  let math = false;
  while (i < end) {
    const c = s[i]!;
    if (c === '%') { while (i < end && s[i] !== '\n') i++; i++; while (/[ \t]/.test(s[i] ?? '')) i++; continue; }
    if (c === '\\') {
      const word = /^\\([A-Za-z]+)\*?/.exec(s.slice(i, i + 60));
      if (!word) {
        const n = s[i + 1] ?? '';
        if (n === '\\') { let k = i + 2; if (s[skip(k)] === '[') k = close(s, skip(k)); put(' ', i, k); i = k; continue; }
        if (ACCENTS[n]) {
          const m = /^\\.\s*(?:\{(\\?[A-Za-z])\}|(\\?[A-Za-z]))/.exec(s.slice(i, i + 12));
          if (m) { put(`${(m[1] ?? m[2])!.replace('\\', '')}${ACCENTS[n]}`.normalize('NFC'), i, i + m[0].length); i += m[0].length; continue; }
        }
        if (/[%&$#_{}]/.test(n)) put(n, i, i + 2); else if (/[ ,;:!]/.test(n)) { if (n === ' ' || n === ',') put(' ', i, i + 2); }
        else if (n === '(' || n === ')' || n === '[' || n === ']') math = n === '(' || n === '[';
        i += 2; continue;
      }
      const name = word[1]!; let k = i + word[0].length;
      if (ACCENTS[name] && name.length === 1) {
        const m = /^\s*\{([A-Za-z])\}/.exec(s.slice(k, k + 8));
        if (m) { put(`${m[1]!}${ACCENTS[name]}`.normalize('NFC'), i, k + m[0].length); i = k + m[0].length; continue; }
      }
      if (NAMED[name] !== undefined) {
        // An empty pair after it, or one space, belongs to the command.
        if (s.startsWith('{}', k)) k += 2; else if (s[k] === ' ') k++;
        const text = NAMED[name]; if (text.length === 1) put(text, i, k); else for (const ch of text) put(ch, i, k);
        i = k; continue;
      }
      if (UNSEEN.has(name)) {
        let j = skip(k); while (s[j] === '[') j = skip(close(s, j));
        if (s[j] === '{') k = close(s, j);
        if (/^(re|provide)?newcommand$|^renewcommand$|^setlength$|^addtolength$|^definecolor$/.test(name)) { for (j = skip(k); s[j] === '{' || s[j] === '['; j = skip(k)) k = close(s, j); }
      } else { const j = skip(k); if (s[j] === '[') k = close(s, j); }
      // `\textbf` holds words; `\bfseries` only has a space after it.
      i = k; if (s[i] !== '{') while (/[ \t]/.test(s[i] ?? '')) i++;
      continue;
    }
    if (c === '$') { math = !math; i++; if (s[i] === '$') i++; continue; }
    if (c === '{') { i++; continue; }
    // Two arguments side by side are two things on the page, unless the second only carries on: `{Languages}{: Go}`.
    if (c === '}') { i++; const next = skip(i); if (s[next] === '{' && /[\p{L}\p{N}\\$]/u.test(s[next + 1] ?? '')) put(' ', i, i); continue; }
    if (c === '~' || c === '&') { put(' ', i, i + 1); i++; continue; }
    if (math && (c === '^' || c === '_')) { i++; continue; }
    if (/\s/.test(c)) { const from = i; while (i < end && /\s/.test(s[i]!)) i++; put(' ', from, i); continue; }
    if (s.startsWith('---', i)) { put('—', i, i + 3); i += 3; continue; }
    if (s.startsWith('--', i)) { put('–', i, i + 2); i += 2; continue; }
    if (s.startsWith('``', i)) { put('“', i, i + 2); i += 2; continue; }
    if (s.startsWith("''", i)) { put('”', i, i + 2); i += 2; continue; }
    if (c === '`') { put('‘', i, i + 1); i++; continue; }
    if (c === "'") { put('’', i, i + 1); i++; continue; }
    const point = String.fromCodePoint(s.codePointAt(i)!);
    put(point, i, i + point.length); i += point.length;
  }
  return out;
}

const ESCAPES: Record<string, string> = { '∼': '$\\sim$', '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '<': '\\textless{}', '>': '\\textgreater{}', '|': '\\textbar{}', '–': '--', '—': '---', '“': '``', '”': "''", '‘': '`', '’': "'", '×': '$\\times$', '≈': '$\\approx$', '±': '$\\pm$', '→': '$\\rightarrow$', '≤': '$\\leq$', '≥': '$\\geq$', '…': '\\ldots{}', '°': '\\textdegree{}' };
const write = (words: string): string => [...words].map((c) => (/[%&$#_{}]/.test(c) ? `\\${c}` : ESCAPES[c] ?? c)).join('');

export const TEX: Format = { read, write };
