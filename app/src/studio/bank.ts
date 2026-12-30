/**
 * The saved bullets. Claude rewrites the whole resume once, in one call, and code checks it. From then on each
 * job is mostly our own work: pick the bullets that fit it, in the best order, with one short call to say what matters
 * there, or none when the page already shows all it can.
 */
import { EngineError, type EngineErrorKind } from './engine';
import { array, entryTitle, homes, rowsIn, tenses, text, type Common, type Fits, type Outcome, type Refused, type Story, type Suggestion } from './flow';
import type { Ask } from './job';
import type { Judged } from './judge';
import type { Bullet, Desk, Told } from './pick';
import { FITTING_SCHEMA, FITTING_SYSTEM, fittingInput, REWRITE_SCHEMA, REWRITE_STORIES_SCHEMA, REWRITE_SYSTEM, rewriteInput, type FittingReply, type RewriteJob, type RewriteReply } from './prompts';
import { BOX } from './remember';
import { faults, keep } from './rewrite';
import { findSkills, withMeant } from './skills';
import { BREAK, bulletsOf } from './split';
import { alike, check, newWords, saidOnce, tidy, type Fact } from './verify';
import { layPage, placesOf, type Job, type Place } from './whole';

/** One true thing, and how glad a hiring reader is to learn it, 0 to 3. `job` is the first line of the job it belongs to. */
export interface BankTruth { id: string; job: string; text: string; fact: string; worth: number }
export interface BankBullet { id: string; job: string; text: string; at: number; /** The line it rewrites, or nothing for a new bullet. Older saves don't have it. */ line?: string; facts: string[]; tells: string[]; hints: string[]; /** Says the job's own heading again. */ pads?: boolean }
/** Something done outside every job on the resume, ready to stand as a small project. */
export interface BankStory { title: string; words: string; fact: string }
export interface Bank { version: number; told: BankTruth[]; bullets: BankBullet[]; stories: BankStory[]; /** Answers already worked in. */ seen: string[] }
/** Goes up only when an older bank can no longer be read. A better prompt is no reason to spend someone's plan again. */
export const BANK_VERSION = 1;

const NONE: ReadonlyMap<string, string> = new Map();
const isBullet = (l: Judged): boolean => l.kind === 'bullet';
const idOf = (p: Place): string => p.lines[0]!.id;
const said = (facts: readonly Fact[]): Fact[] => facts.filter((f) => f.source === 'answer');
const worthOf = (v: unknown): number => Math.min(3, Math.max(0, Number(v) || 0));

export function readBank(value: unknown): Bank | null {
  const b = value as Bank | null | undefined;
  return b && b.version === BANK_VERSION && [b.told, b.bullets, b.stories, b.seen].every(Array.isArray) ? b : null;
}
/** Whether everything they told us is in it already. */
export const isCurrent = (bank: Bank, facts: readonly Fact[]): boolean => said(facts).every((f) => bank.seen.includes(f.id)) && bank.bullets.every((b) => b.line !== undefined);
/** An answer taken back takes every bullet that used it along. */
export function withoutGone(bank: Bank, lines: readonly Judged[], facts: readonly Fact[]): Bank {
  const here = new Set([...lines.map((l) => l.id), ...facts.map((f) => f.id)]), told = bank.told.filter((t) => here.has(t.fact)), ids = new Set(told.map((t) => t.id));
  return { ...bank, told, bullets: bank.bullets.filter((b) => b.facts.every((f) => here.has(f)) && b.tells.every((t) => ids.has(t))), stories: bank.stories.filter((s) => here.has(s.fact)) };
}

/** Whether a bullet holds nearly all the words of something true that is no longer than it. The opening verb is the first thing a rewrite changes, so it doesn't count. */
const covers = (bullet: string, truth: string): boolean => truth.length <= bullet.length * 1.2 && alike(truth.replace(/^\S+\s+/, ''), bullet) > 0.85;

