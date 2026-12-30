/*
 * How well a resume backs up what one posting asks, ask by ask.
 *
 * Each ask gets the resume line that best proves it and a credit from 0 to 1:
 * the tools it names (exact, with what they can't be done without), and what it
 * means (a small text model on the device, or plain shared words without one).
 * Where the line sits matters: done in a job or project counts fully, named in a
 * skills list or a course less. The score is the share of the posting's asks that
 * the resume backs, required ones counting double. Eligibility lines (degree,
 * dates, visa) and qualities nobody can show on a page are left out of it.
 */
import { findSkills, withMeant, covered } from '@/studio/skills';
import { headingKind } from '@/studio/reader';
import type { Ask } from './asks';

export type Where = 'work' | 'head' | 'list' | 'course' | 'other';
export interface Evidence { text: string; where: Where }
export type Level = 'shown' | 'listed' | 'partly' | 'missing';
export interface AskFit { ask: Ask; credit: number; level: Level; /** Index of the proving line, -1 for none. */ line: number; via: 'tool' | 'meaning' | 'none' }
export interface Fit {
  /** 0-100, or null when the posting lists nothing to check and there is no title to go on. */
  score: number | null;
  asks: AskFit[];
  /** Asks that count toward the score. */
  counted: number;
  /** The share of what the posting asks that the resume backs, 0-100, null when it asks nothing checkable. */
  asked: number | null;
  /** How close the person's background is to the job as a whole (its title and text), 0-100, when known. */
  background: number | null;
}
/** The text model's vectors (unit length) for the asks and lines given, in the same order, and for the job's title and whole posting. */
export interface Vectors { asks: readonly Float32Array[]; lines: readonly Float32Array[]; title?: Float32Array; posting?: Float32Array }
export const dot = (a: Float32Array, b: Float32Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };
/** The average direction of some vectors, unit length. */
export function centroid(vs: readonly Float32Array[]): Float32Array | null {
  if (!vs.length) return null;
  const out = new Float32Array(vs[0]!.length);
  for (const v of vs) for (let i = 0; i < out.length; i++) out[i]! += v[i]!;
  const n = Math.sqrt(dot(out, out)) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= n;
  return out;
}

/** What a line is worth by where it sits. A job's title alone can say "partly", never "shown". */
const WHERE_WORTH: Record<Where, number> = { work: 1, head: 0.6, list: 0.7, course: 0.6, other: 0.6 };
const ANY = /\b(?:or|such as|e\.?g|including|like|one of|any|similar|equivalent|etc|and\/or)\b|\//i;
const CHECKABLE = /\b(?:experience|knowledge|proficien\w*|familiar\w*|understanding|coursework|background|skills? (?:in|with)|ability to (?:use|read|write|design|program|build|analy)|certifi\w+|license|portfolio|hands[- ]on|projects?|exposure|working knowledge|fluent|expertise)\b/i;
const BULLET = /^[\s]*[•●▪◦○■\-–*·»>]\s*/;
const COPIED_WORTH = 0.35;
/**
 * Qualities every posting asks for in its own words and every resume shows in others:
 * "leadership experience" is shown by "Led a team of 4". Each is what an ask says,
 * then what a line of work or a project has to say to show it.
 */
