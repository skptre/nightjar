/**
 * Fits a resume to one job. Claude writes the whole page, three ways, as freely as in any chat. Then every bullet is
 * checked against what is true, weighed for this job, and the best page out of all of them goes into the person's own file.
 */
import { homes, newEntries, rowsIn, array, statements, text, type Common, type Fits, type Outcome, type Refused, type Suggestion } from './flow';
import type { Ask } from './job';
import type { Judged } from './judge';
import { pickPage, settle, share, type Bullet, type Desk, type Page, type Told } from './pick';
import { PAGE_SCHEMA, PAGE_WAYS, pageInput, pageSystem, WEIGH_SCHEMA, WEIGH_SYSTEM, weighInput, type PageReply, type WeighReply } from './prompts';
import { BREAK, bulletsOf, joinDeeds } from './split';
import { alike, check, newWords, saidOnce, tidy, type Fact } from './verify';

export interface Truth { id: string; text: string; asked?: string; fact: string }
export interface Place { id: string; name: string; lines: Judged[]; now: string[]; truth: Truth[] }
export type Job = { title: string; company: string; text: string };
export const MORE = 3;
const NEEDS = 36;

/** Every job and project with all that is true about it, each thing on its own. */
export function placesOf(bullets: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[]): Place[] {
  let n = 0;
  return [...new Set(bullets.map((l) => l.entry))].map((name, i) => {
    const lines = bullets.filter((l) => l.entry === name), ids = new Set(lines.map((l) => l.id)), truth: Truth[] = [];
    const add = (t: string, fact: string, asked?: string): void => { if (t.trim() && !truth.some((x) => x.text === t)) truth.push({ id: `t${String(n++)}`, text: t, fact, ...(asked ? { asked } : {}) }); };
    for (const l of lines) { add(l.text, l.id); const better = joinDeeds(now.get(l.id) ?? l.text); if (better !== l.text) add(better, l.id); }
    for (const f of facts) if (f.source === 'answer' && f.line && ids.has(f.line)) for (const s of statements(f.text)) add(s, f.id, f.question);
    return { id: `j${String(i)}`, name, lines, now: lines.map((l) => joinDeeds(now.get(l.id) ?? l.text)), truth };
  });
}
/** Words from the job's own heading that nothing true about it says: "while working as a barista at Copper Finch". */
const padding = (words: string, place: Place): boolean => { const said = place.truth.map((t) => t.text).join(' '), odd = newWords(words, said); return odd.length > 1 && odd.length - newWords(words, `${said} ${place.name}`).length > 1; };
/**
 * Code stops only what it can be sure of: a figure, tool or name that nothing true mentions, and padding. Everything softer,
 * such as a missing "helped" or a result in other words, is a note for the second look, which reads the whole job.
 */
export function doubts(words: string, place: Place, cited: readonly Truth[]): { bad: boolean; look: string[]; /** It only says the job's own heading again, which is dull and not untrue. */ pads: boolean } {
  const fact = (some: readonly Truth[]): Fact[] => [{ id: 'all', source: 'answer', text: [place.name, ...some.map((t) => t.text)].join(' . ') }];
  const found = check(words, place.truth.map((t) => t.text).join(' . '), fact(place.truth), place.name), near = cited.length ? check(words, cited.map((t) => t.text).join(' . '), fact(cited), place.name) : [];
  const soft = [...found.filter((x) => ['result', 'lead'].includes(x.kind)).map((x) => x.what), ...near.filter((x) => x.kind === 'limit' && !saidOnce(x)).map((x) => `leaves out "${x.what}"`), ...near.filter((x) => x.kind === 'number').map((x) => x.what)];
  return { bad: found.some((x) => ['number', 'tool', 'name', 'claim', 'hype', 'empty'].includes(x.kind)), pads: padding(words, place), look: [...new Set(soft)] };
}

