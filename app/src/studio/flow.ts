/**
 * The whole path from a line to a suggestion. Code decides which lines are worth
 * touching, Claude writes, code checks what it wrote, a second Claude that never
 * saw the job checks again, and only what is left is shown to the person.
 */
import { EngineError, type Engine } from './engine';
import type { Fit } from './pdf/resume-pdf';
import { isBetter, judge, type Judged } from './judge';
import { findSkills } from './skills';
import { plainQuestion, usable, type Question } from './questions';
import { linesForJob, type Ask } from './job';
import { check, newWords, tidy, type Fact, type Issue } from './verify';
import {
  CHECK_SCHEMA, CHECK_SYSTEM, FIX_SYSTEM, SETUP_SCHEMA, SETUP_SYSTEM, TAILOR_SCHEMA, TAILOR_SYSTEM, WRITE_SCHEMA, WRITE_SYSTEM,
  checkInput, fixInput, setupInput, tailorInput, writeInput, type CheckReply, type SetupReply, type WriteReply, type Wording,
} from './prompts';

export interface Suggestion {
  line: string;
  /** The wording it changes: the main resume's, or what an earlier version said. */
  before: string;
  after: string;
  facts: string[];
  reason: 'surface' | 'sharpen' | 'trim' | 'order' | 'added' | 'wish';
  /** The words of the job it answers. */
  for?: string | undefined;
  by: 'claude' | 'code' | 'you';
}
export interface Refused { line: string; words: string; issues: Issue[] | Exclude<Fit, true> | 'no-better' | 'checker'; claim?: string }
export interface Outcome { suggestions: Suggestion[]; refused: Refused[] }
/** Whether words fit the page, drawn in the line's own font. `others` are wordings that will be on it too. */
export type Fits = (line: string, words: string, others?: ReadonlyMap<string, string>) => Promise<Fit>;
interface Common { engine: Engine; signal?: AbortSignal | undefined }

const array = <T>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);
/** Rows of a reply. Anything that isn't one is ignored. */
const rowsIn = <T extends object>(value: unknown): T[] => array<T>(value).filter((r) => typeof r === 'object' && r !== null);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface Sorted { calls: Record<string, Judged['verdict']['call']>; questions: Question[] }
/** Sorts the lines by rule alone. */
export function sortByRule(lines: readonly Judged[]): Sorted {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  return {
    calls: Object.fromEntries(bullets.map((l) => [l.id, l.verdict.call])),
    questions: bullets.filter((l) => l.verdict.call === 'ask' && l.value >= 14).sort((a, b) => b.value - a.value).map(plainQuestion),
  };
}

/** Claude reads every line once. The rules keep a veto: a strong line is never touched, and a poor question is replaced. */
export async function sortLines({ engine, signal }: Common, lines: readonly Judged[], facts: readonly Fact[]): Promise<Sorted> {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  const reply = await engine.ask<SetupReply>({ system: SETUP_SYSTEM, schema: SETUP_SCHEMA, input: setupInput(bullets, facts), effort: 'medium', signal });
  const rows = new Map(rowsIn<SetupReply['lines'][number]>(reply.lines).map((r) => [text(r.line), r]));
  if (!bullets.some((l) => rows.has(l.id))) throw new EngineError('reply');
  const calls: Sorted['calls'] = {};
  const found: { q: Question; value: number }[] = [];
  for (const l of bullets) {
    const row = rows.get(l.id), rule = l.verdict.call;
    let call = row && ['good', 'reword', 'ask'].includes(row.call) ? row.call : rule;
    if (rule === 'good' && l.verdict.score >= 72) call = 'good';
    // Nothing in it to work with: better words alone would only dress it up.
    if (rule === 'ask' && call === 'reword' && l.verdict.missing.includes('what')) call = 'ask';
    if (call === 'ask' && l.value < 10 && rule !== 'ask') call = 'good';
    if (call === 'ask' && facts.some((f) => f.line === l.id && f.source === 'answer')) call = 'reword';
    calls[l.id] = call;
    if (call !== 'ask') continue;
    const options = array<unknown>(row?.options).map(text).filter(Boolean);
    const ask = text(row?.question).trim();
    const topic = (['own', 'result', 'size', 'how', 'what'] as const).find((t) => t === row?.topic);
    found.push({ value: l.value, q: ask && topic && usable(ask, options, l.text) ? { id: `q-${l.id}`, line: l.id, topic, ask, options } : plainQuestion(l) });
  }
  return { calls, questions: found.sort((a, b) => b.value - a.value).map((f) => f.q) };
}

interface Candidate { line: Judged; before: string; words: string; facts: Fact[]; reason: Suggestion['reason']; for?: string | undefined; rank: number }