const TRAITS: [RegExp, RegExp][] = [
  [/\blead(?:ership|ing)?\b|\bmentor|\binitiative|\bownership\b|\bdrive (?:for )?results/i, /\b(?:led|lead(?:ing)?|mentor\w*|captain|president|chair\w*|head of|managed (?:a |the )?(?:team|group|staff)|supervis\w*|founded|co-?founded|organi[sz]ed|coordinat\w*|promoted|spearhead\w*)\b/i],
  [/\bteam|\bcollaborat|\bcross[- ]functional|\bwork(?:ing)? (?:well )?with others|\binterpersonal|\brelationships?\b/i, /\b(?:team|teams|collaborat\w*|cross[- ]functional|partner\w*|with (?:engineers|designers|stakeholders|peers|faculty|clients)|relationships?)\b/i],
  [/\bcommunicat|\bpresent|\bwritten\b|\bwriting\b|\bcontent\b|\bstorytell|\baudiences?\b|\bexplain/i, /\b(?:present\w*|communicat\w*|wrote|writ\w*|report(?:ed|s)?|document\w*|publish\w*|pitch\w*|taught|tutor\w*|social media|newsletter|content|campaign|blog|articles?|posters?)\b/i],
  [/\bclient|\bcustomer|\bservice[- ]oriented|\bpatients?\b|\bstakeholders?\b/i, /\b(?:clients?|customers?|patients?|guests?|donors?|stakeholders?|sales|front desk|retail|service)\b/i],
  [/\bbuil[dt]\b|\bship(?:ped|ping)?\b|\bside projects?|\bsomething real|\bturn \w+ (?:ideas )?into|\bprototyp/i, /\b(?:built|developed|created|designed|launched|shipped|implemented|prototyped|fabricated|assembled|programmed|coded|deployed)\b/i],
  [/\banaly[sz]|\bquantitative|\bcritical thinking|\blogical reasoning|\bnumbers\b|\bmodeling\b|\bdata\b/i, /\b(?:analy[sz]\w*|model(?:ed|ing|led|ling)?|forecast\w*|valuation\w*|statistic\w*|regression|calculat\w*|measur\w*|evaluat\w*|data|metrics?|quantif\w*)\b/i],
  [/\bproblem[- ]solv|\btroubleshoot|\bdebug/i, /\b(?:solv\w*|troubleshoot\w*|debug\w*|diagnos\w*|resolv\w*|fix\w*|improv\w*|optimi[sz]\w*|reduc\w*)\b/i],
  [/\bresearch\b|\bexperiment/i, /\b(?:research\w*|experiment\w*|lab(?:oratory)?|studies|literature|hypothes\w*|publication)\b/i],
  [/\b\d\s*(?:[-–]|to)\s*\d+\s*years?\b|\bprior (?:work|internship)|\bwork experience\b|\binternships?\b/i, /\b(?:intern(?:ship)?|analyst|assistant|associate|engineer|developer|co-?op)\b/i],
];
const TRAIT_CREDIT = 0.6;

/** Resume lines from plain text, each marked by the part of the page it sits in. */
export function evidenceFromText(text: string): Evidence[] {
  const raw = text.replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && !/^[|•●\s—–-]+$/.test(l));
  const joined: { text: string; bullet: boolean }[] = [];
  for (const l of raw) {
    const prev = joined.at(-1);
    // A row that wraps on from a long one before it, not a new line that happens to start in lower case.
    if (prev && !BULLET.test(l) && /^[a-z(,&]/.test(l) && !/[.:;!?]$/.test(prev.text) && prev.text.length >= 60 && !headingKind(l)) prev.text += ` ${l}`;
    else joined.push({ text: l.replace(BULLET, ''), bullet: BULLET.test(l) });
  }
  let section: string | null = null;
  return joined.flatMap(({ text: t, bullet }) => {
    const h = t.length < 45 ? headingKind(t) : null;
    if (h) { section = /course/i.test(t) ? 'course' : h; return []; }
    if (/@|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/.test(t) && t.length < 120) return [];
    const where: Where = /^(?:relevant )?coursework\b|^courses?\b/i.test(t) || section === 'course' ? 'course'
      : section === 'skills' || /^[\w /&]{2,30}:\s*\S/.test(t) && t.split(/[,;|]/).length >= 3 ? 'list'
      : section === 'experience' || section === 'projects' ? (bullet || t.length > 60 && /[a-z]{3,}ed\b|\b(?:built|led|wrote|ran|made)\b/i.test(t) ? 'work' : 'head')
      : section === 'education' ? 'other' : bullet ? 'work' : 'other';
    return [{ text: t, where }];
  });
}

const known = new Map<string, Set<string>>();
function toolsOf(text: string): Set<string> {
  let s = known.get(text);
  if (!s) { s = withMeant(findSkills(text).map((x) => x.name)); if (known.size > 20000) known.clear(); known.set(text, s); }
  return s;
}
const has = (line: Set<string>, tool: string): boolean => line.has(tool) || covered(tool, [...line]);

