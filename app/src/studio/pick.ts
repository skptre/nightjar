/**
 * Claude writes whole pages; this decides what goes on the real one. It knows what the job asks for, what the
 * person told us and how much each bullet tells of it, and builds the best page out of every draft. No Claude here.
 */
import { alike, missing, unsaid } from './verify';

/** One thing that is true about a job or project. */
export interface Told { id: string; job: string; text: string; /** 0 to 3, for this posting. */ worth: number }
export interface Bullet {
  id: string; job: string; text: string;
  /** The page it came from, and its place there. The resume as it stands is a page too. */
  draft: number; at: number;
  /** What it tells in full, and what it only hints at. */
  tells: readonly string[]; hints: readonly string[];
  /** Things the posting asks for that it shows being done. */
  shows: readonly string[];
  /** A nudge for or against it when it tells no more than another. */
  lean?: number;
  /** A line as they first wrote it. Next to a better bullet about the same work it is only filler. */
  old?: boolean;
}
export interface Desk { bullets: readonly Bullet[]; told: readonly Told[]; needs: ReadonlyMap<string, number>; /** Each job's bullets as first written, and how many the page must keep. */ jobs: readonly { id: string; was: readonly string[] }[]; lists: readonly string[] }
export type Page = ReadonlyMap<string, readonly Bullet[]>;

const MORE = 3;
/** The same few bullets are weighed thousands of times on the way to the best page. Each pair and each set is read once. */
const kept = new Map<string, number>();
const once = (key: string, work: () => number): number => { let v = kept.get(key); if (v === undefined) { v = work(); if (kept.size > 50_000) kept.clear(); kept.set(key, v); } return v; };
const near = (a: string, b: string): number => once(`${a}\u0000${b}`, () => alike(a, b));
const dropped = (was: readonly string[], words: readonly string[], lists: readonly string[]): number => once(JSON.stringify([was, words, lists]), () => unsaid(was, words) * 6 + missing(was, words, lists) * 0.8);
/** What a page is worth to someone reading it for this job. */
export function worth(page: Page, desk: Desk): number {
  let sum = 0; const shown = new Set<string>(), tale = new Map(desk.told.map((t) => [t.id, t])), full = new Map<string, number>(), half = new Set<string>();
  for (const { id, was } of desk.jobs) {
    const mine = page.get(id) ?? [], words = mine.map((b) => b.text);
    // A dropped "with a team" would make it a lie, and a dropped figure a weaker page.
    sum -= dropped(was, words, desk.lists);
    mine.forEach((b, i) => {
      sum += (b.lean ?? 0) - 0.35 - b.text.split(/\s+/).length * 0.02;
      for (const s of b.tells) full.set(s, Math.max(1, (full.get(s) ?? 0) + (b.old ? 0 : 1)));
      for (const s of b.hints) half.add(s);
      for (const n of b.shows) shown.add(n);
      // Saying it twice costs, but never so much that the best story stays home beside a thin line about the same work.
      for (const o of mine.slice(0, i)) { const a = near(o.text, b.text); if (a > 0.4) sum -= b.old || o.old ? 1 : a * 6; }
    });
  }
  for (const [s, n] of full) sum += (tale.get(s)?.worth ?? 0) - (n - 1) * 1.2;
  for (const s of half) if (!full.has(s)) sum += (tale.get(s)?.worth ?? 0) * 0.4;
  for (const n of shown) sum += (desk.needs.get(n) ?? 0) * 1.4;
  return sum;
}
/** How much one bullet carries by itself, to put the strongest where eyes land first. */
const weight = (b: Bullet, desk: Desk): number => { const w = new Map(desk.told.map((t) => [t.id, t.worth])); return b.tells.reduce((s, t) => s + (w.get(t) ?? 0), 0) + b.hints.reduce((s, t) => s + (w.get(t) ?? 0) * 0.4, 0) + b.shows.reduce((s, n) => s + (desk.needs.get(n) ?? 0), 0); };
/** Into the order that is already there, above the first one that carries less. */
const insert = (list: readonly Bullet[], b: Bullet, desk: Desk): Bullet[] => { const at = list.findIndex((x) => weight(x, desk) < weight(b, desk)); return at < 0 ? [...list, b] : [...list.slice(0, at), b, ...list.slice(at)]; };