/** Picks the best page and puts it into the file's own lines, giving way bullet by bullet until it fits. */
export async function layPage(places: readonly Place[], was: (id: string) => string, room: Fits, bullets: readonly Bullet[], desk: (left: readonly Bullet[]) => Desk, standing: ReadonlySet<string>): Promise<{ words: ReadonlyMap<string, string>; page: Page }> {
  const place = async (page: Page): Promise<{ words: Map<string, string> } | { bad: string } | { full: true }> => {
    const words = new Map<string, string>();
    for (const p of places) {
      const mine = page.get(p.id) ?? [], texts = mine.map((b) => b.text), split = settle(texts, p.lines.map((l) => bulletsOf(was(l.id)))) ?? share(texts, p.lines.map((l) => was(l.id)));
      p.lines.forEach((l, i) => { words.set(l.id, split ? split[i]!.join(BREAK) : was(l.id)); });
    }
    const set = new Map<string, string>();
    for (const [id, w] of words) {
      if (w === was(id)) continue;
      const fit = await room(id, w, set);
      if (fit === 'page') return { full: true };
      if (fit !== true && fit !== 'loose') {
        const p = places.find((x) => x.lines.some((l) => l.id === id))!, parts = bulletsOf(w);
        for (const one of parts) { const alone = one === was(id) ? true : await room(id, one, set), b = page.get(p.id)!.find((x) => x.text === one); if (alone !== true && alone !== 'loose' && b && !standing.has(b.id)) return { bad: one }; }
        // Fine one by one and not together: one fewer.
        return { full: true };
      }
      set.set(id, w);
    }
    return { words };
  };
  let good = bullets, page: Page = pickPage(desk(good)), most = [...page.values()].reduce((n, l) => n + l.length, 0);
  const floor = places.reduce((n, p) => n + p.lines.length, 0);
  for (let turn = 0; turn < 24; turn++) {
    const made = await place(page);
    if ('words' in made) return { words: made.words, page };
    if ('bad' in made) good = good.filter((b) => b.text !== made.bad);
    else if (most > floor) most--;
    else break;
    page = pickPage(desk(good), most);
  }
  return { words: new Map(places.flatMap((p) => p.lines.map((l) => [l.id, was(l.id)] as const))), page };
}

