/**
 * The whole path from a line to a suggestion. Code decides which lines are worth
 * touching, Claude writes, code checks what it wrote, a second Claude that never
 * saw the job checks again, and only what is left is shown to the person.
 */
import { EngineError, type Engine } from './engine';
import type { Fit } from './pdf/resume-pdf';
import { fixTense, isBetter, judge, shows, type Judged, type Missing } from './judge';
import { findSkills, withMeant } from './skills';
import { asked, fitCard, plainHint, plainQuestion, type Question } from './questions';
import { ELSE, type Ask } from './job';
import { alike, check, craft, missing, newWords, saidOnce, tidy, tidyText, unsaid, type Fact, type Issue, unsure } from './verify';
import { beforeTitle, BREAK, bulletsOf, joinDeeds, splitDeeds } from './split';
import {
  MORE_SCHEMA, MORE_SYSTEM, moreInput, type MoreEntry, type MoreReply,
  NEW_SCHEMA, NEW_SYSTEM, newInput, type NewReply,
  AGAIN_SYSTEM, CHECK_SCHEMA, CHECK_SYSTEM, FIT_SCHEMA, FIT_SYSTEM, FIX_SCHEMA, FIX_SYSTEM, SETUP_SCHEMA, SETUP_SYSTEM, TAILOR_SCHEMA, TAILOR_SYSTEM, WRITE_SCHEMA, WRITE_SYSTEM,
  JOBS_SYSTEM, againInput, checkInput, jobsInput, fixInput, setupInput, fitInput, writeInput, type CheckReply, type FitReply, type SetupReply, type Target, type WriteReply, type Wording,
} from './prompts';

export interface Suggestion {
  line: string;
  /** The wording it changes: the main resume's, or what an earlier version said. */
  before: string;
  after: string;
  facts: string[];
  reason: 'surface' | 'sharpen' | 'trim' | 'order' | 'added' | 'wish' | 'tense';
  /** The words of the job it answers. */
  for?: string | undefined;
  by: 'claude' | 'code' | 'you';
  /** Kinds of detail a stranger would still miss, to add if they like. */
  gap?: string;
}
export interface Refused { line: string; words: string; issues: Issue[] | Exclude<Fit, true> | 'no-better' | 'checker'; claim?: string }
export interface Outcome { suggestions: Suggestion[]; refused: Refused[] }
/** Whether words fit the page, drawn in the line's own font. `others` are wordings that will be on it too. */
export type Fits = (line: string, words: string, others?: ReadonlyMap<string, string>) => Promise<Fit>;
export interface Common { engine: Engine; signal?: AbortSignal | undefined }

export const array = <T>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);
/** Rows of a reply. Anything that isn't one is ignored. */
export const rowsIn = <T extends object>(value: unknown): T[] => array<T>(value).filter((r) => typeof r === 'object' && r !== null);
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface Sorted { calls: Record<string, Judged['verdict']['call']>; questions: Question[] }
/** Sorts the lines by rule alone. */
export function sortByRule(lines: readonly Judged[]): Sorted {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  return {
    calls: Object.fromEntries(bullets.map((l) => [l.id, l.verdict.call])),
    questions: bullets.filter((l) => l.verdict.call === 'ask' && l.value >= 14).sort((a, b) => b.value - a.value).map(plainQuestion),
  };
}

/** Some replies name a line by its words instead of its id. The words are just as good a name. */
function named<T extends { line: string }>(rows: readonly T[], lines: readonly Judged[]): T[] {
  const plain = (t: string): string => t.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
  const ids = new Set(lines.map((l) => l.id)), byWords = new Map(lines.map((l) => [plain(l.text), l.id]));
  return rows.map((r) => { const said = text(r.line).trim(); return { ...r, line: ids.has(said) ? said : byWords.get(plain(said)) ?? said }; });
}

/** Claude reads every line once. The rules keep a veto: a strong line is never touched, and a poor question is replaced. */
export async function sortLines({ engine, signal }: Common, lines: readonly Judged[], facts: readonly Fact[]): Promise<Sorted> {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  const reply = await engine.ask<SetupReply>({ system: SETUP_SYSTEM, schema: SETUP_SCHEMA, input: setupInput(bullets, facts), effort: 'medium', signal });
  const rows = new Map(named(rowsIn<SetupReply['lines'][number]>(reply.lines), bullets).map((r) => [r.line, r]));
  if (!bullets.some((l) => rows.has(l.id))) throw new EngineError('reply');
  const calls: Sorted['calls'] = {};
  const found: { q: Question; value: number }[] = [];
  for (const l of bullets) {
    const row = rows.get(l.id), rule = l.verdict.call;
    let call = row && ['good', 'reword', 'ask'].includes(row.call) ? row.call : rule;
    // The rules like a clean line even when it doesn't say what came of it. Then Claude's question stands. "3D" and "48V" are not results.
    if (rule === 'good' && l.verdict.score >= 72 && !(call === 'ask' && !shows(l.text).result)) call = 'good';
    // Nothing in it to work with: better words alone would only dress it up.
    if (rule === 'ask' && call === 'reword' && l.verdict.missing.includes('what')) call = 'ask';
    if (call === 'ask' && l.value < 10 && rule !== 'ask') call = 'good';
    if (call === 'ask' && facts.some((f) => f.line === l.id && f.source === 'answer')) call = 'reword';
    calls[l.id] = call;
    if (call !== 'ask') continue;
    const topic = (['own', 'result', 'size', 'how', 'what'] as const).find((t) => t === row?.topic) ?? 'own';
    found.push({ value: l.value, q: row ? asked(l, topic, { ask: text(row.question).trim(), hint: text(row.hint).trim(), picks: rowsIn<{ text: string; more: string }>(row.picks).map((p) => ({ text: text(p.text), more: text(p.more) })) }) : plainQuestion(l) });
  }
  return { calls, questions: found.sort((a, b) => b.value - a.value).map((f) => f.q) };
}