/** Rewrites every line in one call. Each stays on its own line, and code turns down any wording that does real harm (`rewrite.ts`). */
export async function buildBank(common: Common, lines: readonly Judged[], facts: readonly Fact[]): Promise<{ bank: Bank; refused: Refused[] }> {
  const bullets = lines.filter(isBullet), { facts: placed, stories: all } = homes(facts, bullets, []), stories = all.map(theirs), places = placesOf(bullets, NONE, placed), answers = said(placed), seen = answers.map((f) => f.id);
  const told: BankTruth[] = places.flatMap((p) => p.truth.map((t) => ({ id: t.id, job: idOf(p), text: t.text, fact: t.fact, worth: 2 })));
  if (!bullets.length) return { bank: { version: BANK_VERSION, told, bullets: [], stories: [], seen }, refused: [] };
  // What they said in the first screen's own boxes is about the whole job. Everything else is about one line.
  const wide = (f: Fact): boolean => f.question === BOX || f.topic === 'skill', of = (id: string): Fact[] => answers.filter((f) => f.line === id && !wide(f)), ofJob = (p: Place): Fact[] => answers.filter((f) => wide(f) && p.lines.some((l) => l.id === f.line));
  const jobs: RewriteJob[] = [...places.map((p) => ({ id: p.id, name: p.name, bullets: p.lines.map((l) => ({ id: l.id, text: l.text, ...(of(l.id).length ? { told: of(l.id).map((f) => f.text) } : {}) })), ...(ofJob(p).length ? { told: ofJob(p).map((f) => ({ id: f.id, text: f.text })) } : {}) })),
    ...stories.map((s) => ({ id: s.id, name: '', bullets: [], told: [{ id: s.fact.id, text: `${s.skill} ${s.said}`.trim() }] }))];
  const reply = await common.engine.ask<RewriteReply>({ system: REWRITE_SYSTEM, schema: stories.length ? REWRITE_STORIES_SCHEMA : REWRITE_SCHEMA, input: rewriteInput(jobs, stories.length > 0), effort: 'medium', kind: 'write', signal: common.signal });

  const rows = rowsIn<RewriteReply['lines'][number]>(reply.lines), out: BankBullet[] = [], refused: Refused[] = [], home = (id: string): Place => places.find((p) => p.lines.some((l) => l.id === id))!;
  const kept = keep(bullets.map((l) => ({ id: l.id, text: l.text, place: l.entry, told: [...of(l.id), ...ofJob(home(l.id))] })), new Map(rows.map((r) => [text(r.id), text(r.text)])));
  const truths = (ids: readonly string[]): string[] => told.filter((t) => ids.includes(t.fact)).map((t) => t.id);
  for (const l of bullets) {
    const k = kept.get(l.id)!, p = home(l.id);
    if (k.stopped) refused.push({ line: l.id, words: k.stopped.words, issues: 'checker', claim: k.stopped.why.join(', ') });
    if (k.words === l.text) continue;
    const used = array<unknown>(rows.find((r) => text(r.id) === l.id)?.used).map(text), from = [l.id, ...of(l.id).map((f) => f.id), ...ofJob(p).filter((f) => used.includes(f.id)).map((f) => f.id)];
    out.push({ id: `k${String(out.length)}`, line: l.id, job: idOf(p), text: k.words, at: p.lines.findIndex((x) => x.id === l.id), facts: from, tells: truths(from), hints: [] });
  }
  const small: BankStory[] = [];
  for (const m of rowsIn<RewriteReply['more'][number]>(reply.more)) {
    const story = stories.find((s) => s.id === text(m.job)), p = places.find((x) => x.id === text(m.job));
    if (story) { const e = entries(story, { title: text(m.title), words: text(m.text), safer: '' }, bullets[0]!.text, false)[0]; if (e && !small.some((x) => x.fact === e.fact)) small.push({ title: e.title, words: e.words, fact: e.fact }); continue; }
    const used = array<unknown>(m.used).map(text), cited = p ? ofJob(p).filter((f) => used.includes(f.id)) : [], words = tidy(text(m.text), bullets[0]!.text);
    if (!p || !cited.length) continue;
    const known = cited.map((f) => f.text).join(' . '), why = faults(words, known, cited, p.name).filter((x) => !x.startsWith('lost'));
    if (why.length) { refused.push({ line: idOf(p), words, issues: 'checker', claim: why.join(', ') }); continue; }
    const from = cited.map((f) => f.id); out.push({ id: `k${String(out.length)}`, line: '', job: idOf(p), text: words, at: p.lines.length + out.length, facts: from, tells: truths(from), hints: [] });
  }
  return { bank: { version: BANK_VERSION, told, bullets: out, stories: small, seen }, refused };
}

/**
 * After the first rewrite, what they told us since: only the jobs it is about are written
 * again, in one smaller call, and the rest of the saved rewrite stays as it was. Something
 * done outside every job comes in as a small project of its own. Nothing new: no call.
 */
