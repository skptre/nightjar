import { describe, expect, it } from 'vitest';
import { mirror } from './mirror';
import { TEX } from './tex';
import { belongs, kindOf, writeSource } from './source';
import { readEntry, replaceEntry } from './zip';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s), text = (b: Uint8Array): string => new TextDecoder().decode(b);
const L = (...all: string[]): { id: string; text: string }[] => all.map((t, i) => ({ id: `b${String(i)}`, text: t }));
const W = (o: Record<string, string>): Map<string, string> => new Map(Object.entries(o));

/** Written the way common templates are: custom commands, bold inside lines, comments, escapes. */
const RESUME = String.raw`\documentclass[letterpaper,11pt]{article}
\usepackage[hidelinks]{hyperref}
\newcommand{\resumeItem}[1]{\item\small{{#1 \vspace{-2pt}}}}
\newcommand{\resumeSubheading}[4]{\textbf{#1} & #2 \\ \textit{#3} & #4}
\begin{document}
\begin{center}\textbf{\Huge \scshape Ana Reyes} \\ \vspace{1pt} \small 555-0100 $|$ \href{mailto:ana@example.com}{\underline{ana@example.com}}\end{center}
\section{Experience}
  \resumeSubheading{Student Developer}{May 2025 -- Dec 2025}{Campus Dining}{Columbus, OH}
    \resumeItemListStart
      \resumeItem{Made an app for \textbf{shift swaps}.}
      \resumeItem{Cut nightly build time by 40\% (from 42 to 9 minutes) % the big one
        by caching \textbf{Docker} layers in \emph{GitHub Actions}.}
      \resumeItem{Saved \$6,400 \& closed $\sim$25 tickets a week in C\# and R\&D's ` + '``legacy\'\'' + String.raw` tool.}
      \item Wrote tests for Jos\'e's na\"{\i}ve parser --- 60 of them.
    \resumeItemListEnd
\section{Skills}
  \textbf{Languages}{: Go, Python, C++, SQL} \\
  \textbf{Tools}: Docker, Git
\end{document}
`;
const LINES = L('Made an app for shift swaps.', 'Cut nightly build time by 40% (from 42 to 9 minutes) by caching Docker layers in GitHub Actions.', 'Saved $6,400 & closed ∼25 tickets a week in C# and R&D’s “legacy” tool.', 'Languages: Go, Python, C++, SQL', 'Tools: Docker, Git');

describe('LaTeX', () => {
  const run = (o: Record<string, string>): { source: string; done: string[]; missed: string[] } => mirror(RESUME, TEX, LINES, W(o));
  it('changes only the words that changed, and keeps the bold', () => {
    const out = run({ b0: 'Built an app for shift swaps that about 40 people used.' });
    expect(out.missed).toEqual([]);
    expect(out.source).toBe(RESUME.replace(String.raw`Made an app for \textbf{shift swaps}.`, String.raw`Built an app for \textbf{shift swaps that about 40 people used.}`));
  });
  it('reads across comments, line breaks and escapes', () => {
    const out = run({ b1: 'Cut nightly build time by 40% by caching Docker layers in GitHub Actions.' });
    expect(out.missed).toEqual([]);
    expect(out.source).toContain('% the big one'); expect(out.source).toContain(String.raw`\textbf{Docker} layers in \emph{GitHub Actions}.}`); expect(out.source).not.toContain('from 42');
  });
  it('escapes what LaTeX would trip over', () => {
    const out = run({ b2: 'Saved $6,400 & closed ∼25 tickets a week in C# and R&D’s “legacy” tool, 100% on time_now.' });
    expect(out.missed).toEqual([]); expect(out.source).toContain(String.raw`100\% on time\_now.`); expect(out.source).toContain(String.raw`$\sim$25`);
  });
  it('reorders a skills line inside its own braces', () => {
    const out = run({ b3: 'Languages: Python, Go, C++, SQL', b4: 'Tools: Git, Docker' });
    expect(out.missed).toEqual([]); expect(out.source).toMatch(/\\textbf\{Languages\}\{: .*Python.*\}/); expect(out.done).toEqual(['b3', 'b4']);
  });
  it('makes several changes at once and touches nothing else', () => {
    const out = run({ b0: 'Built a shift app.', b1: 'Cut build time from 42 to 9 minutes by caching Docker layers.', b4: 'Tools: Docker, Git, Linux' });
    expect(out.missed).toEqual([]);
    const lines = out.source.split('\n'), old = RESUME.split('\n');
    expect(lines.slice(0, 9)).toEqual(old.slice(0, 9)); expect(lines.at(-2)).toBe('\\end{document}');
  });
  it('says so when it can’t find a line, or can’t tell which one is meant', () => {
    expect(mirror(RESUME, TEX, L('Not in this file at all.'), W({ b0: 'Something else.' }))).toMatchObject({ missed: ['b0'], source: RESUME });
    const twice = '\\begin{document}\\item First thing here. \\item Same line. \\item Same line.\\end{document}';
    expect(mirror(twice, TEX, L('First thing here.', 'Same line.', 'Same line.'), W({ b2: 'Other line.' })).source).toBe('\\begin{document}\\item First thing here. \\item Same line. \\item Other line.\\end{document}');
  });
  it('finds a line cut by a hyphen at the end of a row', () => expect(mirror('\\begin{document}\\item Implemented a parser.\\end{document}', TEX, L('Imple-mented a parser.'), W({ b0: 'Wrote a parser.' })).source).toContain('\\item Wrote a parser.'));
  it('survives any mix of edits: what was asked for is what the file says', () => {
    // A small fixed random walk over word changes. The read-back in mirror() decides, so nothing may be missed.
    let seed = 7; const roll = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const extra = ['Rust', '50%', 'R&D', '$3', 'the', '“quoted”', 'C#', 'a_b', 'long–dash', '{x}', '~5'];
    for (let k = 0; k < 300; k++) {
      const l = LINES[roll(LINES.length)]!, words = l.text.split(' ');
      for (let e = 0; e <= roll(4); e++) { const i = roll(words.length); const how = roll(3); if (how === 0 && words.length > 2) words.splice(i, 1); else if (how === 1) words.splice(i, 0, extra[roll(extra.length)]!); else words[i] = extra[roll(extra.length)]!; }
      const want = words.join(' '); if (want === l.text) continue;
      const out = run({ [l.id]: want });
      expect({ want, missed: out.missed }).toEqual({ want, missed: [] });
      expect((out.source.match(/(?<!\\)\{/g) ?? []).length).toBe((out.source.match(/(?<!\\)\}/g) ?? []).length);
    }
  });
});