/** The best page these drafts can make. `most` caps how many bullets fit in all; it starts from the best single draft, so it never ends below it. */
export function pickPage(desk: Desk, most = Infinity): Page {
  const pool = new Map(desk.jobs.map((j) => [j.id, desk.bullets.filter((b) => b.job === j.id)])), least = new Map(desk.jobs.map((j) => [j.id, j.was.length]));
  const count = (p: Page): number => [...p.values()].reduce((n, l) => n + l.length, 0), put = (p: Page, id: string, l: readonly Bullet[]): Page => new Map([...p, [id, l]]);
  const best = (from: readonly Page[]): { page: Page; score: number } | null => from.reduce<{ page: Page; score: number } | null>((b, page) => { const score = worth(page, desk); return !b || score > b.score ? { page, score } : b; }, null);
  const grown = (p: Page, id: string): Page[] => pool.get(id)!.filter((b) => !p.get(id)!.some((x) => x.text === b.text)).map((b) => put(p, id, insert(p.get(id)!, b, desk)));
  /** A line of the resume can change but not vanish, so every job keeps as many bullets as it had. */
  const fill = (p: Page): Page => { for (const { id } of desk.jobs) while (p.get(id)!.length < least.get(id)!) { const next = best(grown(p, id)); if (!next) break; p = next.page; } return p; };
  const trim = (p: Page): Page => { while (count(p) > most) { const next = best(desk.jobs.flatMap(({ id }) => (p.get(id)!.length > least.get(id)! ? p.get(id)!.map((_, i) => put(p, id, p.get(id)!.filter((__, k) => k !== i))) : []))); if (!next) break; p = next.page; } return p; };
  const drafts = [...new Set(desk.bullets.map((b) => b.draft))], of = (d: number, id: string): Bullet[] => pool.get(id)!.filter((b) => b.draft === d).sort((a, b) => a.at - b.at).slice(0, least.get(id)! + MORE);
  let now = best(drafts.map((d) => trim(fill(new Map(desk.jobs.map(({ id }) => [id, of(d, id)]))))));
  if (!now) return new Map(desk.jobs.map((j) => [j.id, []]));
  for (let turn = 0; turn < 80; turn++) {
    const { page } = now, tries: Page[] = [];
    for (const { id } of desk.jobs) {
      const mine = page.get(id)!, low = least.get(id)!;
      for (const d of drafts) if (of(d, id).length >= low) tries.push(put(page, id, of(d, id)));
      if (mine.length < low + MORE) tries.push(...grown(page, id));
      mine.forEach((_, i) => {
        const rest = mine.filter((__, k) => k !== i);
        if (rest.length >= low) tries.push(put(page, id, rest));
        for (const b of pool.get(id)!) if (!mine.some((x) => x.text === b.text)) tries.push(put(page, id, mine.map((x, k) => (k === i ? b : x))), put(page, id, insert(rest, b, desk)));
      });
    }
    const next = best(tries.filter((p) => count(p) <= Math.max(most, 0) || count(p) < count(page)));
    if (!next || next.score <= now.score + 1e-6) break;
    now = next;
  }
  return now.page;
}

/**
 * Gives every bullet the line it is about: one that stays keeps its own, a new one takes the line it says most of.
 * Each change is then a yes or no by itself, and saying no to one never leaves another line on the page twice.
 */
export function settle(words: readonly string[], lines: readonly (readonly string[])[]): string[][] | null {
  const out = lines.map((l) => l.filter((t) => words.includes(t))), stay = new Set(out.flat());
  const left = words.filter((w) => !stay.has(w)), like = (w: string, i: number): number => Math.max(...lines[i]!.map((l) => near(w, l)));
  while (left.length) {
    // Empty lines first: only when all have something does a line take a second bullet.
    const open = out.flatMap((o, i) => (o.length ? [] : [i])), among = open.length ? open : out.map((_, i) => i);
    let best = { w: 0, i: among[0]!, score: -1 };
    left.forEach((w, k) => { for (const i of among) { const score = like(w, i); if (score > best.score) best = { w: k, i, score }; } });
    out[best.i]!.push(...left.splice(best.w, 1));
  }
  return out.every((o) => o.length) ? out : null;
}

/** Shares a job's bullets out over its lines, in order and none left empty, each as near as can be to the words it replaces. */
export function share(words: readonly string[], lines: readonly string[]): string[][] | null {
  const n = words.length, m = lines.length;
  if (!m || n < m) return null;
  const near = words.map((w) => lines.map((l) => alike(w, l))), memo = new Map<string, { score: number; cut: number }>();
  const go = (w: number, l: number): number => {
    if (l === m) return w === n ? 0 : -Infinity;
    const key = `${String(w)} ${String(l)}`, kept = memo.get(key);
    if (kept) return kept.score;
    let score = -Infinity, cut = w + 1, sum = 0;
    for (let k = w + 1; k <= n - (m - l - 1); k++) { sum += near[k - 1]![l]!; const all = sum - (k - w - 1) * 0.05 * (k - w) + go(k, l + 1); if (all > score) { score = all; cut = k; } }
    memo.set(key, { score, cut });
    return score;
  };
  go(0, 0);
  const out: string[][] = [];
  for (let w = 0, l = 0; l < m; l++) { const { cut } = memo.get(`${String(w)} ${String(l)}`)!; out.push(words.slice(w, cut)); w = cut; }
  return out;
}