export async function extendBank(common: Common, bank: Bank, lines: readonly Judged[], facts: readonly Fact[]): Promise<{ bank: Bank; refused: Refused[] }> {
  const fresh = said(facts).filter((f) => !bank.seen.includes(f.id));
  if (!fresh.length) return { bank, refused: [] };
  const entryOf = new Map(lines.map((l) => [l.id, l.entry]));
  const touched = new Set(fresh.flatMap((f) => (f.line && entryOf.has(f.line) ? [entryOf.get(f.line)!] : [])));
  // Every line of a job told about, and everything ever said about those jobs, so nothing said before is lost.
  const sub = lines.filter((l) => l.kind !== 'bullet' || touched.has(l.entry));
  const known = facts.filter((f) => (f.line ? touched.has(entryOf.get(f.line) ?? '') : fresh.includes(f)) || f.source !== 'answer');
  const { bank: part, refused } = await buildBank(common, sub, known);
  const jobs = new Set(sub.filter(isBullet).map((l) => l.id));
  const away = (job: string): boolean => jobs.has(job);
  return {
    bank: {
      version: BANK_VERSION,
      told: [...bank.told.filter((t) => !away(t.job)), ...part.told],
      bullets: [...bank.bullets.filter((b) => !away(b.job)), ...part.bullets],
      stories: [...bank.stories, ...part.stories.filter((s) => !bank.stories.some((x) => x.fact === s.fact))],
      seen: [...new Set([...bank.seen, ...part.seen, ...fresh.map((f) => f.id)])],
    },
    refused,
  };
}

/** "On my own:" is our button. Passed on, it comes back as something they said. */
const theirs = (s: Story): Story => ({ ...s, said: s.said.replace(/^(On my own|In a class): /, '') });
/** A small project of its own out of what they said, in each wording that claims no more. Alone, it has to be said in their words. */
function entries(s: Story, e: { title: string; words: string; safer: string }, like: string, alone: boolean): (BankStory & { said: string })[] {
  const said = `${s.skill} ${s.said}`.trim(), title = entryTitle(text(e.title), said), fact: Fact = { ...s.fact, text: said };
  if (!title) return [];
  return [...new Set([text(e.words), text(e.safer)].filter((w) => w.trim()).map((w) => tidy(w, like)))].filter((words) => {
    if (words.includes(BREAK) || (alone && newWords(words, said).length)) return false;
    // A limit said in the name needn't be said again under it.
    const limits = check(`${title} ${words}`, said, [fact]).filter((x) => x.kind === 'limit').map((x) => x.what);
    return check(words, said, [fact], title).every((x) => x.kind === 'lost' || x.kind === 'drift' || (x.kind === 'limit' && !limits.includes(x.what)));
  }).map((words) => ({ title, words, fact: s.fact.id, said }));
}

/** The lines as they stand, each telling what it was made of. */
function standing(places: readonly Place[], bank: Bank, was: (id: string) => string): Bullet[] {
  let n = 0;
  return places.flatMap((p) => p.lines.flatMap((line) => bulletsOf(was(line.id)).map((t) => ({ line, t }))).map(({ line, t }, at): Bullet => {
    const from = bank.bullets.filter((b) => b.job === idOf(p) && b.text === t), told = bank.told.filter((x) => x.job === idOf(p));
    // A short line shares its words with a longer story about the same work without telling it.
    const tells = from.length ? from.flatMap((b) => b.tells) : told.filter((x) => (t === line.text ? x.fact === line.id : covers(t, x.text))).map((x) => x.id);
    return { id: `now${String(n++)}`, job: p.id, text: t, draft: 0, at, tells: [...new Set(tells)], hints: from.flatMap((b) => b.hints), shows: [], ...(t === line.text ? { old: true } : {}) };
  }));
}