interface Sifted { good: Candidate[]; refused: Refused[] }
interface Candidate { line: Judged; before: string; words: string; facts: Fact[]; gap: string; reason: Suggestion['reason']; for?: string | undefined; rank: number; loose: boolean; /** The rules alone already call it a step up. */ sure: boolean }

/** Keeps wording that fits, says only what its facts say, and is worth the change. */
async function sift(rows: readonly Wording[], lines: ReadonlyMap<string, Judged>, facts: readonly Fact[], fits: Fits, others: readonly string[], reason: Suggestion['reason'] | null, now: ReadonlyMap<string, string>, placed: Map<string, string> = new Map(now), lists: readonly string[] = []): Promise<Sifted> {
  const good: Candidate[] = [], refused: Refused[] = [], seen = new Set<string>();
  // The lines that matter most get the space on the page first.
  const worth = (r: Wording): number => lines.get(text(r.line))?.value ?? 0;
  for (const row of named(rows, [...lines.values()]).sort((a, b) => worth(b) - worth(a))) {
    const line = lines.get(text(row.line));
    if (!line || row.action !== 'rewrite' || seen.has(line.id)) continue;
    seen.add(line.id);
    const before = now.get(line.id) ?? line.text;
    const cited = new Set(array<unknown>(row.facts).map(text));
    // An answer about this very line always counts, cited or not. One about another line never does unless cited.
    const mine = facts.filter((f) => f.source === 'answer' && (f.line === line.id || cited.has(f.id)));
    const why = reason ?? (row.reason && ['surface', 'sharpen', 'trim'].includes(row.reason) ? row.reason : 'sharpen');
    const options = [...new Set([text(row.words), text(row.other), text(row.safer)].filter((w) => w.trim()).map((w) => tidy(w, line.text)).filter((w) => w !== before))];
    let held = placed.get(line.id) === now.get(line.id) ? '' : placed.get(line.id) ?? '';
    for (const [rank, option] of options.entries()) {
      let words = option;
      const issues = check(words, line.text, mine, line.entry);
      const doubt = unsure(issues, lists);
      if (issues.length && !doubt) { refused.push({ line: line.id, words, issues }); continue; }
      const sure = !doubt && worthIt(before, words, why, text(row.for), others, line.current);
      // Rules miss some real improvements, so a near thing goes to the second look, which has to say it is better.
      if (!sure && (why === 'surface' || why === 'trim' || judge(words, others, line.current).score < judge(before, others, line.current).score - 8)) { refused.push({ line: line.id, words, issues: 'no-better' }); continue; }
      let fit = await fits(line.id, words, placed);
      // Many PDFs carry only the letters they use. A missing hyphen shouldn't cost a good line: "24 hour prototype" reads fine.
      const open = words.replace(/(?<=[\p{L}\d])-(?=\p{L})/gu, ' ');
      if (fit === 'letters' && open !== words) { fit = await fits(line.id, open, placed); if (fit === true || fit === 'loose') words = open; }
      // One short word on its own row is a blemish, not a fault.
      if (fit !== true && fit !== 'loose') { refused.push({ line: line.id, words, issues: fit }); continue; }
      // Any mix of what is suggested has to fit, so the longer of two wordings holds the space.
      if (!held || words.length > held.length) { held = words; placed.set(line.id, words); }
      good.push({ line, before, words, facts: mine, gap: text(row.gap).trim(), reason: why, loose: fit === 'loose', for: reason === null ? text(row.for) || undefined : undefined, rank, sure });
    }
  }
  return { good, refused };
}

