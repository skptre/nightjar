/**
 * The honesty check that runs in code. New wording may only say what its facts
 * say: no new numbers, tools, names, results or leadership, and no quietly
 * dropped "about", "prototype" or "with a team". A second check by Claude
 * catches what words alone can't show, but nothing gets past this one first.
 */
import { HYPE, STRONG } from './judge';
import { findSkills } from './skills';

export interface Fact {
  id: string;
  /** Exact words, from the resume or typed by the person. */
  text: string;
  source: 'resume' | 'answer';
  /** The resume line it is about, if any. */
  line?: string;
  /** What was asked, for an answer. */
  question?: string;
  topic?: 'own' | 'size' | 'result' | 'how' | 'what' | 'skill' | 'edit';
}

export type Issue =
  | { kind: 'number' | 'tool' | 'name' | 'result' | 'lead' | 'limit' | 'lost' | 'hype' | 'drift' | 'claim'; what: string }
  | { kind: 'facts' | 'same' | 'empty'; what: string };

const SMALL: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, dozen: 12, half: 0.5, twice: 2, double: 2, doubled: 2, triple: 3, tripled: 3 };
const ABOUT = /(?:\b(?:about|around|roughly|approximately|approx\.?|nearly|almost|maybe|probably|perhaps|like|an estimated|estimated|circa|ish)\s+|~\s?)(?:\p{L}+\s+){0,1}$/iu;
const OVER = /(?:\b(?:over|more than|at least|above|upwards of|exceeding|beyond)\s+)(?:\p{L}+\s+){0,1}$/iu;
const UNDER = /(?:\b(?:under|less than|fewer than|at most|up to|below|within)\s+)(?:\p{L}+\s+){0,1}$/iu;
export interface Num { value: number; unit: string; mod: '' | 'about' | 'over' | 'under'; range?: number; raw: string }

export function numbers(text: string): Num[] {
  const out: Num[] = [];
  const re = /(?<![\p{L}\d.])([$€£]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(%|percent\b|x\b|k\b|m\b|million\b|thousand\b)?(\+|ish\b)?|\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|twice|doubled?|tripled?)\b/giu;
  for (const m of text.matchAll(re)) {
    const word = m[5]?.toLowerCase();
    // "One of the …" is not a count anyone would check.
    if (word === 'one' && /^\s+(of|another|place)\b/i.test(text.slice(m.index + m[0].length))) continue;
    let value = word ? SMALL[word]! : Number(m[2]!.replace(/,/g, ''));
    const tail = m[3]?.toLowerCase();
    if (tail === 'k' || tail === 'thousand') value *= 1e3;
    if (tail === 'm' || tail === 'million') value *= 1e6;
    const unit = m[1] ? '$' : tail === '%' || tail === 'percent' ? '%' : tail === 'x' || /^(twice|double|triple)/.test(word ?? '') ? 'x' : '';
    const before = text.slice(Math.max(0, m.index - 28), m.index);
    const mod = m[4] === '+' || OVER.test(before) ? 'over' : m[4] || ABOUT.test(before) ? 'about' : UNDER.test(before) ? 'under' : '';
    out.push({ value, unit, mod, raw: m[0].trim() });
  }
  // "10 to 50 people" is one loose amount, not two exact ones.
  for (const m of text.matchAll(/(?<!from )(?<![\d.,])(\d[\d,.]*)\s?(?:to|-|–|or)\s?(\d[\d,.]*)/gi)) {
    if (/\bfrom\s+[$€£]?$/i.test(text.slice(0, m.index))) continue;
    const a = Number(m[1]!.replace(/,/g, '')), b = Number(m[2]!.replace(/[,.]$/g, '').replace(/,/g, ''));
    const x = out.find((n) => n.value === a), y = out.find((n) => n.value === b);
    if (x && y && b > a) { x.range = b; y.range = a; }
  }
  return out;
}