/** The main resume: every line in its new wording where that fits, and what fitted no line as a bullet of its own at the end of its job. */
export async function mainPage(bank: Bank, lines: readonly Judged[], fits: Fits): Promise<Suggestion[]> {
  const bullets = lines.filter(isBullet), set = new Map<string, string>(), out: Suggestion[] = [];
  const goes = async (id: string, words: string): Promise<boolean> => { const others = new Map([...set].filter(([k]) => k !== id)), fit = await fits(id, words, others); return fit === true || fit === 'loose'; };
  for (const b of bank.bullets) {
    const own = bullets.find((l) => l.id === (b.line || bullets.filter((x) => x.entry === bullets.find((y) => y.id === b.job)?.entry).at(-1)?.id)); if (!own) continue;
    const words = b.line ? b.text : [set.get(own.id) ?? own.text, b.text].join(BREAK); if (!(await goes(own.id, words))) continue;
    set.set(own.id, words); const old = out.find((s) => s.line === own.id);
    if (old) { old.after = words; old.facts = [...new Set([...old.facts, ...b.facts])]; } else out.push({ line: own.id, before: own.text, after: words, facts: [...new Set([own.id, ...b.facts])], reason: 'sharpen', by: 'claude' });
  }
  const at = new Map(bullets.map((l, i) => [l.id, i]));
  return [...out, ...await tenses(bullets.filter((l) => !set.has(l.id)), fits, set)].sort((a, b) => at.get(a.line)! - at.get(b.line)!);
}
/** "My supervisor" reads like a chat, and a heading said twice like padding. Either still beats leaving the story out. */
const lean = (t: string, pads = false): number => (/\b(I|my|me|our|we)\b/i.test(t) ? -0.4 : 0) - (pads ? 0.5 : 0);
/** Everything written for this resume that isn't on the page now. */
const saved = (bank: Bank, places: readonly Place[], now: readonly Bullet[]): Bullet[] => bank.bullets.flatMap((b): Bullet[] => { const p = places.find((x) => idOf(x) === b.job); return p && !now.some((x) => x.text === b.text) ? [{ id: b.id, job: p.id, text: b.text, draft: 1, at: b.at, tells: b.tells, hints: b.hints, shows: [], lean: lean(b.text, b.pads) }] : []; });
/** Lines of theirs the main resume gave up. One of them may be just what a job asks for. */
const originals = (bank: Bank, places: readonly Place[], now: readonly Bullet[]): Bullet[] => places.flatMap((p) => p.lines.flatMap((l, at): Bullet[] => (now.some((x) => x.text === l.text) ? [] : [{ id: `was-${l.id}`, job: p.id, text: l.text, draft: 4, at, tells: bank.told.filter((t) => t.fact === l.id).map((t) => t.id), hints: [], shows: [], lean: l.verdict.call === 'good' ? 0 : -0.3, old: true }])));
const desk = (places: readonly Place[], told: readonly BankTruth[], lines: readonly Judged[], needs: ReadonlyMap<string, number>) => (left: readonly Bullet[]): Desk => ({
  bullets: left, needs, lists: lines.filter((l) => l.kind === 'list').map((l) => l.text), jobs: places.map((p) => ({ id: p.id, was: p.lines.map((l) => l.text) })),
  told: told.flatMap((t): Told[] => { const p = places.find((x) => idOf(x) === t.job); return p ? [{ id: t.id, job: p.id, text: t.text, worth: t.worth }] : []; }),
});
function changes(bullets: readonly Judged[], was: (id: string) => string, words: ReadonlyMap<string, string>, page: ReadonlyMap<string, readonly Bullet[]>, bank: Bank, reason: Suggestion['reason'], extra: ReadonlyMap<string, readonly string[]> = new Map(), why: ReadonlyMap<string, string> = new Map()): Suggestion[] {
  const picked = [...page.values()].flat(), fact = new Map(bank.told.map((t) => [t.id, t.fact])), known = new Map(bank.bullets.map((b) => [b.id, b.facts]));
  return bullets.flatMap((l): Suggestion[] => {
    const after = words.get(l.id) ?? was(l.id), before = was(l.id); if (after === before) return [];
    const mine = bulletsOf(after).flatMap((t) => picked.filter((b) => b.text === t)), need = mine.flatMap((b) => b.shows).map((n) => why.get(n)).find(Boolean);
    return [{ line: l.id, before, after, facts: [...new Set([l.id, ...mine.flatMap((b) => [...(known.get(b.id) ?? extra.get(b.id) ?? []), ...b.tells.flatMap((t) => fact.get(t) ?? [])])])], reason, by: 'claude', ...(need ? { for: need } : {}) }];
  });
}

const NEED = { required: 2, work: 1, preferred: 0.5 } as const;
/** Fewer recognised needs than this and our own reading of the posting is too thin to go on alone. */
const ENOUGH = 4;
export interface Fitted extends Outcome { /** Claude couldn't be reached, so this is our own pick. */ without?: EngineErrorKind }
export interface FitOptions { bank: Bank; lines: readonly Judged[]; now: ReadonlyMap<string, string>; facts: readonly Fact[]; job: Job; asks: readonly Ask[]; fits: Fits; /** The line a new project would follow. */ host?: string | null; /** Wordings they put back on the main resume. */ refused?: readonly string[]; /** Never call Claude. */ alone?: boolean }