/** A .docx is a ZIP. This makes one the plain way, stored without compression. */
async function docx(xml: string): Promise<Uint8Array> {
  const files: [string, string][] = [['[Content_Types].xml', '<Types/>'], ['word/document.xml', 'x'], ['word/styles.xml', '<w:styles>keep me</w:styles>']];
  const parts: number[] = [], dir: number[] = [], le = (n: number, k: number): number[] => Array.from({ length: k }, (_, i) => (n >>> (8 * i)) & 255);
  for (const [name, body] of files) {
    const at = parts.length, n = [...bytes(name)], b = [...bytes(body)], meta = [...le(20, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(0, 4), ...le(b.length, 4), ...le(b.length, 4), ...le(n.length, 2), ...le(0, 2)];
    parts.push(...le(0x04034b50, 4), ...meta, ...n, ...b); dir.push(...le(0x02014b50, 4), ...le(20, 2), ...meta, ...le(0, 10), ...le(at, 4), ...n);
  }
  const zip = new Uint8Array([...parts, ...dir, ...le(0x06054b50, 4), ...le(0, 4), ...le(3, 2), ...le(3, 2), ...le(dir.length, 4), ...le(parts.length, 4), ...le(0, 2)]);
  return replaceEntry(zip, 'word/document.xml', bytes(xml));
}
const p = (...runs: string[]): string => `<w:p><w:pPr><w:numPr/></w:pPr>${runs.join('')}</w:p>`, r = (t: string, look = ''): string => `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t>${t}</w:t></w:r>`;
const XML = `<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>${p(r('Student Developer', '<w:b/>'))}${p(r('Ma'), r('de an app for ').replace('<w:t>', '<w:t xml:space="preserve">'), r('shift swaps', '<w:b/>'), r('.'))}${p(r('R&amp;D costs &lt; $5'), '<w:r><w:delText>old words</w:delText></w:r>', r(' a day.').replace('<w:t>', '<w:t xml:space="preserve">'))}${p(r('Tools: Docker, Git'))}</w:body></w:document>`;

describe('Word', () => {
  const lines = L('Made an app for shift swaps.', 'R&D costs < $5 a day.', 'Tools: Docker, Git');
  it('knows its files by name', () => expect(['a.docx', 'CV.TEX', 'a.doc', 'a.pdf'].map(kindOf)).toEqual(['word', 'latex', null, null]));
  it('changes words across runs, keeps their look, and leaves every other file alone', async () => {
    const file = await docx(XML), out = await writeSource('word', file, lines, W({ b0: 'Built an app for shift swaps that 40 people used.', b1: 'R&D costs < $5 a week.' }));
    expect(out.missed).toEqual([]);
    const xml = text((await readEntry(out.bytes, 'word/document.xml'))!);
    expect(xml).toContain('<w:rPr><w:b/></w:rPr><w:t>shift swaps that 40 people used.</w:t>'); expect(xml).toContain('R&amp;D costs &lt; $5'); expect(xml).toContain('<w:delText>old words</w:delText>');
    expect(xml.replace(/<w:t[^>]*>[^<]*<\/w:t>/g, '')).toBe(XML.replace(/<w:t[^>]*>[^<]*<\/w:t>/g, ''));
    expect(text((await readEntry(out.bytes, 'word/styles.xml'))!)).toBe('<w:styles>keep me</w:styles>');
  });
  it('keeps the space at the edge of a run', async () => {
    const out = await writeSource('word', await docx(XML), lines, W({ b2: 'Tools: Git, Docker' }));
    expect(out.missed).toEqual([]);
  });
  it('tells whether a file is this resume', async () => {
    expect(await belongs('word', await docx(XML), lines)).toBe(true);
    expect(await belongs('word', await docx(XML), L('Something from another resume.', 'And one more line.'))).toBe(false);
    expect(await belongs('latex', bytes(RESUME), LINES)).toBe(true);
    await expect(belongs('word', bytes('not a zip'), lines)).rejects.toThrow();
  });
});