export function stem(word: string): string {
  const w = word.toLowerCase().replace(/[’']s$/, '').replace(/[^\p{L}\d+#]/gu, '');
  if (w.length < 5) return w.replace(/s$/, '');
  const cut = w.replace(/(ations?|ments?|ings?|ied|ies|ers?|ors?|ed|es|ly|s)$/, (m) => (m === 'ied' || m === 'ies' ? 'y' : ''));
  return cut.replace(/([^aeiouls])\1$/, '$1').replace(/e$/, '');
}
const PLAIN = new Set(`a an the and or but nor so of to in on at by for from with without into onto over under between across through during after before while when where which who whom whose that this these those it its their his her our your as is are was were be been being has have had do does did not no than then also both each every all any some more most other such only own same can could will would may might per via about around roughly nearly almost plus up down out off using use used new now still first last one two`.split(' '));
/** Pairs that say the same thing, so swapping them claims nothing new. */
const SAME = [['made', 'built', 'created', 'developed', 'wrote', 'coded', 'programmed', 'make', 'build', 'create', 'develop', 'write'], ['app', 'application', 'tool', 'program', 'software'], ['people', 'users', 'person', 'coworkers', 'students', 'members'], ['fixed', 'resolved', 'solved', 'repaired', 'corrected', 'debugged'], ['bugs', 'issues', 'defects', 'errors'], ['tested', 'verified', 'checked', 'validated'], ['looked', 'examined', 'analyzed', 'studied', 'reviewed', 'investigated'], ['taught', 'tutored', 'trained', 'guided', 'explained', 'walked', 'onboarded', 'showed'], ['ran', 'operated', 'conducted', 'performed', 'did', 'carried'], ['put', 'set', 'installed', 'assembled', 'configured'], ['talked', 'presented', 'spoke'], ['got', 'gathered', 'collected'], ['sped', 'faster', 'quicker', 'accelerated'], ['cut', 'reduced', 'lowered', 'shortened', 'decreased', 'less', 'fewer'], ['swap', 'swaps', 'trade', 'exchange'], ['data', 'readings', 'measurements'], ['added', 'introduced', 'implemented']].map((g) => new Set(g.map(stem)));

const RESULTS: Record<string, RegExp> = {
  faster: /\b(faster|quicker|speed(s|ing)?( up)?|sped|accelerat\w*)\b/i,
  less: /\b(reduc\w+|cut(s|ting)?|decreas\w+|lower(ed|ing|s)|shorten\w*|minimi[sz]\w+|trimm\w+|shr[aiu]nk\w*|down (to|from)|less|fewer)\b/i,
  saved: /\b(sav(ed|es|ing|ings))\b/i,
  more: /\b(increas\w+|rais(ed|ing|es)|grew|grow(ing|th)|doubl\w+|tripl\w+|expand\w+|boost\w*|maximi[sz]\w+)\b/i,
  better: /\b(improv\w+|enhanc\w+|better|optimi[sz]\w+|streamlin\w+|strengthen\w*|refin\w+)\b/i,
  gone: /\b(eliminat\w+|prevent\w*|remov\w+|avoid\w*)\b/i,
  prize: /\b(won|win(ner|ning)|award\w*|finalist|first[- ]place|top \d|placed|ranked|honou?r\w*|selected|recogni[sz]\w+)\b/i,
  shipped: /\b(ship(ped|ping|s)?|deploy\w*|production|released?|launch\w*|went live|live)\b/i,
  adopted: /\b(adopt\w*|used by|relied on|in use|rolled out)\b/i,
};
/** A result may be put another way, but only by one that means no more. */
const ALLOWS: Record<string, string[]> = { less: ['saved', 'faster', 'gone'], saved: ['less', 'faster'], faster: ['saved', 'less'], better: ['faster', 'less', 'saved', 'more', 'gone'], adopted: [], more: [], gone: [], prize: [], shipped: [] };
const LEAD = /\b(led|lead(ing)?|manag(ed|ing)|direct(ed|ing)|head(ed|ing) up|headed|supervis(ed|ing)|found(ed|ing)|co-?founded|own(ed|ing|ership)|overs(aw|eeing)|mentor(ed|ing)|architect(ed|ing)?|engineered|design(ed|ing)|invent(ed|ing)|pioneer(ed|ing)|initiat(ed|ing)|establish(ed|ing)|coordinat(ed|ing)|sole(ly)?|single-handedly|independently|expert|senior|principal)\b/gi;
const HELPING = /^(?:[^:.]{2,48}:\s+)?(helped|help|assisted|assist|aided|supported|support|contributed|contribute|participated|participate|collaborated|collaborate|involved|took part|worked (with|on|alongside)|work (with|on))\b/i;
const LIMITS: [string, RegExp][] = [
  ['basic', /\b(basic|simple|introductory|beginner|rudimentary)\b/i], ['prototype', /\b(prototypes?|prototyped|prototyping|proof[- ]of[- ]concept|mock-?ups?|demo|draft|beta|mvp)\b/i],
  ['simulated', /\b(simulat\w+|modell?ed|in theory|theoretical\w*)\b/i], ['part', /\b(part of|partial(ly)?|portions? of|some of|half of)\b/i],
  ['tried', /\b(tried|attempted|planned|proposed|started|began|almost finished|unfinished|in progress|ongoing)\b/i], ['class', /\b(class|course|coursework|homework|assignment|school project|hackathon|capstone)\b/i],
];
const TEAM = /\b(team(mates?)?|partners?|group|we|our|together|jointly|alongside|with (two|three|four|five|\d+) (others?|students?|people|engineers?)|co-?(designed|led|wrote|built|developed|authored|organized|created))\b/i;
const FREQ = /\b(daily|weekly|monthly|nightly|every (day|week|month|night|shift)|each (day|week|month)|24\/7|real[- ]time|company[- ]wide|campus[- ]wide|nation(al|wide)|global(ly)?|enterprise|scalable|at scale|production[- ]grade|end[- ]to[- ]end|full[- ]stack)\b/gi;

/** Everything new wording says that its facts don't. An empty list means it passed. */
export function check(words: string, original: string, facts: readonly Fact[], context = ''): Issue[] {
  const issues: Issue[] = [];
  const now = words.trim();
  if (!now) return [{ kind: 'empty', what: '' }];
  if (now === original.trim()) return [{ kind: 'same', what: '' }];
  const source = [original, ...facts.map((f) => f.text)].join(' . ');
  const answers = facts.filter((f) => f.source === 'answer');
  const add = (kind: Issue['kind'], what: string): void => { if (!issues.some((i) => i.kind === kind && i.what === what)) issues.push({ kind, what } as Issue); };

  const known = numbers(source);
  for (const n of numbers(now)) {
    const twins = known.filter((k) => k.value === n.value && (k.unit === n.unit || (n.unit === '' && k.unit === 'x') || (n.unit === 'x' && k.unit === '')));
    if (!twins.length) { add('number', n.raw); continue; }
    // "About 40" may not harden into "40", and "40" may not swell into "over 40".
    if (twins.every((k) => k.mod === 'about') && n.mod !== 'about') add('limit', `about ${n.raw}`);
    else if (n.mod === 'over' && !twins.some((k) => k.mod === 'over')) add('number', `over ${n.raw}`);
    else if (n.mod !== 'under' && twins.every((k) => k.mod === 'under')) add('limit', `under ${n.raw}`);
    if (twins.every((k) => k.range !== undefined) && !numbers(now).some((o) => twins.some((k) => k.range === o.value))) add('limit', `${n.raw} is one end of a range`);
  }
  const kept = numbers(now);
  for (const n of numbers(original)) if (!kept.some((k) => k.value === n.value)) add('lost', n.raw);

  const mine = new Set(findSkills(source).map((s) => s.name)), used = findSkills(now).map((s) => s.name);
  for (const s of used) if (!mine.has(s)) add('tool', s);
  for (const s of findSkills(original)) if (!used.includes(s.name)) add('lost', s.name);

  const flat = ` ${`${source} ${context}`.toLowerCase().replace(/[^\p{L}\d+#]+/gu, ' ')} `;
  const tokens = now.split(/\s+/);
  tokens.forEach((t, i) => {
    const core = t.replace(/^[^\p{L}\d]+|[^\p{L}\d+#]+$/gu, '').replace(/[’']s$/, '');
    const start = i === 0 || /[.:!?]$/.test(tokens[i - 1]!);
    if (!/^\p{Lu}/u.test(core) || (start && !/^\p{Lu}{2,}/u.test(core) && !/\p{Ll}\p{Lu}/u.test(core)) || core === 'I') return;
    const parts = core.toLowerCase().replace(/[^\p{L}\d+#]+/gu, ' ').trim();
    if (!flat.includes(` ${parts} `) && !flat.includes(` ${parts.replace(/s$/, '')} `)) add('name', core);
  });

  const said = Object.keys(RESULTS).filter((k) => RESULTS[k]!.test(source));
  if (/\bfrom\b[^.]{1,24}\bto\b/i.test(source)) said.push('less', 'more');
  for (const [k, re] of Object.entries(RESULTS)) {
    const hit = re.exec(now);
    if (hit && !said.includes(k) && !ALLOWS[k]!.some((o) => said.includes(o))) add('result', hit[0]);
  }
  const stems = new Set(source.split(/[^\p{L}\d+#’'-]+/u).map(stem));
  for (const m of now.matchAll(LEAD)) if (!stems.has(stem(m[0])) && !stems.has(stem(m[0].replace(/^led$/i, 'lead'))) && !(/^lead|^led/i.test(m[0]) && /\b(led|lead|leader|captain|head)\b/i.test(source))) add('lead', m[0]);
  for (const m of now.matchAll(FREQ)) if (!source.toLowerCase().includes(m[0].toLowerCase())) add('claim', m[0]);

  const ownAnswer = answers.some((f) => f.topic === 'own' || f.topic === 'what');
  if (HELPING.test(original) && !HELPING.test(now) && !/\bco-?\p{L}+/iu.test(now) && !ownAnswer) add('limit', HELPING.exec(original)![1]!);
  if (TEAM.test(original) && !TEAM.test(now) && !ownAnswer) add('limit', TEAM.exec(original)![0]);
  for (const [name, re] of LIMITS) if (re.test(source) && !re.test(now)) { if (re.test(original) || answers.some((f) => re.test(f.text) && uses(now, f))) add('limit', re.exec(source)?.[0] ?? name); }

  const hype = HYPE.exec(now);
  if (hype && !original.toLowerCase().includes(hype[0].toLowerCase())) add('hype', hype[0]);
  if (/—/.test(now) && !/—/.test(original)) add('hype', '—');
  const fresh = newWords(now, source);
  const content = tokens.map(stem).filter((s) => s.length > 2 && !PLAIN.has(s)).length;
  if (fresh.length > Math.max(3, content * 0.34)) add('drift', fresh.join(', '));
  return issues;
}

/** Whether wording draws on an answer: it shares a number or an uncommon word with it. */
export function uses(words: string, fact: Fact): boolean {
  const mine = new Set(words.split(/[^\p{L}\d+#]+/u).map(stem));
  return fact.text.split(/[^\p{L}\d+#]+/u).map(stem).some((s) => (s.length > 3 || /\d/.test(s)) && !PLAIN.has(s) && mine.has(s));
}

/** Words with some meaning that appear in none of the facts. The second check looks at these first. */
export function newWords(words: string, source: string): string[] {
  const have = new Set(source.split(/[^\p{L}\d+#’']+/u).map(stem));
  const verbs = new Set([...STRONG].map(stem));
  const out = words.split(/[^\p{L}\d+#’']+/u).filter((w, i) => {
    const s = stem(w);
    if (s.length < 3 || PLAIN.has(w.toLowerCase()) || have.has(s) || SMALL[w.toLowerCase()] !== undefined || /^\d/.test(w)) return false;
    if (SAME.some((g) => g.has(s) && [...g].some((o) => have.has(o)))) return false;
    return !(i === 0 && verbs.has(s));
  });
  return [...new Set(out)];
}

/** Straightens what Claude tends to add by habit, before anything is checked. */
export function tidy(words: string, original: string): string {
  let out = words.replace(/[\u00a0\s]+/g, ' ').replace(/\*\*|__|`/g, '').trim();
  if (!/—/.test(original)) out = out.replace(/\s*—\s*/g, ', ');
  out = /[’]/.test(original) || !/'/.test(original) ? out.replace(/(\p{L})'(\p{L})/gu, '$1’$2') : out.replace(/’/g, "'");
  const stop = /[.]$/.test(original.trim());
  out = stop ? (/[.!?]$/.test(out) ? out : `${out}.`) : out.replace(/\.$/, '');
  return out.charAt(0).toUpperCase() + out.slice(1);
}