/** Fits the resume to one job from the saved bullets: one call at most. */
export async function fitJob(common: Common, o: FitOptions): Promise<Fitted> {
  const { lines, now, facts, job, asks, host = null } = o, bullets = lines.filter(isBullet), no = new Set((o.refused ?? []).flatMap((t) => bulletsOf(t)));
  if (!bullets.length) return { suggestions: [], refused: [] };
  const whole = withoutGone(o.bank, lines, facts), bank: Bank = { ...whole, bullets: whole.bullets.filter((b) => !no.has(b.text)) };
  const was = (id: string): string => now.get(id) ?? lines.find((l) => l.id === id)!.text, room: Fits = (id, words, others) => o.fits(id, words, new Map([...now, ...(others ?? [])]));
  const { facts: placed, stories: all } = homes(facts, bullets, asks), places = placesOf(bullets, now, placed), fresh = new Set(said(facts).filter((f) => !bank.seen.includes(f.id)).map((f) => f.id));
  const news = new Map(places.map((p) => [p.id, p.truth.filter((t) => fresh.has(t.fact))])), stories = all.filter((s) => fresh.has(s.fact.id)).map(theirs);

  const skills = new Map<string, Set<string>>(), has = (t: string): Set<string> => { let s = skills.get(t); if (!s) { s = withMeant(findSkills(t).map((k) => k.name)); skills.set(t, s); } return s; };
  const needs = new Map(asks.map((a, i) => [`n${String(i)}`, NEED[a.need]])), why = new Map(asks.map((a, i) => [`n${String(i)}`, a.from])), shows = (t: string): string[] => asks.flatMap((a, i) => (a.names.some((n) => has(t).has(n)) ? [`n${String(i)}`] : []));
  const base = standing(places, bank, was).map((b) => ({ ...b, lean: 0.3 })), pool: Bullet[] = [...base, ...saved(bank, places, base), ...originals(bank, places, base).filter((b) => !no.has(b.text))].map((b) => ({ ...b, shows: shows(b.text) })), stand = new Set(base.map((b) => b.id));
  const lay = (from: readonly Bullet[], told: readonly BankTruth[]): ReturnType<typeof layPage> => layPage(places, was, room, from, desk(places, told, lines, needs), stand);

  const refused: Refused[] = [], extra = new Map<string, readonly string[]>();
  let made = await lay(pool, bank.told), without: EngineErrorKind | undefined, told: BankTruth[] = bank.told, added: (BankStory & { skill?: string })[] = bank.stories;
  // Every need any bullet can show is on the page, and there are enough of them to trust that reading.
  const can = new Set(pool.flatMap((b) => b.shows)), on = new Set([...made.page.values()].flat().flatMap((b) => b.shows));
  const settled = !fresh.size && can.size >= ENOUGH && can.size >= asks.filter((a) => a.need !== 'preferred').length * 0.6 && [...can].every((n) => on.has(n));
  const nothing = !fresh.size && !bank.bullets.length && pool.length === base.length;
  if (!o.alone && !settled && !nothing) {
    let reply: FittingReply | null = null;
    try {
      reply = await common.engine.ask<FittingReply>({ system: FITTING_SYSTEM, schema: FITTING_SCHEMA, effort: 'medium', kind: 'tailor', signal: common.signal, input: fittingInput(job, places.map((p) => ({ id: p.id, name: p.name, bullets: pool.filter((b) => b.job === p.id).map(({ id, text: t }) => ({ id, text: t })), ...(news.get(p.id)!.length ? { new: news.get(p.id)!.map(({ id, text: t }) => ({ id, text: t })) } : {}) })), stories.map((s) => ({ id: s.id, said: `${s.skill} ${s.said}`.trim() }))) });
    } catch (e) {
      // The saved bullets still make a page without it. Being stopped is their choice.
      if (!(e instanceof EngineError) || e.kind === 'stopped') throw e;
      without = e.kind;
    }
    if (reply) {
      const fit = new Map(rowsIn<FittingReply['fit'][number]>(reply.fit).map((x) => [text(x.id), worthOf(x.worth)])), more: Bullet[] = [];
      for (const r of rowsIn<FittingReply['reword'][number]>(reply.reword).slice(0, 5)) {
        const src = pool.find((b) => b.id === text(r.id)), p = places.find((x) => x.id === src?.job); if (!src || !p) continue;
        const words = tidy(text(r.words), src.text); if (words === src.text) continue;
        // Nobody reads this one again, so it may only say what the bullet said.
        const odd = check(words, src.text, [{ id: src.id, text: src.text, source: 'resume' }], p.name);
        if (words.includes(BREAK) || odd.length || newWords(words, src.text).length) { refused.push({ line: idOf(p), words, issues: odd }); continue; }
        const id = `r${String(more.length)}`; extra.set(id, bank.bullets.find((b) => b.id === src.id)?.facts ?? []);
        more.push({ ...src, id, text: words, draft: 2, lean: 0.5, old: false, shows: shows(words) });
      }
      const heard: BankTruth[] = [];
      for (const a of rowsIn<FittingReply['add'][number]>(reply.add)) {
        const p = places.find((x) => x.id === text(a.job)), ids = new Set(array<unknown>(a.from).map(text)), cited = p ? news.get(p.id)!.filter((t) => ids.has(t.id)) : []; if (!p || !cited.length) continue;
        // Told about something already on the page, it belongs in that bullet.
        const mate = pool.find((b) => b.job === p.id && b.id === text(a.joins)), known = [...(mate ? [mate.text] : []), ...cited.map((t) => t.text)].join(' . ');
        for (const raw of [text(a.words), text(a.safer)]) {
          const words = tidy(raw, p.lines[0]!.text); if (!raw.trim() || words.includes(BREAK)) continue;
          const odd = check(words, mate?.text ?? known, cited.map((t) => ({ id: t.fact, text: t.text, source: 'answer', topic: 'own' })), p.name).filter((x) => x.kind !== 'lost' && x.kind !== 'same' && !saidOnce(x));
          if (odd.length || newWords(words, `${known} ${p.name}`).length) { refused.push({ line: idOf(p), words, issues: odd }); continue; }
          const id = `a${String(heard.length)}`; extra.set(id, [...cited.map((t) => t.fact), ...(bank.bullets.find((b) => b.id === mate?.id)?.facts ?? [])]);
          heard.push({ id: `new-${id}`, job: idOf(p), text: known, fact: cited[0]!.fact, worth: 2.5 });
          more.push({ id, job: p.id, text: words, draft: 3, at: heard.length, tells: [`new-${id}`, ...(mate?.tells ?? [])], hints: [], shows: shows(words), lean: lean(words) });
          break;
        }
      }
      // What a statement is worth here is what the best bullet telling it is worth here, with a little of its general worth.
      const best = new Map<string, number>(); for (const b of pool) for (const t of b.tells) best.set(t, Math.max(best.get(t) ?? 0, fit.get(b.id) ?? 0));
      told = [...bank.told.map((t) => ({ ...t, worth: t.worth * 0.35 + (best.get(t.id) ?? 0) * 0.65 })), ...heard];
      added = [...rowsIn<FittingReply['stories'][number]>(reply.stories).flatMap((e) => { const s = stories.find((x) => x.id === text(e.story)), one = s ? entries(s, e, bullets[0]!.text, true)[0] : null; return one ? [{ ...one, skill: s!.skill }] : []; }), ...bank.stories];
      made = await lay([...pool, ...more], told);
    }
  }

  let suggestions = changes(bullets, was, made.words, made.page, bank, 'surface', extra, why), put = 0;
  const shown = [...made.page.values()].flat();
  for (const n of host ? added : []) {
    if (put === 2) break;
    const old = suggestions.find((s) => s.line === host), after = [old?.after ?? was(host!), `${n.title}:`, n.words].join(BREAK);
    if (was(host!).includes(n.words) || shown.some((b) => alike(b.text, n.words) > 0.6) || await room(host!, after, new Map(suggestions.filter((s) => s !== old).map((s) => [s.line, s.after]))) !== true) continue;
    put++;
    suggestions = [...suggestions.filter((s) => s !== old), { ...(old ?? { line: host!, before: was(host!), by: 'claude' as const }), after, facts: [...(old?.facts ?? [host!]), n.fact], reason: 'added', for: n.skill || n.title }];
  }
  return { suggestions, refused, ...(without ? { without } : {}) };
}