function worthIt(before: string, words: string, reason: Suggestion['reason'], wanted: string, others: readonly string[], current: boolean): boolean {
  if (reason === 'wish') return true;
  if (isBetter(before, words, others, current)) return true;
  const a = judge(before, others, current).score, b = judge(words, others, current).score;
  if (reason === 'trim') return words.length < before.length * 0.92 && b >= a;
  if (reason !== 'surface' || b < a - 4) return false;
  // Naming something the job asked for that the line only implied.
  const lower = words.toLowerCase(), old = before.toLowerCase();
  return findSkills(wanted).some((s) => !findSkills(before).some((o) => o.name === s.name) && findSkills(words).some((o) => o.name === s.name))
    || wanted.toLowerCase().split(/[^\p{L}\d+#]+/u).some((w) => w.length > 4 && lower.includes(w) && (!old.includes(w) || lower.indexOf(w) < old.indexOf(w) - 12));
}

/** The second pair of eyes. Both wordings of a line go in one call, so a failed first choice costs nothing extra. */
async function secondLook({ engine, signal }: Common, found: readonly Candidate[]): Promise<{ passed: Candidate[]; refused: Refused[] }> {
  if (!found.length) return { passed: [], refused: [] };
  const items = found.map((c, i) => ({
    id: `i${i}`, line: c.line.id, under: c.line.entry, before: c.line.text, after: c.words,
    facts: c.facts.map((f) => (f.question ? `Asked "${f.question}", they said: ${f.text}` : f.text)),
    look_at: newWords(c.words, [c.line.text, ...c.facts.map((f) => f.text)].join(' ')),
  }));
  const reply = await engine.ask<CheckReply>({ system: CHECK_SYSTEM, schema: CHECK_SCHEMA, input: checkInput(items), effort: 'high', kind: 'check', signal });
  const verdicts = new Map(rowsIn<CheckReply['items'][number]>(reply.items).map((r) => [text(r.id), r]));
  const passed: Candidate[] = [], refused: Refused[] = [];
  found.forEach((c, i) => {
    const v = verdicts.get(`i${i}`);
    // No verdict is not a pass.
    if (v?.ok !== true) refused.push({ line: c.line.id, words: c.words, issues: 'checker', claim: text(v?.claim) });
    else if (!c.sure && v.better !== true) refused.push({ line: c.line.id, words: c.words, issues: 'no-better' });
    else passed.push(c);
  });
  // Its favourite has a head start. It still loses to one that sits better on the page or tells more of the facts.
  const picks = new Set(rowsIn<{ id: string }>(reply.best).map((b) => text(b.id)));
  found.forEach((c, i) => { c.rank = c.rank * 0.5 + (picks.has(`i${i}`) ? -2.5 : 0) + (c.loose ? 2 : 0) + craft(c.words, c.line.text, c.facts); });
  return { passed, refused };
}

const PROBLEMS: Record<string, (what: string) => string> = {
  number: (w) => `"${w}" is not in the facts`, tool: (w) => `${w} is not in the facts`, name: (w) => `the name "${w}" is not in the facts`, result: (w) => `the facts don't say "${w}"; tell the result in their words`,
  lead: (w) => `"${w}" claims more responsibility than the facts`, limit: (w) => `it dropped a limit the facts have: ${w}`, lost: (w) => `it lost ${w}, which the line already had`, hype: (w) => `"${w}" is sales talk`,
  drift: (w) => `too many words that aren't in the facts: ${w}`, claim: (w) => `the facts don't say "${w}"`,
};
const problem = (r: Refused): string => typeof r.issues !== 'string' ? r.issues.map((i) => PROBLEMS[i.kind]?.(i.what) ?? '').filter(Boolean).join('; ')
  : r.issues === 'no-better' ? 'it says nothing the original didn’t' : r.issues === 'checker' ? `not supported: ${r.claim ?? ''}` : r.issues === 'letters' ? 'the page’s font lacks a character in it; use plain letters, no symbols or hyphens' : 'too long for the space on the page';

/** Tells Claude what was wrong with a refused line and lets it try once more. */
async function retry(common: Common, sifted: Sifted, lines: ReadonlyMap<string, Judged>, facts: readonly Fact[], again: (rows: readonly Wording[]) => Promise<Sifted>): Promise<Sifted> {
  const failed = [...lines.values()].flatMap((line) => {
    const why = sifted.refused.filter((r) => r.line === line.id && problem(r));
    // A line whose best wording got through doesn't need it. Neither does one there was nothing new to say about.
    if (!why.length || sifted.good.some((g) => g.line.id === line.id && g.rank === 0) || why.every((r) => r.issues === 'no-better')) return [];
    return [{ line, tried: why[0]!.words, problem: problem(why[0]!) }];
  });
  if (!failed.length) return sifted;
  try {
    const reply = await common.engine.ask<WriteReply>({ system: AGAIN_SYSTEM, schema: FIX_SCHEMA, input: againInput(failed, facts), effort: 'medium', signal: common.signal });
    const ids = new Set(failed.map((f) => f.line.id)), more = await again(named(rowsIn<Wording>(reply.lines), [...lines.values()]).filter((r) => ids.has(r.line)));
    // Second tries go ahead of what was left of the first.
    return { good: [...more.good, ...sifted.good.map((g) => (ids.has(g.line.id) ? { ...g, rank: g.rank + 3 } : g))], refused: [...sifted.refused, ...more.refused] };
  } catch (error) {
    if (error instanceof EngineError && error.kind === 'stopped') throw error;
    return sifted;
  }
}

async function settle(common: Common, sifted: Sifted): Promise<Outcome> {
  const { passed, refused } = await secondLook(common, sifted.good);
  const best = new Map<string, Candidate>();
  for (const c of passed) { const b = best.get(c.line.id); if (!b || c.rank < b.rank) best.set(c.line.id, c); }
  return {
    suggestions: [...best.values()].map((c) => ({ line: c.line.id, before: c.before, after: c.words, facts: [c.line.id, ...c.facts.map((f) => f.id)], reason: c.reason, for: c.for, by: 'claude' as const, ...(plainHint(c.gap, [c.line.text, ...c.facts.map((f) => f.text)].join(' ')) ? { gap: c.gap.trim().replace(/[.\s]+$/, '') } : {}) })),
    refused: [...sifted.refused, ...refused],
  };
}

/** Skills lists never lose a tool, so one named there is safe to leave out of a sentence. */
const listed = (lines: readonly Judged[]): string[] => lines.filter((l) => l.kind === 'list').map((l) => l.text);
const map = (lines: readonly Judged[]): Map<string, Judged> => new Map(lines.map((l) => [l.id, l]));

/** A slipped tense needs no Claude. */
export async function tenses(lines: readonly Judged[], fits: Fits, placed?: ReadonlyMap<string, string>): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  for (const l of lines) {
    const words = fixTense(l.text, l.current);
    if (words && await fits(l.id, words, placed) === true) out.push({ line: l.id, before: l.text, after: words, facts: [l.id], reason: 'tense', by: 'code' });
  }
  return out;
}

/** After the questions: better words for the main resume. `now` holds earlier wordings when a line gets one more detail. */
export async function writeMain(common: Common, lines: readonly Judged[], facts: readonly Fact[], work: ReadonlySet<string>, fits: Fits, field: string, now: ReadonlyMap<string, string> = new Map()): Promise<Outcome> {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  if (!bullets.some((l) => work.has(l.id))) return { suggestions: await tenses(bullets, fits), refused: [] };
  if (!now.size) return inTwo(await writeJobs(common, lines, facts, work, fits, field), fits);
  const reply = await common.engine.ask<WriteReply>({ system: WRITE_SYSTEM, schema: WRITE_SCHEMA, input: writeInput(bullets, facts, work, field, now, listed(lines)), effort: 'high', signal: common.signal });
  const rows = named(rowsIn<Wording>(reply.lines), bullets).filter((r) => work.has(r.line));
  // One tally of the page for both tries.
  const placed = new Map<string, string>([...now].filter(([id]) => !work.has(id)));
  const go = (some: readonly Wording[]): Promise<Sifted> => sift(some, map(bullets), facts, fits, bullets.map((b) => b.text), 'sharpen', now, placed, listed(lines));
  const out = await settle(common, await retry(common, await go(rows), map(bullets), facts, go));
  return out;
}

interface Job { title: string; work: boolean; lines: Judged[]; facts: Fact[] }
const jobsOf = (lines: readonly Judged[], facts: readonly Fact[], work: ReadonlySet<string>): Job[] => {
  const out = new Map<number, Job>();
  for (const l of lines) {
    if (l.kind !== 'bullet') continue;
    const j = out.get(l.entryIndex) ?? { title: l.entry || l.sectionName, work: false, lines: [], facts: [] };
    j.lines.push(l); j.work ||= work.has(l.id); j.facts.push(...facts.filter((f) => f.source === 'answer' && f.line === l.id));
    out.set(l.entryIndex, j);
  }
  return [...out.values()];
};
interface Slot { line: Judged; words: string; cost: number; from: Candidate | null }

/**
 * A whole job at a time. What someone tapped about one line may be the best thing about the job, so its facts can go on
 * any of its lines, strongest first. Honesty is measured against everything known about that job and nothing else.
 */
async function writeJobs(common: Common, lines: readonly Judged[], facts: readonly Fact[], work: ReadonlySet<string>, fits: Fits, field: string, target?: Target): Promise<Outcome> {
  const jobs = jobsOf(lines, facts, work), elsewhere = target?.other ?? [], lists = listed(lines), bullets = lines.filter((l) => l.kind === 'bullet');
  const reply = await common.engine.ask<WriteReply>({ system: target ? TAILOR_SYSTEM : JOBS_SYSTEM, schema: target ? TAILOR_SCHEMA : WRITE_SCHEMA, input: jobsInput(jobs, work, field, lists, target), effort: 'high', signal: common.signal });
  const placed = new Map<string, string>();
  const read = async (rows: readonly Wording[], job: Job): Promise<Sifted> => {
    const good: Candidate[] = [], refused: Refused[] = [], ids = map(job.lines);
    for (const row of named(rows, job.lines)) {
      const line = ids.get(text(row.line));
      if (!line || row.action !== 'rewrite') continue;
      for (const [rank, raw] of [...new Set([text(row.words), text(row.other), text(row.safer)].filter((w) => w.trim()).map((w) => tidy(w, line.text)))].entries()) {
        let words = raw;
        if (words === line.text) continue;
        // The line it mostly retells sets the limits it has to keep, wherever it stands now.
        const home = job.lines.reduce((a, b) => (alike(words, b.text) > alike(words, a.text) ? b : a), line);
        const known: Fact[] = [...job.lines.filter((l) => l !== home).map((l) => ({ id: l.id, text: l.text, source: 'resume' as const })), ...[...job.facts, ...elsewhere].map((f) => (f.line === home.id ? f : { ...f, topic: 'how' as const }))];
        // A figure or tool may move to another line of the job. Whether any went missing is counted over the whole job.
        const issues = check(words, home.text, known, `${line.entry} ${line.sectionName}`).filter((i) => i.kind !== 'lost' && i.kind !== 'same' && !saidOnce(i)
          // What they said they did themselves isn't bound by a "helped" on the old line it lands nearest to.
          && !(i.kind === 'limit' && /^(help|assist|aid|support|contribut|participat|collaborat|involv|took|work)/i.test(i.what) && job.facts.some((f) => alike(words, f.text) > 0.25)));
        if (issues.length && !unsure(issues, lists)) { refused.push({ line: line.id, words, issues }); continue; }
        let fit = await fits(line.id, words, placed);
        const open = words.replace(/(?<=[\p{L}\d])-(?=\p{L})/gu, ' ');
        if (fit === 'letters' && open !== words) { fit = await fits(line.id, open, placed); if (fit === true || fit === 'loose') words = open; }
        if (fit !== true && fit !== 'loose') { refused.push({ line: line.id, words, issues: fit }); continue; }
        if (words.length > (placed.get(line.id)?.length ?? 0)) placed.set(line.id, words);
        good.push({ line, before: line.text, words, facts: [...job.lines.filter((l) => l !== line).map((l): Fact => ({ id: l.id, text: l.text, source: 'resume' })), ...job.facts, ...elsewhere], gap: text(row.gap).trim(), reason: target && (row.reason === 'surface' || row.reason === 'trim') ? row.reason : 'sharpen', ...(target && text(row.for).trim() ? { for: text(row.for).trim() } : {}), loose: fit === 'loose', rank, sure: true });
      }
    }
    return { good, refused };
  };
  const rows = named(rowsIn<Wording>(reply.lines), bullets), sifted: Sifted = { good: [], refused: [] };
  for (const job of jobs.filter((j) => j.work)) {
    const one = await read(rows.filter((r) => job.lines.some((l) => l.id === r.line)), job);
    sifted.good.push(...one.good); sifted.refused.push(...one.refused);
  }
  const near = [...facts], reasons = new Map(rows.map((r) => [r.line, r])), byLine = new Map(jobs.flatMap((j) => j.lines.map((l) => [l.id, j] as const)));
  const again = async (some: readonly Wording[]): Promise<Sifted> => {
    const out: Sifted = { good: [], refused: [] };
    for (const s of some) { const first = reasons.get(s.line), r: Wording = { ...s, ...(first?.reason ? { reason: first.reason } : {}), ...(first?.for ? { for: first.for } : {}) }, job = byLine.get(r.line); if (!job) continue; const one = await read([r], job); out.good.push(...one.good); out.refused.push(...one.refused); }
    return out;
  };
  // For a second try each line sees everything known about its job.
  for (const l of bullets) for (const f of byLine.get(l.id)!.facts) if (f.line !== l.id) near.push({ ...f, line: l.id });
  const { passed, refused } = await secondLook(common, (await retry(common, sifted, map(bullets), near, again)).good);
  const out: Outcome = { suggestions: [], refused: [...sifted.refused, ...refused] };
  const wanted = new Set(target?.asks.filter((a) => a.met).flatMap((a) => a.names));
  for (const job of jobs.filter((j) => j.work)) {
    // For a job, a match counts more the sooner the eye meets it: early in its line, and in an early line.
    // It outweighs the second look's favourite, which was picked without seeing the job.
    const seen = (words: string, at: number): number => (wanted.size ? late(words, wanted) * 7 + (late(words, wanted) < 1 ? at * 0.4 : 0) : 0);
    const slots = job.lines.map((line, at): Slot[] => [
      { line, words: line.text, cost: craft(line.text, line.text, job.facts) + (target ? 0.5 : line.verdict.call === 'good' && !work.has(line.id) ? -2 : 2.5) + seen(line.text, at), from: null },
      ...passed.filter((c) => c.line === line).map((c) => ({ line, words: c.words, cost: c.rank + seen(c.words, at), from: c })).sort((a, b) => a.cost - b.cost).slice(0, job.lines.length > 5 ? 2 : 3)]);
    for (const s of bestMix(slots, job.lines.map((l) => l.text), lists)) if (s.from) {
      const c = s.from, used = c.facts.filter((f) => f.source === 'answer' && alike(f.text, c.words) > 0);
      out.suggestions.push({ line: c.line.id, before: c.before, after: c.words, facts: [c.line.id, ...used.map((f) => f.id)], reason: c.reason, ...(c.for ? { for: c.for } : {}), by: 'claude', ...(!target && plainHint(c.gap, [...job.lines.map((l) => l.text), ...job.facts.map((f) => f.text)].join(' ')) ? { gap: c.gap.replace(/[.\s]+$/, '') } : {}) });
    }
  }
  const taken = new Map(out.suggestions.map((s) => [s.line, s.after]));
  if (!target) out.suggestions.push(...await tenses(bullets.filter((l) => !taken.has(l.id)), fits, taken));
  const order = new Map(lines.map((l, i) => [l.id, i]));
  out.suggestions.sort((a, b) => order.get(a.line)! - order.get(b.line)!);
  return out;
}

/** How far into a line the first thing the job wants comes, from 0 to 1. 1 when it isn't there. */
function late(words: string, wanted: ReadonlySet<string>): number {
  const all = words.split(' '), at = all.findIndex((_, i) => [...withMeant(findSkills(all.slice(0, i + 1).join(' ')).map((s) => s.name))].some((n) => wanted.has(n)));
  return at < 0 ? 1 : at / all.length;
}
/** One wording for each line of a job, chosen together: nothing told twice, and no figure or tool lost on the way. */
function bestMix(slots: readonly Slot[][], original: readonly string[], lists: readonly string[]): Slot[] {
  let best: Slot[] = slots.map((s) => s[0]!), least = Infinity;
  const go = (at: number, mix: Slot[], cost: number): void => {
    if (at === slots.length) {
      const all = cost + missing(original, mix.map((m) => m.words), lists) * 5 + unsaid(original, mix.map((m) => m.words)) * 1.5;
      if (all < least) { least = all; best = [...mix]; }
      return;
    }
    for (const s of slots[at]!) go(at + 1, [...mix, s], cost + s.cost + mix.reduce((n, m) => { const a = alike(s.words, m.words); return n + (a > 0.34 ? a * 20 : 0); }, 0));
  };
  // Very long jobs are settled in parts, which is close enough.
  if (slots.length > 7) return [...bestMix(slots.slice(0, 7), original.slice(0, 7), lists), ...bestMix(slots.slice(7), original.slice(7), lists)];
  go(0, [], 0);
  return best;
}

export interface Story { id: string; skill: string; said: string; fact: Fact }
const COMMON = new Set(['project', 'class', 'course', 'team', 'intern', 'internship', 'student', 'assistant', 'design', 'engineering', 'research', 'personal', 'software']);
const marks = (t: string): string[] => t.toLowerCase().split(/[^\p{L}\d+#]+/u).filter((w) => w.length > 3 && !COMMON.has(w));
/** Where each thing said about a skill belongs: with the job or project it names, or, when it names none, a place of its own. */
export function homes(facts: readonly Fact[], bullets: readonly Judged[], asks: readonly Ask[]): { facts: Fact[]; stories: Story[] } {
  const wanted = new Set(asks.flatMap((a) => a.names)), stories: Story[] = [];
  const placed = facts.map((f) => {
    const m = f.topic === 'skill' && !f.line ? /^Has used (.+?)\.\s+(.+)$/s.exec(f.text) : null;
    if (!m && f.question === ELSE && !f.line) {
      const said = f.text.slice(f.text.indexOf(':') + 1).trim();
      // An exam goes with the skills, not among the projects.
      if (said.split(/\s+/).length >= 4 && !/^Passed/.test(f.text)) stories.push({ id: `${f.id}-0`, skill: '', said: f.text, fact: f });
    }
    if (!m) return f;
    let home: string | undefined;
    // One answer can tell of a class and of something done alone.
    m[2]!.trim().split(/\.\s+(?=(?:In a class|On my own):)/).forEach((said, n) => {
      const words = new Set(marks(said)), at = bullets.find((l) => { const name = l.entry.split(' · ')[0]!, hits = marks(name).filter((w) => words.has(w)); return hits.length > 1 || marks(name.split(',')[0]!).some((w) => hits.includes(w)); });
      if (at) { home ??= at.id; return; }
      if (!wanted.has(m[1]!) || said.replace(/^(in a class|on my own):/i, '').trim().split(/\s+/).length < 4) return;
      // Told twice, on two cards: one story.
      const twin = stories.find((x) => marks(x.said).filter((w) => words.has(w)).length > 1);
      if (twin) { twin.said = `${twin.said}; ${said}`; if (!twin.skill.includes(m[1]!)) twin.skill = `${twin.skill}, ${m[1]!}`; } else stories.push({ id: `${f.id}-${String(n)}`, skill: m[1]!, said, fact: f });
    });
    return home ? { ...f, line: home } : f;
  });
  return { facts: placed, stories };
}

/** Words that name a kind of thing and claim nothing. */
const NAMING = new Set(['project', 'group', 'team', 'class', 'course', 'coursework', 'personal', 'app', 'application', 'work', 'volunteer', 'volunteering', 'the', 'and', 'for', 'with', 'of', 'in', 'a', 'an']);
/** What to call a new project, or nothing. A name can claim things too, so only their own words stay in it. */
export function entryTitle(raw: string, theirs: string): string {
  const own = (w: string): boolean => !newWords(w, theirs).some((x) => !NAMING.has(x.toLowerCase()));
  const title = tidyText(raw).split(' ').filter(own).join(' ').replace(/[:.,]+$/, '');
  return /^\p{Lu}/u.test(title) && title.length <= 60 && !title.includes(':') && marks(title).length ? title : '';
}
/** A small project for each story that has none, checked like every other line. */
export async function newEntries(common: Common, stories: readonly Story[], like: Judged, job: { title: string; company: string; text: string }): Promise<{ title: string; words: string; fact: string; skill: string }[]> {
  if (!stories.length) return [];
  const reply = await common.engine.ask<NewReply>({ system: NEW_SYSTEM, schema: NEW_SCHEMA, input: newInput(stories.map(({ id, skill, said }) => ({ id, skill, said })), job), effort: 'medium', signal: common.signal });
  const titles = new Map<string, string>(), good: Candidate[] = [];
  for (const e of rowsIn<NewReply['entries'][number]>(reply.entries)) {
    const st = stories.find((x) => x.id === text(e.story));
    if (!st || e.keep !== true || titles.has(st.id)) continue;
    const theirs = `${st.skill} ${st.said}`, title = entryTitle(text(e.title), theirs);
    if (!title) continue;
    const line: Judged = { ...like, id: st.id, entry: title, text: theirs, current: false }, fact: Fact = { ...st.fact, id: st.id, text: theirs, line: st.id };
    // Nothing stood here before, so nothing can be lost, and what the name says needn't be said twice.
    for (const [rank, raw] of [text(e.words), text(e.safer)].entries()) {
      const words = tidy(raw, like.text);
      if (!raw.trim() || check(words, theirs, [fact], title).some((x) => x.kind !== 'lost' && !(x.kind === 'limit' && (title.toLowerCase().includes(x.what.toLowerCase()) || (/^(our|we|us|team|group)$/i.test(x.what) && /\b(group|team)\b/i.test(`${title} ${words}`)))))) continue;
      titles.set(st.id, title);
      good.push({ line, before: theirs, words, facts: [fact], gap: '', reason: 'wish', loose: false, rank, sure: true });
    }
  }
  const out = await settle(common, { good, refused: [] });
  return out.suggestions.slice(0, 2).map((s) => { const st = stories.find((x) => x.id === s.line)!; return { title: titles.get(s.line)!, words: s.after, fact: st.fact.id, skill: st.skill }; });
}

/** Each thing said, on its own: "Made a template: one page. Sat in meetings." holds two. */
export const statements = (t: string): string[] => t.split(/\.\s+|\n/).map((x) => x.replace(/\.$/, '').trim()).filter((x) => x.split(/\s+/).length > 2);
/** The part of a statement a page already tells. */
const toldOn = (page: ReadonlySet<string>, said: string): number => { const w = marks(said); return w.length ? w.filter((x) => page.has(x) || page.has(x.replace(/(ed|ing|s)$/, ''))).length / w.length : 1; };
/** What was said about each job or project and reached none of its lines. */
export function leftOut(bullets: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[]): MoreEntry[] {
  const out: MoreEntry[] = [];
  for (const entry of new Set(bullets.map((l) => l.entry))) {
    const mine = bullets.filter((l) => l.entry === entry), ids = new Set(mine.map((l) => l.id)), said = facts.filter((f) => f.source === 'answer' && f.line && ids.has(f.line));
    const words = marks(mine.map((l) => now.get(l.id) ?? l.text).join(' ')), page = new Set([...words, ...words.map((w) => w.replace(/(ed|ing|s)$/, ''))]);
    const left = [...new Set(said.flatMap((f) => statements(f.text)))].filter((x) => toldOn(page, x) < 0.7);
    if (left.length) out.push({ name: entry, bullets: mine.map((l) => ({ id: l.id, text: now.get(l.id) ?? l.text })), said: said.map(({ id, text: t }) => ({ id, text: t })), left });
  }
  return out;
}
/** Bullets for what was told and left out, best first, for as long as the page has space. */
async function addMissed(common: Common, bullets: readonly Judged[], suggestions: readonly Suggestion[], facts: readonly Fact[], job: { title: string; company: string; text: string }, now: ReadonlyMap<string, string>, fits: Fits): Promise<Suggestion[]> {
  const words = new Map([...now, ...suggestions.map((s) => [s.line, s.after] as const)]), entries = leftOut(bullets, words, facts);
  if (!entries.length) return [...suggestions];
  const reply = await common.engine.ask<MoreReply>({ system: MORE_SYSTEM, schema: MORE_SCHEMA, input: moreInput(entries, job), effort: 'high', signal: common.signal });
  const ids = map(bullets), found = new Map<string, { host: Judged; worth: number }>(), good: Candidate[] = [];
  rowsIn<MoreReply['bullets'][number]>(reply.bullets).forEach((b, i) => {
    const host = ids.get(text(b.line)), cited = new Set(array<unknown>(b.facts).map(text)), worth = Number(b.worth);
    if (!host || !(worth >= 2)) return;
    const near = bullets.filter((l) => l.entry === host.entry), places = new Set(near.map((l) => l.id)), mine = facts.filter((f) => f.source === 'answer' && cited.has(f.id) && f.line && places.has(f.line));
    if (!mine.length) return;
    // The line may lean on what its own job already says, but must bring something the page doesn't have.
    const source = mine.map((f) => f.text).join(' '), id = `more-${String(i)}`, own = [host.entry, ...near.map((l) => l.text)].join(' . '), told = bulletsOf(near.map((l) => words.get(l.id) ?? l.text).join(BREAK));
    const line: Judged = { ...host, id, text: source };
    for (const [rank, raw] of [text(b.words), text(b.safer)].entries()) {
      const say = tidy(raw, host.text);
      if (!raw.trim() || told.some((t) => alike(t, say) > 0.6)) continue;
      if (check(say, source, [...mine, ...near.map((l): Fact => ({ id: l.id, text: l.text, source: 'resume', line: l.id }))], own).some((x) => x.kind !== 'lost' && !saidOnce(x))) continue;
      found.set(id, { host, worth });
      good.push({ line, before: source, words: say, facts: mine, gap: '', reason: 'wish', loose: false, rank, sure: true });
    }
  });
  const passed = (await settle(common, { good, refused: [] })).suggestions.sort((a, b) => found.get(b.line)!.worth - found.get(a.line)!.worth);
  const out = new Map(suggestions.map((s) => [s.line, s])), taken: string[] = [];
  for (const p of passed) {
    const { host } = found.get(p.line)!, old = out.get(host.id), was = old?.after ?? words.get(host.id) ?? host.text;
    if (taken.some((t) => alike(t, p.after) > 0.6)) continue;
    // A new project's name comes after everything that belongs to this one.
    const mine = beforeTitle(was), after = [mine, p.after, ...(was === mine ? [] : [was.slice(mine.length).replace(/^\n/, '')])].join(BREAK);
    const rest = (id: string): Map<string, string> => new Map([...out.values()].filter((s) => s.line !== id).map((s) => [s.line, s.after]));
    if (await fits(host.id, after, rest(host.id)) !== true) {
      // On a full page the best ones take the place of a plain duty: no figure, no tool, nothing said about it, not touched already.
      if (found.get(p.line)!.worth < 3) continue;
      const dull = bullets.filter((l) => l.entry === host.entry && !out.has(l.id) && !facts.some((f) => f.source === 'answer' && f.line === l.id) && l.verdict.score < 50 && !missing([words.get(l.id) ?? l.text], [''], [])).sort((a, b) => a.verdict.score - b.verdict.score);
      for (const l of dull) if (await fits(l.id, p.after, rest(l.id)) === true) {
        out.set(l.id, { line: l.id, before: now.get(l.id) ?? l.text, after: p.after, facts: p.facts.filter((f) => f !== p.line), reason: 'added', by: 'claude' }); taken.push(p.after); break;
      }
      continue;
    }
    taken.push(p.after);
    out.set(host.id, { ...(old ?? { line: host.id, before: now.get(host.id) ?? host.text, facts: [host.id], by: 'claude' as const }), after, facts: [...new Set([...(old?.facts ?? [host.id]), ...p.facts.filter((f) => f !== p.line)])], reason: 'added' });
  }
  return [...out.values()];
}

/** Changed lines that tell two things done become two bullets, wherever the page has the space. */
async function inTwo(out: Outcome, fits: Fits): Promise<Outcome> {
  const now = new Map(out.suggestions.map((s) => [s.line, s.after]));
  // The longest first: they gain the most.
  for (const s of [...out.suggestions].sort((a, b) => b.after.length - a.after.length)) {
    const two = splitDeeds(s.after);
    if (two && await fits(s.line, two, new Map([...now].filter(([id]) => id !== s.line))) === true) now.set(s.line, two);
  }
  return { ...out, suggestions: out.suggestions.map((s) => ({ ...s, after: now.get(s.line)! })) };
}

/** For one job. `now` is what each line says in the main resume; honesty is still measured against the original and the answers. */
export async function tailor(common: Common, lines: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[], job: { title: string; company: string; text: string }, asks: readonly Ask[], fits: Fits, field: string, /** The line a new project can follow, when the page has a place for one. */ host: string | null = null): Promise<Outcome> {
  // Every wording in the main resume already passed the honesty check, so it stands as fact here.
  const shown = lines.map((l) => ({ ...l, text: joinDeeds(now.get(l.id) ?? l.text) })), bullets = shown.filter((l) => l.kind === 'bullet');
  if (!bullets.length) return { suggestions: [], refused: [] };
  const { facts: placed, stories } = homes(facts, bullets, asks);
  const room: Fits = (id, words, others) => fits(id, words, new Map([...now, ...(others ?? [])]));
  const [made, added] = await Promise.all([writeJobs(common, shown, placed, new Set(bullets.map((l) => l.id)), room, field, { job, asks, other: facts.filter((f) => f.source === 'answer' && !lines.some((l) => l.id === f.line)) }), host ? newEntries(common, stories, bullets[0]!, job).catch(() => []) : []]);
  const out = await inTwo(made, room);
  const was = (id: string): string => now.get(id) ?? lines.find((l) => l.id === id)!.text;
  let suggestions: Suggestion[] = out.suggestions.map((s) => ({ ...s, before: was(s.line) })).filter((s) => s.after !== s.before);
  // The page has the last word: a project that doesn't fit whole isn't added at all.
  const others = new Map(suggestions.filter((s) => s.line !== host).map((s) => [s.line, s.after]));
  for (const n of host ? added : []) {
    const old = suggestions.find((s) => s.line === host), after = [old?.after ?? was(host!), `${n.title}:`, n.words].join(BREAK);
    if (await room(host!, after, others) !== true) continue;
    const next: Suggestion = { ...(old ?? { line: host!, before: was(host!), facts: [host!], by: 'claude' as const }), after, facts: [...(old?.facts ?? [host!]), n.fact], reason: 'added', for: n.skill };
    suggestions = [...suggestions.filter((s) => s !== old), next];
  }
  // An extra that fails never costs them the rest.
  suggestions = await addMissed(common, bullets, suggestions, placed, job, now, room).catch((e: unknown) => { if (common.signal?.aborted) throw e; return suggestions; });
  return { ...out, suggestions };
}

/** What to ask for this one job, each about the line it most likely belongs to. None when the resume already shows it. */
export async function askForJob({ engine, signal }: Common, lines: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[], job: { title: string; company: string; text: string }, asked: readonly string[] = [], skipped: readonly string[] = []): Promise<Question[]> {
  const bullets = lines.filter((l) => l.kind === 'bullet').map((l) => ({ ...l, text: joinDeeds(now.get(l.id) ?? l.text) })), ids = map(bullets);
  if (!bullets.length) return [];
  const other = facts.filter((f) => f.source === 'answer' && !ids.has(f.line ?? ''));
  const reply = await engine.ask<FitReply>({ system: FIT_SYSTEM, schema: FIT_SCHEMA, input: fitInput(bullets, facts, listed(lines), { job, asks: [], other }, asked, skipped), effort: 'medium', signal });
  const out: Question[] = [];
  for (const row of named(rowsIn<FitReply['cards'][number]>(reply.cards), bullets)) {
    const line = ids.get(text(row.line));
    if (!line || out.some((q) => q.line === line.id)) continue;
    const card = fitCard(line, job.text, { need: text(row.need), hint: text(row.hint), picks: rowsIn<{ text: string; more: string }>(row.picks).map((p) => ({ text: text(p.text), more: text(p.more) })) });
    if (card) out.push(card);
  }
  return out;
}

/** One line, changed the way the person asked. What they typed counts as something they said. */
export async function fixLine(common: Common, line: Judged, now: string, wish: string, facts: readonly Fact[], fits: Fits): Promise<Outcome> {
  const said: Fact = { id: 'wish', text: wish, source: 'answer', line: line.id, topic: 'edit' };
  const all = [...facts, said];
  const reply = await common.engine.ask<WriteReply>({ system: FIX_SYSTEM, schema: FIX_SCHEMA, input: fixInput(line, now, wish, facts), effort: 'medium', kind: 'line', signal: common.signal });
  const rows = rowsIn<Wording>(reply.lines).slice(0, 1).map((r) => ({ ...r, line: line.id }));
  return settle(common, await sift(rows, map([line]), all, fits, [], 'wish', new Map([[line.id, now]])));
}

/** What a resume is mostly about, for the short note on what readers in that field look for. */
export function fieldOf(resumeText: string): string {
  const counts = new Map<string, number>();
  for (const s of findSkills(resumeText)) if (s.field !== 'general') counts.set(s.field, (counts.get(s.field) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'general';
}