/** The three-draft way, four calls or more a job. Kept to compare with; the app uses `bank.ts`. */
export async function tailorWhole(common: Common, lines: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[], job: Job, asks: readonly Ask[], fits: Fits, host: string | null = null): Promise<Outcome> {
  const bullets = lines.filter((l) => l.kind === 'bullet'), was = (id: string): string => now.get(id) ?? lines.find((l) => l.id === id)!.text;
  if (!bullets.length) return { suggestions: [], refused: [] };
  const room: Fits = (id, words, others) => fits(id, words, new Map([...now, ...(others ?? [])]));
  const shown = bullets.map((l) => ({ ...l, text: joinDeeds(was(l.id)) })), { facts: placed, stories } = homes(facts, shown, asks);
  const places = placesOf(bullets, now, placed), skills = lines.filter((l) => l.kind === 'list').map((l) => l.text), refused: Refused[] = [];
  const input = pageInput(places.map((p) => ({ id: p.id, name: p.name, current: p.lines[0]!.current, at_least: p.lines.length, at_most: p.lines.length + MORE, true: p.truth.map(({ fact: _, ...t }) => t) })), skills, job);
  const [added, ...drafts] = await Promise.all([
    host ? newEntries(common, stories, shown[0]!, job).catch(() => []) : [],
    ...PAGE_WAYS.map((way, i) => common.engine.ask<PageReply>({ system: pageSystem(way), schema: PAGE_SCHEMA, input, effort: i ? 'medium' : 'high', signal: common.signal }).then((r) => ({ jobs: rowsIn<PageReply['jobs'][number]>(r.jobs) }), (e: unknown) => ({ failed: e }))),
  ]);
  // One page is enough to go on. Without any, the reason matters.
  const first = drafts.find((d) => 'failed' in d);
  if (first && 'failed' in first && drafts.every((d) => 'failed' in d)) throw first.failed;

  const pool: Bullet[] = [], cites = new Map<string, readonly Truth[]>(), standing = new Set<string>(), looks = new Map<string, string[]>();
  const put = (p: Place, words: string, draft: number, at: number, cited: readonly Truth[]): Bullet => { const b: Bullet = { id: `b${String(pool.length)}`, job: p.id, text: words, draft, at, tells: [], hints: [], shows: [] }; pool.push(b); cites.set(b.id, cited); return b; };
  // The resume as it stands is always in the running, and always true.
  for (const p of places) p.now.forEach((t, i) => { standing.add(put(p, t, 0, i, []).id); });
  drafts.forEach((d, n) => { if ('jobs' in d) for (const j of d.jobs) {
    const p = places.find((x) => x.id === text(j.job)); if (!p) continue;
    rowsIn<{ words: string; from: string[] }>(j.bullets).forEach((b, at) => {
      const ids = new Set(array<unknown>(b.from).map(text)), cited = p.truth.filter((t) => ids.has(t.id)), words = tidy(text(b.words), p.now[0]!);
      if (!words || words.includes(BREAK) || words.endsWith(':')) return;
      const d = doubts(words, p, cited);
      if (!d.bad && !d.pads) looks.set(put(p, words, n + 1, at, cited).id, d.look); else refused.push({ line: p.lines[0]!.id, words, issues: 'checker', claim: 'rules' });
    });
  } });

  const needs = job.text.split('\n').map((t) => t.trim()).filter((t) => t && t.length <= 320).slice(0, NEEDS).map((t, i) => ({ id: `n${String(i)}`, text: t }));
  // The same words from two pages are checked once.
  const alone = [...new Map(pool.map((b) => [`${b.job} ${b.text}`, b])).values()];
  const reply = await common.engine.ask<WeighReply>({ system: WEIGH_SYSTEM, schema: WEIGH_SCHEMA, effort: 'high', signal: common.signal, input: weighInput(needs, places.map((p) => ({ name: p.name, true: p.truth.map(({ fact: _, ...t }) => t),
    bullets: alone.filter((b) => b.job === p.id).map((b) => { const odd = [...new Set([...(looks.get(b.id) ?? []), ...newWords(b.text, p.truth.map((t) => t.text).join(' '))])]; return { id: b.id, text: b.text, ...(odd.length ? { look_at: odd } : {}) }; }) })), { title: job.title, company: job.company }) });
  const said = new Map(rowsIn<WeighReply['bullets'][number]>(reply.bullets).map((v) => [text(v.id), v])), level = (rows: unknown): Map<string, number> => new Map(rowsIn<{ id: string; worth: number }>(rows).map((x) => [text(x.id), Math.min(3, Math.max(0, Number(x.worth) || 0))]));
  // Something they took the trouble to tell is never worth nothing.
  const worths = level(reply.true), told: Told[] = places.flatMap((p) => p.truth.map((t) => ({ id: t.id, job: p.id, text: t.text, worth: Math.max(t.asked ? 1 : 0, worths.get(t.id) ?? 1) })));
  const good = pool.flatMap((b): Bullet[] => {
    const v = said.get(alone.find((x) => x.job === b.job && x.text === b.text)!.id), p = places.find((x) => x.id === b.job)!, mine = new Set(p.truth.map((t) => t.id)), ids = (x: unknown): string[] => [...new Set(array<unknown>(x).map(text))];
    // No verdict is not a pass.
    if (!standing.has(b.id) && v?.ok !== true) { if (v) refused.push({ line: p.lines[0]!.id, words: b.text, issues: 'checker', claim: text(v.claim) }); return []; }
    const tells = ids(v?.tells).filter((t) => mine.has(t));
    return [{ ...b, tells, hints: ids(v?.hints).filter((t) => mine.has(t) && !tells.includes(t)), shows: ids(v?.shows).filter((x) => needs.some((k) => k.id === x)) }];
  });

  const levels = level(reply.needs), { words, page } = await layPage(places, was, room, good, (left) => ({ bullets: left, told, needs: levels, lists: skills, jobs: places.map((p) => ({ id: p.id, was: p.lines.map((l) => l.text) })) }), standing);

  const picked = [...page.values()].flat(), needText = new Map(needs.map((n) => [n.id, n.text]));
  let suggestions = bullets.flatMap((l): Suggestion[] => {
    const after = words.get(l.id)!, before = was(l.id); if (after === before) return [];
    const mine = bulletsOf(after).flatMap((t) => picked.filter((b) => b.text === t)), fact = mine.flatMap((b) => [...(cites.get(b.id) ?? []).map((t) => t.fact), ...b.tells.flatMap((t) => places.flatMap((p) => p.truth.filter((x) => x.id === t).map((x) => x.fact)))]);
    const need = mine.flatMap((b) => b.shows).sort((a, b) => (levels.get(b) ?? 0) - (levels.get(a) ?? 0))[0];
    return [{ line: l.id, before, after, facts: [...new Set([l.id, ...fact])], reason: 'surface', by: 'claude', ...(need ? { for: needText.get(need) } : {}) }];
  });
  // The page has the last word: a project that doesn't fit whole isn't added at all.
  for (const n of added) {
    const old = suggestions.find((s) => s.line === host), after = [old?.after ?? was(host!), `${n.title}:`, n.words].join(BREAK);
    if (picked.some((b) => alike(b.text, n.words) > 0.6) || await room(host!, after, new Map(suggestions.filter((s) => s !== old).map((s) => [s.line, s.after]))) !== true) continue;
    const next: Suggestion = { ...(old ?? { line: host!, before: was(host!), facts: [host!], by: 'claude' as const }), after, facts: [...(old?.facts ?? [host!]), n.fact], reason: 'added', for: n.skill || n.title };
    suggestions = [...suggestions.filter((s) => s !== old), next];
  }
  return { suggestions, refused };
}