/** Plain shared words, for when there is no text model: content words in common, rarer ones counting more. */
const STOP = new Set('a an and are as at be by can for from has have in into is it its of on or our the their this to with you your will we using use used work working ability able experience knowledge strong understanding familiarity proficiency good excellent skills skill related relevant including such other etc new across within plus least one two three years year preferred required basic solid demonstrated proven hands'.split(' '));
const stem = (w: string): string => w.replace(/(?:ations?|ings?|ers?|ies|ed|es|s|al|ly)$/, '').slice(0, 7);
const words = (t: string): Set<string> => new Set(t.toLowerCase().match(/[a-z][a-z0-9+#]+/g)?.filter((w) => !STOP.has(w) && w.length > 2).map(stem) ?? []);
export function sharedWords(a: string, b: string): number {
  const x = words(a), y = words(b); if (!x.size || !y.size) return 0;
  let n = 0; for (const w of x) if (y.has(w)) n++;
  return n / Math.sqrt(x.size * Math.max(3, y.size));
}

export interface FitOptions {
  /** Meaning credit: similarity at or below `low` is worth nothing, at or above `high` everything. */
  low?: number; high?: number;
  /** Also count plain shared words when there is a model; the better of the two wins. */
  words?: boolean;
}
/** Share of the score that comes from the background as a whole; the rest is what the posting asks. */
export const BACKGROUND_SHARE = 0.35;
/** The most a posting with nothing to check can score: a good match, never a strong one. */
export const BACKGROUND_ONLY_MOST = 59;
/** With fewer asks than this to check, a match can be good but not strong. */
const FEW = 3, FEW_MOST = 69;
/**
 * A posting that lists one or two asks says little: meeting its one Excel line is not a
 * 100% fit. Its share is pulled toward the middle as if it listed this many more asks,
 * each met by about this much.
 */
const THIN = 3, THIN_AT = 0.3;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
/**
 * The raw share, put on the scale people read: 70 and up is what a careful recruiter
 * rated a good or excellent fit (4-5 of 5), 50-69 a possible one, 30-49 weak, under 30
 * not a fit. Set from 144 resume-job pairs rated that way; it moves no job past another.
 */
const SCALE: [number, number][] = [[0, 0], [22, 30], [39, 50], [47, 70], [65, 90], [100, 100]];
export function onScale(raw: number): number {
  for (let i = 1; i < SCALE.length; i++) {
    const [x0, y0] = SCALE[i - 1]!, [x1, y1] = SCALE[i]!;
    if (raw <= x1) return y0 + ((raw - x0) * (y1 - y0)) / (x1 - x0);
  }
  return 100;
}

/** Content words of a text, for spotting a line that copies an ask. */
const askWords = (t: string): string[] => [...words(t)];
/**
 * A line that repeats an ask in the posting's own words proves nothing: anyone can paste
 * "Experience with Python and SQL" onto a page. It still names what it names, as a list would.
 */
export function copies(ask: string, line: string): boolean {
  const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim();
  if (norm(ask) && norm(ask) === norm(line)) return true;
  const a = askWords(ask); if (a.length < 3) return false;
  const l = words(line); let n = 0; for (const w of a) if (l.has(w)) n++;
  return n / a.length >= 0.75;
}

export function scoreFit(asks: readonly Ask[], lines: readonly Evidence[], model?: Vectors, options: FitOptions = {}): Fit {
  const low = options.low ?? (model ? 0.3 : 0.08), high = options.high ?? (model ? 0.6 : 0.45);
  const similar = model ? (a: number, i: number): number => dot(model.asks[a]!, model.lines[i]!) : undefined;
  const lineTools = lines.map((l) => toolsOf(l.text));
  // Lines that copy any ask of this posting count for little: named, never shown. A real skills list doesn't copy.
  const copied = lines.map((l) => asks.some((a) => (a.kind === 'must' || a.kind === 'nice') && copies(a.text, l.text)));
  const worth = (i: number): number => (copied[i] ? Math.min(COPIED_WORTH, WHERE_WORTH[lines[i]!.where]) : WHERE_WORTH[lines[i]!.where]);
  let got = 0, all = 0, counted = 0;
  const out = asks.map((ask, a): AskFit => {
    if (ask.kind === 'gate' || ask.kind === 'soft') return { ask, credit: 0, level: 'missing', line: -1, via: 'none' };
    const tools = [...toolsOf(ask.text)].filter((t) => findSkills(ask.text).some((s) => s.name === t));
    // The tools it names: any one of them when it offers a choice, every one when it doesn't.
    let tool = 0, toolLine = -1;
    if (tools.length) {
      const any = ANY.test(ask.text) || tools.length === 1;
      const best = tools.map((t) => { let v = 0, at = -1; lines.forEach((l, i) => { const w = has(lineTools[i]!, t) ? worth(i) : 0; void l; if (w > v) { v = w; at = i; } }); return { v, at }; });
      if (any) { const b = best.reduce((m, x) => (x.v > m.v ? x : m)); tool = b.v; toolLine = b.at; }
      else { tool = best.reduce((s, x) => s + x.v, 0) / best.length; toolLine = best.reduce((m, x) => (x.v > m.v ? x : m)).at; }
    }
    // What it means.
    let mean = 0, meanLine = -1;
    lines.forEach((l, i) => {
      const s = similar ? similar(a, i) : sharedWords(ask.text, l.text);
      if (copied[i]) return; // its own words back say nothing about meaning
      let v = Math.min(1, Math.max(0, (s - low) / (high - low)));
      if (similar && options.words) v = Math.max(v, Math.min(1, Math.max(0, (sharedWords(ask.text, l.text) - 0.08) / 0.37)));
      v *= worth(i);
      if (v > mean) { mean = v; meanLine = i; }
    });
    // A named tool that isn't there can't be made up for by a similar line.
    if (tools.length) mean = Math.min(mean, 0.5 + 0.5 * tool);
    const plain = Math.max(tool, mean);
    if (!tools.length && mean < TRAIT_CREDIT) {
      // A quality shown by what someone did, in a job or a project.
      for (const [asks, shows] of TRAITS) {
        if (!asks.test(ask.text)) continue;
        const i = lines.findIndex((l, k) => !copied[k] && (l.where === 'work' || l.where === 'head') && shows.test(l.text));
        if (i >= 0) { mean = TRAIT_CREDIT; meanLine = i; break; }
      }
    }
    const credit = Math.max(tool, mean);
    const line = tool >= mean ? toolLine : meanLine;
    const where = line >= 0 ? lines[line]!.where : 'other';
    const level: Level = credit < 0.3 ? 'missing' : credit < 0.65 ? 'partly' : where === 'work' || where === 'head' ? 'shown' : 'listed';
    const weight = (ask.kind === 'must' ? 1 : 0.5) * (tools.length || CHECKABLE.test(ask.text) ? 1 : 0.6);
    // The quality shows on the ask, but the score stays with what sets people apart.
    got += weight * plain; all += weight; counted++;
    return { ask, credit, level, line: credit < 0.3 ? -1 : line, via: credit < 0.3 ? 'none' : tool >= mean ? 'tool' : 'meaning' };
  });
  // The background: the lines closest to the job's title (outside skills lists), and the whole page against the whole posting.
  const parts: number[] = [];
  // Lines that copy the posting say nothing about the person's background either.
  const own = lines.flatMap((l, i) => (copied[i] ? [] : [i]));
  if (model?.title) {
    const near = own.filter((i) => lines[i]!.where !== 'list').map((i) => dot(model.title!, model.lines[i]!)).sort((x, y) => y - x).slice(0, 3);
    if (near.length) parts.push(clamp01((near.reduce((s, x) => s + x, 0) / near.length - 0.2) / 0.4));
  }
  const page = model ? centroid(own.map((i) => model.lines[i]!)) : null;
  if (model?.posting && page) parts.push(clamp01((dot(page, model.posting) - 0.3) / 0.5));
  const background = parts.length ? Math.round((100 * parts.reduce((s, x) => s + x, 0)) / parts.length) : null;
  const asked = counted ? Math.round((100 * (got + THIN * THIN_AT)) / (all + THIN)) : null;
  const score = asked === null ? background : background === null ? asked : (1 - BACKGROUND_SHARE) * asked + BACKGROUND_SHARE * background;
  // With nothing to check, background alone can't make a strong match.
  const shown = score === null ? null : Math.round(onScale(score));
  const most = asked === null ? BACKGROUND_ONLY_MOST : counted < FEW ? FEW_MOST : 100;
  return { score: shown === null ? null : Math.min(shown, most), asks: out, counted, asked, background };
}