/** Keeps wording that fits, says only what its facts say, and is worth the change. */
async function sift(rows: readonly Wording[], lines: ReadonlyMap<string, Judged>, facts: readonly Fact[], fits: Fits, others: readonly string[], reason: Suggestion['reason'] | null, now: ReadonlyMap<string, string>): Promise<{ good: Candidate[]; refused: Refused[] }> {
  const good: Candidate[] = [], refused: Refused[] = [], seen = new Set<string>(), placed = new Map(now);
  for (const row of rows) {
    const line = lines.get(text(row.line));
    if (!line || row.action !== 'rewrite' || seen.has(line.id)) continue;
    seen.add(line.id);
    const before = now.get(line.id) ?? line.text;
    const cited = new Set(array<unknown>(row.facts).map(text));
    // An answer about this very line always counts, cited or not. One about another line never does unless cited.
    const mine = facts.filter((f) => f.source === 'answer' && (f.line === line.id || cited.has(f.id)));
    const why = reason ?? (row.reason && ['surface', 'sharpen', 'trim'].includes(row.reason) ? row.reason : 'sharpen');
    const options = [...new Set([text(row.words), text(row.safer)].map((w) => tidy(w, line.text)).filter((w) => w && w !== before))];
    let held = '';
    for (const [rank, words] of options.entries()) {
      const issues = check(words, line.text, mine, line.entry);
      if (issues.length) { refused.push({ line: line.id, words, issues }); continue; }
      if (!worthIt(before, words, why, text(row.for), others, line.current)) { refused.push({ line: line.id, words, issues: 'no-better' }); continue; }
      const fit = await fits(line.id, words, placed);
      if (fit !== true) { refused.push({ line: line.id, words, issues: fit }); continue; }
      // Any mix of what is suggested has to fit, so the longer of two wordings holds the space.
      if (!held || words.length > held.length) { held = words; placed.set(line.id, words); }
      good.push({ line, before, words, facts: mine, reason: why, for: reason === null ? text(row.for) || undefined : undefined, rank });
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
    id: `i${i}`, before: c.line.text, after: c.words,
    facts: c.facts.map((f) => (f.question ? `Asked "${f.question}", they said: ${f.text}` : f.text)),
    look_at: newWords(c.words, [c.line.text, ...c.facts.map((f) => f.text)].join(' ')),
  }));
  const reply = await engine.ask<CheckReply>({ system: CHECK_SYSTEM, schema: CHECK_SCHEMA, input: checkInput(items), effort: 'high', signal });
  const verdicts = new Map(rowsIn<CheckReply['items'][number]>(reply.items).map((r) => [text(r.id), r]));
  const passed: Candidate[] = [], refused: Refused[] = [];
  found.forEach((c, i) => {
    const v = verdicts.get(`i${i}`);
    // No verdict is not a pass.
    if (v?.ok === true) passed.push(c); else refused.push({ line: c.line.id, words: c.words, issues: 'checker', claim: text(v?.claim) });
  });
  return { passed, refused };
}

async function settle(common: Common, sifted: { good: Candidate[]; refused: Refused[] }): Promise<Outcome> {
  const { passed, refused } = await secondLook(common, sifted.good);
  const best = new Map<string, Candidate>();
  for (const c of passed) { const b = best.get(c.line.id); if (!b || c.rank < b.rank) best.set(c.line.id, c); }
  return {
    suggestions: [...best.values()].map((c) => ({ line: c.line.id, before: c.before, after: c.words, facts: [c.line.id, ...c.facts.map((f) => f.id)], reason: c.reason, for: c.for, by: 'claude' as const })),
    refused: [...sifted.refused, ...refused],
  };
}

const map = (lines: readonly Judged[]): Map<string, Judged> => new Map(lines.map((l) => [l.id, l]));

/** After the questions: better words for the main resume. */
export async function writeMain(common: Common, lines: readonly Judged[], facts: readonly Fact[], work: ReadonlySet<string>, fits: Fits, field: string): Promise<Outcome> {
  const bullets = lines.filter((l) => l.kind === 'bullet');
  if (!bullets.some((l) => work.has(l.id))) return { suggestions: [], refused: [] };
  const reply = await common.engine.ask<WriteReply>({ system: WRITE_SYSTEM, schema: WRITE_SCHEMA, input: writeInput(bullets, facts, work, field), effort: 'high', signal: common.signal });
  const rows = rowsIn<Wording>(reply.lines).filter((r) => work.has(text(r.line)));
  return settle(common, await sift(rows, map(bullets), facts, fits, bullets.map((b) => b.text), 'sharpen', new Map()));
}

/** For one job. `now` is what each line says in the main resume; honesty is still measured against the original and the answers. */
export async function tailor(common: Common, lines: readonly Judged[], now: ReadonlyMap<string, string>, facts: readonly Fact[], job: { title: string; company: string; text: string }, asks: readonly Ask[], fits: Fits, field: string): Promise<Outcome> {
  const chosen = linesForJob(lines, asks);
  if (!chosen.length) return { suggestions: [], refused: [] };
  const shown = chosen.map((l) => ({ ...l, text: now.get(l.id) ?? l.text }));
  const reply = await common.engine.ask<WriteReply>({ system: TAILOR_SYSTEM, schema: TAILOR_SCHEMA, input: tailorInput(shown, facts, job, asks, field), effort: 'high', signal: common.signal });
  const out = await settle(common, await sift(rowsIn<Wording>(reply.lines), map(chosen), facts, fits, [...now.values()], null, now));
  const order = new Map(lines.map((l, i) => [l.id, i]));
  out.suggestions.sort((a, b) => order.get(a.line)! - order.get(b.line)!);
  return out;
}

/** One line, changed the way the person asked. What they typed counts as something they said. */
export async function fixLine(common: Common, line: Judged, now: string, wish: string, facts: readonly Fact[], fits: Fits): Promise<Outcome> {
  const said: Fact = { id: 'wish', text: wish, source: 'answer', line: line.id, topic: 'edit' };
  const all = [...facts, said];
  const reply = await common.engine.ask<WriteReply>({ system: FIX_SYSTEM, schema: WRITE_SCHEMA, input: fixInput(line, now, wish, facts), effort: 'medium', signal: common.signal });
  const rows = rowsIn<Wording>(reply.lines).slice(0, 1).map((r) => ({ ...r, line: line.id }));
  return settle(common, await sift(rows, map([line]), all, fits, [], 'wish', new Map([[line.id, now]])));
}

/** What a resume is mostly about, for the short note on what readers in that field look for. */
export function fieldOf(resumeText: string): string {
  const counts = new Map<string, number>();
  for (const s of findSkills(resumeText)) if (s.field !== 'general') counts.set(s.field, (counts.get(s.field) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'general';
}
