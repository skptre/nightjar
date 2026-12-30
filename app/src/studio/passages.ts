/*
 * Finds, in the files someone added about one job or project, the sentences that state
 * a result of it: a number that came of the work, said as theirs. No AI: words and
 * numbers only. Tested on 41 public reports it had not seen (research, hardware,
 * business, class projects), it put the report's main result in its top five 9 times in 10
 * (.claude/research/apply-studio/files/FILE-SEARCH.md); the person always decides.
 */
import type { Material } from './materials';

export interface Passage { text: string; from: string; material: string; score: number }

const STOP = new Set('a an and are as at be been but by can did do for from had has have how i if in into is it its may more most no not of on or our so such than that the their them then there these they this to too was we were what when which while who will with within would you your also both each other using used use based via make made build built design designed develop developed create created work project study studied model test tested new large small'.split(' '));
const stem = (w: string): string => { for (const s of ['ations', 'ation', 'izing', 'ized', 'ising', 'ing', 'ies', 'ers', 'er', 'ed', 'es', 's', 'al', 'ly']) if (w.endsWith(s) && w.length - s.length >= 4) return w.slice(0, -s.length); return w; };
const toks = (t: string): string[] => (t.toLowerCase().match(/[a-z][a-z0-9+#]+/g) ?? []).filter((w) => !STOP.has(w) && w.length > 2).map(stem);
const flat = (t: string): string => t.replace(/-\n(?=[a-z])/g, '').replace(/\s+/g, ' ');
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (let s of flat(text).split(/(?<=[.!?])\s+(?=[A-Z(\[•])/)) { while (s.length > 420) { out.push(s.slice(0, 420)); s = s.slice(420); } out.push(s); }
  return out;
}
const NUM = /(?<![\w.])[~$±+-]?\d[\d,.]*\s?(?:%|percent|percentage points?|pp\b|times\b|fold|x\b|×|points\b|hours?\b|minutes?\b|seconds?\b|ms\b|mm\b|cm\b|kg\b|g\b|MPa|GPa|nm\b|dB|V\b|W\b|users\b|people\b|participants\b|students\b|m2)|\$\s?\d|(?<![\w.])0?\.\d{2,}/g;
const GOOD = /\b(achiev\w*|accura\w*|improv\w*|reduc\w*|increas\w*|decreas\w*|outperform\w*|reach\w*|result\w*|found|find|show\w*|obtain\w*|efficien\w*|highest|best|higher|lower|faster|saved?|saving|cut|gain\w*|perform\w*|success\w*|overall|demonstrat\w*|yield\w*|average|total|up to|agreed|reported)\b/gi;
const OWN = /\b(we|our|us|i|my|this (?:work|paper|study|project)|the (?:proposed|prototype|system|final))\b/i;
const CITE = /\[\d+(?:[,–-]\s?\d+)*\]|\bet al\b|\((?:[A-Z][a-z]+[^()]{0,40})\d{4}[a-z]?\)|reported by|according to|previous(?:ly)? (?:work|stud)/;
const CAP = /\b(?:Fig(?:ure|\.)?|Table)\s?\d+\s?[:.]/i;
const END = /\b(in conclusion|conclusions?|in summary|to summarize|we (?:have )?(?:shown|demonstrated|presented)|overall|our results|results show)\b/i;
const SETUP = /\b(learning rate|epochs?|batch|sampl(?:ed|ing) (?:at|rate)|split|training set|set to|consists? of|limitation|future work|dataset (?:contains|consists)|purchased|heated|stirred|diameter|thickness of|significan(?:ce|t) level|threshold)\b/i;
const W = { num: 1.5, good: 0.9, own: 0.8, cite: -1.3, cap: -1.0, table: -3.0, end: 1.2, late: 0.8, topic: 2.2, long: -0.5, setup: -1.0, rep: 0.9 };
const count = (re: RegExp, s: string): number => (s.match(re) ?? []).length;
const FIGURE = /\d+(?:\.\d+)?\s?(?:%|percent)|\d+\.\d+/g;

class Rarity {
  private df = new Map<string, number>(); private n: number;
  constructor(texts: readonly string[]) { this.n = texts.length; for (const t of texts) for (const w of new Set(toks(t))) this.df.set(w, (this.df.get(w) ?? 0) + 1); }
  of(w: string): number { return Math.log(1 + this.n / (1 + (this.df.get(w) ?? 0))); }
}

/** How much of the job's own words a file really uses, 0 to 1: a report about it uses many, homework from another class almost none. */
const counted = new Map<string, { c: Map<string, number>; n: number }>();
export function aboutness(about: string, text: string, rare: Rarity): number {
  const q = new Set(toks(about));
  let seen = counted.get(text);
  if (!seen) {
    const c = new Map<string, number>(); let n = 0;
    for (const w of toks(text)) { c.set(w, (c.get(w) ?? 0) + 1); n++; }
    seen = { c, n }; if (counted.size > 40) counted.clear(); counted.set(text, seen);
  }
  const { c, n } = seen;
  const tot = [...q].reduce((s, w) => s + rare.of(w), 0) || 1;
  return [...q].reduce((s, w) => s + rare.of(w) * Math.min(1, ((c.get(w) ?? 0) / (n || 1)) * 400), 0) / tot;
}
/** Below this a file is about something else. On the held-out reports about 1 in 100 unrelated files got through, and 3 in 4 to 19 in 20 of the right ones did, depending on wording. */
export const ABOUT = 0.3;

/** Which of the resume's jobs or projects a file is most likely about, or '' when none clearly. */
export function guessEntry(text: string, entries: readonly { entry: string; lines: readonly string[] }[]): string {
  const rare = new Rarity([text, ...entries.map((e) => `${e.entry} ${e.lines.join(' ')}`)]);
  const scored = entries.map((e) => ({ entry: e.entry, s: aboutness(`${e.entry} ${e.lines.join(' ')}`, text, rare) })).sort((a, b) => b.s - a.s);
  return scored[0] && scored[0].s >= ABOUT && scored[0].s > (scored[1]?.s ?? 0) * 1.15 ? scored[0].entry : '';
}

/**
 * The best sentences for one line: from files placed on its job or project, and from
 * unplaced ones that are clearly about it. Only sentences that bring a figure the line
 * doesn't already have.
 */
/** Everything about a file's sentences that doesn't depend on the line asked about, worked out once per file. */
interface Prepared { sentences: { text: string; toks: Set<string>; figs: string[]; base: number }[]; rare: Rarity }
const prepared = new Map<string, Prepared>();
function prepare(m: Material): Prepared {
  const key = `${m.id}:${String(m.text.length)}`;
  let p = prepared.get(key);
  if (p) return p;
  const S = sentences(m.text), N = S.length;
  const figures = new Map<string, number>(); for (const s of S) for (const x of new Set(s.match(FIGURE) ?? [])) figures.set(x, (figures.get(x) ?? 0) + 1);
  const out: Prepared['sentences'] = [];
  S.forEach((s, i) => {
    const nums = s.match(NUM) ?? [];
    if (!nums.length || s.length < 35) return;
    const figs = s.match(FIGURE) ?? [], T = s.split(/\s+/), dig = T.filter((x) => /^[\W\d.]*\d[\W\d.]*$/.test(x)).length / T.length;
    const base = W.num * Math.min(2, nums.length) / 2 + W.good * Math.min(3, count(GOOD, s)) / 1.5 + W.own * Number(OWN.test(s)) + W.cite * Number(CITE.test(s)) + W.cap * Number(CAP.test(s))
      + W.table * Number(dig > 0.28) + W.end * Number(END.test(s)) + W.late * (i / N) + W.setup * Number(SETUP.test(s)) + W.long * Number(s.length > 380)
      + W.rep * Number(Math.max(0, ...figs.map((x) => figures.get(x) ?? 0)) > 1);
    out.push({ text: s.trim(), toks: new Set(toks(s)), figs, base });
  });
  p = { sentences: out, rare: new Rarity(S) };
  if (prepared.size > 40) prepared.clear();
  prepared.set(key, p);
  return p;
}

/**
 * The best sentences for one line: from files placed on its job or project, and from
 * unplaced ones that are clearly about it. Only sentences that bring a figure the line
 * doesn't already have.
 */
export function passagesFor(line: { text: string; entry: string }, materials: readonly Material[], most = 2): Passage[] {
  const own = materials.filter((m) => m.entry === line.entry || !m.entry);
  if (!own.length) return [];
  const has = new Set(line.text.match(FIGURE) ?? []);
  const found: Passage[] = [];
  for (const m of own) {
    const { sentences: S, rare } = prepare(m);
    if (!m.entry && aboutness(`${line.entry} ${line.text}`, m.text, rare) < ABOUT) continue;
    const q = new Set(toks(`${line.entry} ${line.text}`)), tot = [...q].reduce((s, w) => s + rare.of(w), 0) || 1;
    for (const s of S) {
      if (s.figs.length && s.figs.every((x) => has.has(x))) continue; // nothing the line doesn't say
      const topic = [...s.toks].filter((w) => q.has(w)).reduce((a, w) => a + rare.of(w), 0) / tot;
      found.push({ text: s.text, from: m.name, material: m.id, score: s.base + W.topic * topic });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const out: Passage[] = [], seen: Set<string>[] = [];
  for (const p of found) {
    const t = new Set(toks(p.text));
    if (seen.some((u) => [...t].filter((w) => u.has(w)).length / (new Set([...t, ...u]).size || 1) > 0.6)) continue;
    seen.push(t); out.push(p);
    if (out.length === most) break;
  }
  return out;
}
