/**
 * The honesty check that runs in code. New wording may only say what its facts
 * say: no new numbers, tools, names, results or leadership, and no quietly
 * dropped "about", "prototype" or "with a team". A second check by Claude
 * catches what words alone can't show, but nothing gets past this one first.
 */
import { HYPE, STRONG } from './judge';
import { covered, findSkills, withMeant } from './skills';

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
const OVER = /(?:\b(?:over|more than|longer than|at least|above|upwards of|exceeding|beyond|in excess of|an excess of)\s+)(?:\p{L}+\s+){0,1}$/iu;
const UNDER = /(?:\b(?:under|less than|fewer than|at most|up to|below)\s+)(?:\p{L}+\s+){0,1}$/iu;
export interface Num { value: number; unit: string; mod: '' | 'about' | 'over' | 'under'; range?: number; raw: string }

/** "One fall", "over two seasons": a stretch of time, not a count. */
const SPAN = /^\s*(\p{Ll}+ )?(day|night|week|weekend|month|quarter|semester|term|season|summer|fall|winter|spring|holiday|year|evening|shift)s?\b/iu;
export function numbers(given: string): Num[] {
  // "13,7%" is how much of the world writes 13.7%.
  const text = given.replace(/(\d),(\d{1,2})(?=\s?[%+])/g, '$1.$2').replace(/\bx(\d+)\b/g, '$1x').replace(/\bmin\. ?(?=\d)/gi, 'at least ').replace(/(\d)\+ (million|billion|thousand)\b/gi, '$1 $2+')
    // "+10k users" is 10k or more; "+12%" is a rise and stays as it is.
    .replace(/(^|[\s(])\+(\d[\d,.]*\s?(?:thousand|million|billion|k|m)?)(?![\p{L}\d.,]|\s?(?:%|percent))/giu, '$1$2+');
  const out: Num[] = [], where: number[] = [];
  const re = /(?<![\p{L}\d.])([$€£]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(%|percent\b|x\b|k\b|mm?\b|bn?\b|million\b|billion\b|thousand\b)?(\+|[- ]plus\b|ish\b)?|\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|twice|doubled?|tripled?)\b/giu;
  for (const m of text.matchAll(re)) {
    const word = m[5]?.toLowerCase();
    // "3D printed" counts nothing.
    if (/^[- ]?D\b/.test(text.slice(m.index + m[0].length)) && /^[23]$/.test(m[2] ?? '')) continue;
    // "One of the …" is not a count anyone would check.
    if (word === 'one' && /^\s+(of|another|place)\b/i.test(text.slice(m.index + m[0].length))) continue;
    const next = text.slice(m.index + m[0].length);
    if (word === 'one' && (SPAN.test(next) || /\b(day|week|month|year|round|phase|part|version)\s$/i.test(text.slice(0, m.index)))) continue;
    let value = word ? SMALL[word]! : Number(m[2]!.replace(/,/g, ''));
    const tail = m[3]?.toLowerCase();
    if (tail === 'k' || tail === 'thousand') value *= 1e3;
    if (tail === 'm' || tail === 'mm' || tail === 'million') value *= 1e6;
    if (tail === 'b' || tail === 'bn' || tail === 'billion') value *= 1e9;
    const unit = m[1] || /^\s*(dollars?|bucks|USD)\b/i.test(next) ? '$' : tail === '%' || tail === 'percent' ? '%' : tail === 'x' || /^(twice|double|triple)/.test(word ?? '') ? 'x' : '';
    const before = text.slice(Math.max(0, m.index - 28), m.index);
    const mod = m[4] === '+' || /plus$/i.test(m[4] ?? '') || /^\s+or (more|above|greater)\b/i.test(next) || (OVER.test(before) && !(/\bover (the )?$/i.test(before) && SPAN.test(next))) ? 'over' : m[4] || ABOUT.test(before) ? 'about' : UNDER.test(before) ? 'under' : '';
    out.push({ value, unit, mod, raw: m[0].trim() }); where.push(m.index);
  }
  // "From 40 to 85 percent": both are percentages.
  for (const m of text.matchAll(/(\d[\d,.]*) (?:to|and) (?:about |around |roughly |nearly |almost |over )?(\d[\d,.]*)\s?(?:%|percent)/gi)) {
    const x = out.find((n, i) => n.unit === '' && n.raw === m[1] && where[i]! >= m.index);
    if (x) x.unit = '%';
  }
  // "10 to 50 people" is one loose amount, not two exact ones.
  for (const m of text.matchAll(/(?<!from )(?<![\d.,])(\d[\d,.]*)\s?(?:to|-|–|or)\s?(\d[\d,.]*)/gi)) {
    if (/\bfrom\s+[$€£]?$/i.test(text.slice(0, m.index))) continue;
    const a = Number(m[1]!.replace(/,/g, '')), b = Number(m[2]!.replace(/[,.]$/g, '').replace(/,/g, ''));
    const near = (v: number): Num | undefined => out.find((n, i) => n.value === v && where[i]! >= m.index && where[i]! <= m.index + m[0].length) ?? out.find((n) => n.value === v);
    const x = near(a), y = near(b);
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
  more: /\b(higher|rose|risen|increas\w+|rais(ed|ing|es)|elevat\w+|grew|grow(ing|th)|doubl\w+|tripl\w+|expan[ds]\w*|boost\w*|maximi[sz]\w+)\b/i,
  better: /\b(improv\w+|enhanc\w+|better|beat|optimi[sz]\w+|streamlin\w+|strengthen\w*|refin\w+)\b/i,
  gone: /\b(eliminat\w+|prevent\w*|remov\w+|avoid\w*)\b/i,
  prize: /\b(won|win(ner|ning)|plac(e|ing)|award\w*|finalist|first[- ]place|top \d|placed|ranked|honou?r\w*|selected|recogni[sz]\w+)\b/i,
  shipped: /\b(ship(ped|ping|s)?|deploy\w*|production|released?|launch\w*|went live|live)\b/i,
  adopted: /\b(adopt\w*|used by|relied on|in use|rolled out)\b/i,
};
/** A result may be put another way, but only by one that means no more. */
const ALLOWS: Record<string, string[]> = { less: ['saved', 'faster', 'gone'], saved: ['less', 'faster'], faster: ['saved', 'less'], better: ['faster', 'less', 'saved', 'more', 'gone'], adopted: [], more: [], gone: [], prize: [], shipped: [] };
const LEAD = /(?<!-)\b(led(?! (?:to|with|by|off|a \w+ \w+ to)\b)|lead(ing)?|manag(ed|ing)|direct(ed|ing)|head(ed|ing) up|headed|supervis(ed|ing)|found(ed|ing)|co-?founded|own(ed|ing|ership)|overs(aw|eeing)|mentor(ed|ing)|architect(ed|ing)?|engineered|design(ed|ing)|invent(ed|ing)|pioneer(ed|ing)|initiat(ed|ing)|establish(ed|ing)|coordinat(ed|ing)|sole(ly)?|single-handedly|independently|expert|senior|principal)\b/gi;
const HELPING = /^(?:[^:.]{2,48}:\s+)?(helped|help|assisted|assist|aided|supported|support|contributed|contribute|participated|participate|collaborated|collaborate|involved|took part|worked (with|on|alongside)|work (with|on))\b/i;
const LIMITS: [string, RegExp][] = [
  ['basic', /\b(basic|simple|introductory|beginner|rudimentary)\b/i], ['prototype', /\b(prototypes?|prototyped|prototyping|proof[- ]of[- ]concept|mock-?ups?|demo|draft|beta|mvp)\b/i],
  ['simulated', /\b(simulat\w+|modell?ed|in theory|theoretical\w*)\b/i], ['part', /\b(part of|partial(ly)?|portions? of|some of|half of)\b/i],
  ['tried', /\b(tried|attempted|planned|proposed|started|began|almost finished|unfinished|in progress|ongoing)\b/i], ['class', /\b(class|course|coursework|homework|assignment|school project|hackathon|capstone)\b/i],
];
/** In an answer people ramble, so a word only counts there when it clearly holds the work back: "I tried to", "not finished". */
const SAID: Record<string, RegExp> = {
  basic: /\b(just|only|very|pretty|really) (a )?(basic|simple)\b/i, part: /\bonly (did )?(part|some|half)\b/i, class: /\b(class|school|homework) (project|assignment)\b|\bfor (a|my|the|our) (\w+ )?(class|course)\b/i,
  prototype: /\b(prototype\w*|proof of concept|mock-?up|just a (demo|draft|beta))\b/i,
  tried: /\b(tried to|attempted|almost (finished|done)|unfinished|(not|never|isn[’']t|wasn[’']t|didn[’']t) (quite )?(finish|finished|done|launch|launched)|still in progress|planning to)\b/i,
};
const TEAM = /\b(team(mates?)?|partners?|group|we|our|together|jointly|alongside|with (two|three|four|five|\d+) (others?|students?|people|engineers?)|co-?(designed|led|wrote|built|developed|authored|organized|created))\b/i;
const FREQ = /\b(daily|weekly|monthly|nightly|every (day|week|month|night|shift)|each (day|week|month)|24\/7|real[- ]time|company[- ]wide|campus[- ]wide|nation(al|wide)|global(ly)?|enterprise|scalable|at scale|production[- ]grade|end[- ]to[- ]end|full[- ]stack)\b/gi;

/** "Each day" and "daily" are the same thing. */
const same = (text: string): string => text.toLowerCase().replace(/\bday[- ]to[- ]day\b/g, 'daily').replace(/\b(?:every|each|per|a)\s+(single\s+)?(day|week|month|night)s?\b/g, (_, __, w: string) => (w === 'day' ? 'daily' : `${w}ly`));

/** A name put right: "Elastic Search" is Elasticsearch, and "Tests Rail" is TestRail. One letter may differ in a long one. */
function respelled(name: string, source: string): boolean {
  const n = name.toLowerCase().replace(/[^\p{L}\d]/gu, ''), all = source.toLowerCase().replace(/[^\p{L}\d]/gu, '');
  if (n.length < 6) return false;
  return all.includes(n) || [...n].some((_, i) => i > 0 && new RegExp(`${n.slice(0, i)}(\\p{L}?${n.slice(i)}|\\p{L}${n.slice(i + 1)})`, 'u').test(all));
}

/** "UX" for "u/x", "DSU" for Delaware State University, and "Handbooks/Aircraft" when both halves are there. */
function spelledOut(name: string, source: string): boolean {
  const words = source.split(/[^\p{L}\d]+/u).filter(Boolean), low = ` ${words.join(' ').toLowerCase()} `;
  // "QA" for "quality assurance", "R&D" for "research and development", "P&L" for "PNL": words side by side.
  if (/^\p{Lu}{1,3}&?\p{Lu}{1,3}$/u.test(name) && initials(source).has(name.replace(/&/, ''))) return true;
  if (/^\p{Lu}&\p{Lu}$/u.test(name) && [name.replace(/&/, 'N'), name.replace(/&/, 'A')].some((f) => initials(source).has(f) || low.includes(` ${f.toLowerCase()} `))) return true;
  if (name.includes('/')) return name.split('/').every((p) => low.includes(` ${p.toLowerCase()} `) || low.includes(` ${p.toLowerCase().replace(/s$/, '')} `));
  return /^\p{Lu}{2,5}$/u.test(name) && (low.includes(` ${[...name.toLowerCase()].join(' ')} `) || (name.length > 2 && words.filter((w) => /^\p{Lu}/u.test(w)).map((w) => w[0]).join('').includes(name)));
}

/** The letters each run of two to five words side by side starts with ("and", "of" and "&" skipped): "Human Resources" gives "HR". */
function initials(source: string): Set<string> {
  const out = new Set<string>(), words = source.split(/[^\p{L}\d&]+/u).filter((w) => w && !/^(and|of|&|the|for)$/i.test(w));
  for (let i = 0; i < words.length; i++) { let s = ''; for (let j = i; j < Math.min(words.length, i + 5); j++) { s += words[j]![0]!.toUpperCase(); if (s.length > 1) out.add(s); } }
  return out;
}
/** "West Virginia" for "WV", "motor control center" for "MCC": the words around a name start with the letters of a short form the facts use. */
function expands(name: string, now: string, source: string): boolean {
  const short = new Set([...source.matchAll(/\b(\p{Lu}{2,5})s?\b/gu)].map((m) => m[1]!));
  if (!short.size) return false;
  const words = now.split(/[^\p{L}\d&'’-]+/u).filter(Boolean).map((w) => w.replace(/[’']s$/, '')), at = words.findIndex((w) => w.toLowerCase() === name.split(/\s+/)[0]!.toLowerCase()), size = name.split(/\s+/).length;
  if (at < 0) return false;
  for (let i = Math.max(0, at - 4); i <= at; i++) for (let j = at + size - 1; j < Math.min(words.length, i + 6); j++) {
    const run = words.slice(i, j + 1).filter((w) => !/^(and|of|&|the|for)$/i.test(w));
    if (run.length > 1 && short.has(run.map((w) => w[0]!.toUpperCase()).join(''))) return true;
  }
  return false;
}
const MONEY = /\b(revenue|sales|costs?|sav(ed|ings?)|budgets?|profits?|income|spend(ing)?|funding|USD|dollars?|deals?|contracts?)\b/i;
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
  // "Over 50 years" is read as a stretch of time, but it still says more than 50.
  const loose = numbers(source.replace(/\bover\b/gi, 'more than'));
  // "From four team members to eight" is a doubling, whatever word says it.
  const steps = [...source.matchAll(/\bfrom\b([^.;]{1,40}?)\bto\b([^.;]{1,30})/gi)].flatMap((m) => { const a = numbers(m[1]!)[0], b = numbers(m[2]!)[0]; return a && b && a.value > 0 && b.value > 0 ? [b.value / a.value, a.value / b.value] : []; });
  const all = /\b(all|every|always|fully|entire(ly)?|complete(ly)?)\b/i;
  for (const n of numbers(now)) {
    const twins = known.filter((k) => k.value === n.value && (k.unit === n.unit || (n.unit === '' && k.unit === 'x') || (n.unit === 'x' && k.unit === '') || (n.unit === '$' && k.unit === '' && MONEY.test(source))));
    if (!twins.length && n.unit === 'x' && steps.some((r) => Math.abs(r - n.value) < 0.01)) continue;
    if (!twins.length && n.value === 100 && n.unit === '%' && all.test(source)) continue;
    // "One last copy" is hardly a figure. The second look reads it.
    if (!twins.length) { if (n.raw.toLowerCase() !== 'one') add('number', n.raw); continue; }
    // "About 40" may not harden into "40", and "40" may not swell into "over 40".
    if (twins.every((k) => k.mod === 'about') && n.mod !== 'about') add('limit', `about ${n.raw}`);
    else if (n.mod === 'over' && !twins.some((k) => k.mod === 'over') && !loose.some((k) => k.value === n.value && k.mod === 'over')) add('number', `over ${n.raw}`);
    else if (n.mod !== 'under' && twins.every((k) => k.mod === 'under')) add('limit', `under ${n.raw}`);
    if (twins.every((k) => k.range !== undefined) && !numbers(now).some((o) => twins.some((k) => k.range === o.value))) add('limit', `${n.raw} is one end of a range`);
  }
  const kept = numbers(now);
  // A figure in a line of sales talk may give way to real ones the person gave.
  const swapped = HYPE.test(original) && answers.some((f) => numbers(f.text).some((n) => kept.some((k) => k.value === n.value)));
  // "$1 million (1,000.000.00)" says the figure twice; one is enough.
  const twice = [...original.matchAll(/\d[\d,. ]*\s?(?:million|billion|thousand|[kmb]n?\b|%)?\s*\(([^)]*\d[^)]*)\)/gi)].flatMap((m) => numbers(m[1]!).map((n) => n.raw));
  if (!swapped) for (const n of numbers(original)) {
    if (kept.some((k) => k.value === n.value) || twice.includes(n.raw)) continue;
    // "2012–2014" still says 2013, and "all" still says 100%.
    if (kept.some((k) => k.range !== undefined && Math.min(k.value, k.range) < n.value && n.value < Math.max(k.value, k.range))) continue;
    if (n.value === 100 && n.unit === '%' && all.test(now)) continue;
    add('lost', n.raw);
  }

  const mine = withMeant(findSkills(source).map((s) => s.name)), used = findSkills(now).map((s) => s.name);
  const roots = new Set(source.split(/[^\p{L}\d+#’'-]+/u).map(stem));
  // "Soldered" says soldering.
  for (const s of used) if (!mine.has(s) && !respelled(s, source) && !(/^\p{Ll}+$/u.test(s) && roots.has(stem(s))) && !expands(s, now, source)) add('tool', s);
  for (const s of findSkills(original)) if (!used.includes(s.name) && !covered(s.name, used) && !wordsOf(s.name).every((w) => wordsOf(now).some((m) => nearly(stem(m), stem(w)) || m.toLowerCase() === w.toLowerCase()))) add('lost', s.name);

  const flat = ` ${`${source} ${context}`.toLowerCase().replace(/[^\p{L}\d+#]+/gu, ' ')} `;
  const tokens = now.split(/\s+/), tight = flat.replace(/ /g, '');
  tokens.forEach((t, i) => {
    const core = t.replace(/^[^\p{L}\d]+|[^\p{L}\d+#]+$/gu, '').replace(/[’']s$/, '');
    const start = i === 0 || /[.:!?]$/.test(tokens[i - 1]!);
    if (!/^\p{Lu}/u.test(core) || (start && !/^\p{Lu}{2,}/u.test(core) && !/\p{Ll}\p{Lu}/u.test(core)) || /^I([’'](m|d|ve|ll))?$/.test(core)) return;
    // "ChatGPT-drafted" names ChatGPT. What was drafted is for the second look.
    const lead = /^(\p{Lu}[\p{L}\d]+)-\p{Ll}+(ed|en|based|built|made|run)$/u.exec(core)?.[1];
    if (lead && flat.includes(` ${lead.toLowerCase()} `)) return;
    const parts = core.toLowerCase().replace(/[^\p{L}\d+#]+/gu, ' ').trim();
    // "Wi-Fi" for "wifi", "HR" for "hr".
    if ((parts.length > 3 && tight.includes(parts.replace(/ /g, ''))) || flat.includes(` ${parts.replace(/ /g, '')} `)) return;
    const tools = findSkills(core);
    if (tools.length && tools.every((s) => mine.has(s.name))) return;
    if (!flat.includes(` ${parts} `) && !flat.includes(` ${parts.replace(/s$/, '')} `) && !flat.includes(` ${parts}s `) && !respelled(core, source) && !spelledOut(core, source) && !expands(core, now, source)) add('name', core);
  });

  const stems = new Set(source.split(/[^\p{L}\d+#’'-]+/u).map(stem));
  const plainly = now.replace(/\b(trac\w+|track\w+|narrow\w+)\b([^.]{0,60}?) down to\b/gi, '$1$2');
  const said = Object.keys(RESULTS).filter((k) => RESULTS[k]!.test(source));
  // Two states side by side are a change, whatever words the person used. The second check reads which way it went.
  if (/\bfrom\b[^.]{1,40}\bto\b/i.test(source) || (/\b(before|used to|previously|originally|was|were)\b/i.test(source) && /\b(after|now|then|instead|since)\b/i.test(source) && numbers(source).length > 1)) said.push('less', 'more', 'faster', 'better');
  if (/\b(went with|went for|picked|took|chose|us(e|es|ed|ing)|still (in )?us\w+|run(s|ning)? on|goes? (by|off|after))\b/i.test(answers.map((f) => f.text).join(' . '))) said.push('adopted');
  if (/\b(dropped|fell|fallen|went down|(is|are|was|were|came|costs?|times?|errors?) down|down (by )?(about |around )?[$\d])/i.test(source)) said.push('less');
  if (/\b(went up|(is|are|was|were) up|up (by )?(about |around )?[$\d])/i.test(source)) said.push('more');
  if (/\b(went out|out to|rolled out|put (it )?(up|live)|launch\w*|releas\w*|in the app store|went live)\b/i.test(source)) said.push('shipped');
  if (/\b(no (more|longer)|so no \w+|stopped|avoid\w*|don[’']t have to|didn[’']t have to|without|instead of|got rid of|gone|threw|thrown|tossed|dropped|discard\w*|took (it |them )?(out|off)|pulled|scrapped)\b/i.test(source)) said.push('gone', 'less');
  if (/\b(below|under|quicker|(seconds|minutes|hours|days),? (not|instead of|rather than|and not) (minutes|hours|days|weeks)|not (hours|days|weeks))\b/i.test(source)) said.push('less', 'faster');
  if (/\b(1st|2nd|3rd|\d+th|first|second|third)( place)? (out )?of\b|\bcame (in )?(first|second|third|1st|2nd|3rd)\b/i.test(source)) said.push('prize');
  for (const [k, re] of Object.entries(RESULTS)) {
    const hit = re.exec(plainly);
    if (hit && !stems.has(stem(hit[0])) && !said.includes(k) && !ALLOWS[k]!.some((o) => said.includes(o))) add('result', hit[0]);
  }
  // "Deploys were mine", "I did it all by myself": owned. "Supervised" or "ran" a group: led it.
  // Being responsible for something is owning, managing and overseeing it, though not leading people.
  const held = /\b(responsib(le|ility|ilities)|oversight|accountable|organi[sz]ed|coordinated|ran|administered|handled)\b/i.test(source), solo = /\b(solely|alone|by myself|single-handedly|independently)\b/i.test(source);
  const theirs = /\b(mine|all me|on me|by myself|on my own|solo|alone|my (job|call|responsibility|thing)|in charge)\b/i.test(source), ran = /\b(supervis\w+|in charge|(ran|run|running) (the|a|an|my|our) (\w+ )?(team|group|crew|cabin|club|shift|section|squad))\b/i.test(source);
  // "Provided the leadership", "in charge of", "managed a team of twelve": led it.
  const boss = /\b(leadership|in charge|in command|head of|sole|manag(ed|ing|er) (a |an |the |my |our )?([\w-]+ ){0,2}(team|group|staff|crew|department|unit|associates|employees|people)|supervis\w+)\b/i.test(source);
  // Running a session is leading it: "performed orientation" is "led orientations".
  const event = (at: number): boolean => { const what = /^\s+(?:[\w-]+\s+){0,4}?(orientations?|sessions?|trainings?|workshops?|meetings?|classes|tours?|seminars?|webinars?|stand-ups?)\b/i.exec(now.slice(at))?.[1]; return Boolean(what && stems.has(stem(what)) && /\b(conduct\w*|perform\w*|ran|run|held|hold|gave|give|facilitat\w*|host\w*|taught|deliver\w*)\b/i.test(source)); };
  for (const m of now.matchAll(LEAD)) if (!(boss && /^(led|lead|head|direct)/i.test(m[0])) && !(/^led$/i.test(m[0]) && event(m.index + m[0].length)) && !(theirs && /^own/i.test(m[0])) && !(held && /^(own|manag|overs)/i.test(m[0])) && !(solo && /^(sole|single|indep)/i.test(m[0])) && !(ran && /^(led|lead)/i.test(m[0])) && !stems.has(stem(m[0])) && !stems.has(stem(m[0].replace(/^led$/i, 'lead'))) && !(/^lead|^led/i.test(m[0]) && /\b(led|lead|leader|captain|head)\b/i.test(source))) add('lead', m[0]);
  const often = same(source);
  for (const m of now.matchAll(FREQ)) if (!often.includes(same(m[0]))) add('claim', m[0]);

  // Finding the cause is not fixing it.
  const mended = /\b(fixed|resolved|solved|corrected|repaired|remedied)\b/i.exec(now);
  if (mended && /\b(figured out|found|noticed|spotted|caught|flagged|realized|traced|tracked down|reported|told|raised)\b/i.test(source) && !/\b(fix\w*|resolv\w*|solv\w*|correct\w*|repair\w*|replac\w*|re(wrote|did|made|built|designed|worked|soldered|printed|placed|routed)|chang\w*|swap\w*|switch\w*|adjust\w*|add(ed|ing|s)?|patch\w*|updat\w*|mov(ed|ing)|cut|put|made|built|wrote|thicken\w*|tighten\w*|clean\w*|sorted|works?|working|stopped|instead|so (i|we))\b/i.test(source)) add('claim', mended[0]);

  const ownAnswer = answers.some((f) => f.topic === 'own' || f.topic === 'what');
  if (HELPING.test(original) && !HELPING.test(now) && !/\bco-?\p{L}+/iu.test(now) && !ownAnswer) add('limit', HELPING.exec(original)![1]!);
  if (TEAM.test(original) && !TEAM.test(now) && !ownAnswer) add('limit', TEAM.exec(original)![0]);
  for (const [name, re] of LIMITS) if (re.test(source) && !(name === 'class' && (/\bprojects?\b/i.test(now) || re.test(context))) && !re.test(now)) { const hit = re.exec(original) ?? answers.filter((f) => uses(now, f)).map((f) => (SAID[name] ?? re).exec(f.text)).find(Boolean); if (hit) add('limit', hit[0]); }

  const hype = HYPE.exec(now);
  if (hype && !original.toLowerCase().split(/[^a-z]+/).some((w) => w && stem(w) === stem(hype[0])) && !original.toLowerCase().includes(hype[0].toLowerCase())) add('hype', hype[0]);
  if (/—/.test(now) && !/—/.test(original)) add('hype', '—');
  const fresh = newWords(now, source);
  const content = tokens.map(stem).filter((s) => s.length > 2 && !PLAIN.has(s)).length;
  if (fresh.length > Math.max(3, content * 0.34)) add('drift', fresh.join(', '));
  return issues;
}

/**
 * Faults the rules can't be sure of: many new words can still say the same thing, "natural language processing" can go
 * once the line says what it did with language, and a tool can go when the resume names it elsewhere.
 * These go to the second look, which has to find the line both true and better.
 */
export const unsure = (issues: readonly Issue[], elsewhere: readonly string[]): boolean => issues.length > 0 && issues.every((i) =>
  i.kind === 'drift' || (i.kind === 'lost' && !/^\d|^[$€£]/.test(i.what) && (/^\p{Ll}[\p{Ll} ]+$/u.test(i.what) || elsewhere.some((t) => findSkills(t).some((s) => s.name === i.what)))));

const telling = (t: string): Set<string> => new Set(t.split(/[^\p{L}\d+#]+/u).map(stem).filter((s) => (s.length > 3 || /\d/.test(s)) && !PLAIN.has(s)));
/** How much of the shorter one's substance the other also tells, from 0 to 1. */
export function alike(a: string, b: string): number {
  const x = telling(a), y = telling(b), small = Math.min(x.size, y.size);
  return small ? [...x].filter((s) => y.has(s)).length / small : 0;
}
/** How many figures and tools of the old lines are in none of the new ones. A tool the skills list names isn't lost. */
export function missing(before: readonly string[], after: readonly string[], lists: readonly string[]): number {
  const now = after.join(' . '), has = numbers(now), used = findSkills(now).map((s) => s.name), listed = new Set(lists.flatMap((l) => findSkills(l).map((s) => s.name)));
  const old = before.join(' . ');
  return numbers(old).filter((n) => !has.some((k) => k.value === n.value)).length + findSkills(old).filter((s) => !used.includes(s.name) && !covered(s.name, used) && !listed.has(s.name)).length;
}

/** Limits the old lines had, such as "with a team", that no line has any more. */
export function unsaid(before: readonly string[], after: readonly string[]): number {
  const old = before.join(' . '), now = after.join(' . ');
  return [TEAM, ...LIMITS.filter(([k]) => k === 'class' || k === 'prototype').map(([, re]) => re)].filter((re) => re.test(old) && !re.test(now)).length;
}
/** "Class project" or "with a team" has to be said once in a job, not on every line of it. The second look watches for a line that needs it. */
export const saidOnce = (i: Issue): boolean => i.kind === 'limit' && (TEAM.test(i.what) || /^(class|course\w*|homework|assignment|school project|capstone|prototyp\w*|demo|draft|simulat\w*|modell?ed)\b/i.test(i.what));

/** Whether wording draws on an answer: it shares a number or an uncommon word with it. */
export function uses(words: string, fact: Fact): boolean {
  const mine = new Set(words.split(/[^\p{L}\d+#]+/u).map(stem));
  return fact.text.split(/[^\p{L}\d+#]+/u).map(stem).some((s) => (s.length > 3 || /\d/.test(s)) && !PLAIN.has(s) && mine.has(s));
}

const VAGUE = /^(made|took|did|got|had|went|put|was|were|handled|worked|helped|used)\b/i, OUTCOME = /^(cut|saved|reduced|raised|increased|doubled|halved|shortened|lowered|ended|placed|won)\b/i;
/**
 * Which of several true wordings tells the most, the fastest. Lower is better. Every wording scored here has already
 * passed the honesty check, so carrying more of what the person said is only ever a gain.
 */
export function craft(words: string, original: string, facts: readonly Fact[]): number {
  const said = facts.map((f) => f.text).join(' . '), known = new Set(numbers(`${original} . ${said}`).map((n) => n.value));
  const kept = new Set(numbers(words).map((n) => n.value).filter((v) => known.has(v))).size;
  let cost = -Math.min(kept, 5);
  const told = Object.values(RESULTS).some((re) => re.test(said)) || /\b(still|now|instead|ended|most (viewed|used|read))\b/i.test(said);
  if (told && !Object.values(RESULTS).some((re) => re.test(words)) && !/\b(still|now|instead|ended|most (viewed|used|read)|so that|which)\b/i.test(words)) cost += 1.5;
  const start = words.replace(/^[^:.]{2,40}:\s+/, '');
  if (VAGUE.test(start)) cost += 1.5;
  // A result up front works for one clean before and after. With anything else to tell, the work comes first.
  if (OUTCOME.test(start) && (!/\bfrom\b.{1,40}\bto\b/i.test(words) || /, (which|and|after)\b/.test(words))) cost += 1.4;
  // Told out of order, or with too many turns, it has to be read twice.
  if (/^(\p{L}+ ){1,5}(stopped|started|was|were|are|is|got|went|fell|rose|had|now)\b/iu.test(start)) cost += 2;
  cost += Math.max(0, (words.match(/\b(after|when|while|which|as|before|because|since|so|once|until)\b/gi) ?? []).length - 2);
  // Among wordings with the same facts, the shorter one wins.
  const long = words.split(/\s+/).length;
  cost += Math.max(0, long - 14) * 0.05 + Math.max(0, long - 28) * 0.1;
  // "A Google Maps API prototype matching …" makes people read twice.
  if (findSkills(words).some((s) => s.name.includes(' ') && new RegExp(`${s.name.replace(/[^\w ]/g, '.')} \\p{Ll}{4,}`, 'u').test(words))) cost += 0.7;
  return cost;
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
/** Cleans up a paragraph: one kind of space, curly apostrophes, no long dashes or leftover markdown. */
export const tidyText = (text: string): string => text.replace(/[\u00a0\s]+/g, ' ').replace(/\*\*|__|`/g, '').replace(/\s*—\s*/g, ', ').replace(/(\p{L})'(\p{L})/gu, '$1’$2').trim();
/** American spelling, for American jobs, unless the person writes the British way. */
const US: [RegExp, string][] = [[/\blabell(ed|ing)\b/gi, 'label$1'], [/\bmodell(ed|ing)\b/gi, 'model$1'], [/\btrialled\b/gi, 'tried'], [/\bcancell(ed|ing)\b/gi, 'cancel$1'], [/\btravell(ed|ing)\b/gi, 'travel$1'], [/\bprogramme(s?)\b/gi, 'program$1'], [/\b(organ|optim|summar|real|priorit|custom|standard|visual)is(e|ed|es|ing)\b/gi, '$1iz$2'], [/\banalys(e|ed|ing)\b/gi, 'analyz$1'], [/\bcolour/gi, 'color'], [/\bbehaviour/gi, 'behavior'], [/\bcentre\b/gi, 'center']];
export function tidy(raw: string, original: string): string {
  const words = US.some(([from]) => original.search(from) >= 0) ? raw : US.reduce((t, [from, to]) => t.replace(from, (m, ...g) => { const w = to.replace(/\$(\d)/g, (_, n: string) => String(g[Number(n) - 1] ?? '')); return /^\p{Lu}/u.test(m) ? w.charAt(0).toUpperCase() + w.slice(1) : w; }), raw);
  let out = words.replace(/[\u00a0\s]+/g, ' ').replace(/\*\*|__|`/g, '').trim();
  if (!/—/.test(original)) out = out.replace(/\s*—\s*/g, ', ');
  out = /[’]/.test(original) || !/'/.test(original) ? out.replace(/(\p{L})'(\p{L})/gu, '$1’$2') : out.replace(/’/g, "'");
  const stop = /[.]$/.test(original.trim());
  out = stop ? (/[.!?]$/.test(out) ? out : `${out}.`) : out.replace(/\.$/, '');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** Words that tell a reader nothing on a resume, so a rewrite may drop them without a reason. */
const EMPTY = new Set('responsible responsibility responsibilities duties duty various several successfully effectively efficiently successful effective efficient different multiple numerous diverse etc order basis well able ability include including included such well-known necessary needed required relevant related appropriate overall general generally process processes activity activities task tasks work worked working role job provide provided providing perform performed performing conduct conducted conducting utilize utilized utilizing gained gaining acquired experience conjunction aspects ensure ensured ensuring'.split(' ').map(stem));
const wordsOf = (t: string): string[] => t.split(/[^\p{L}\d+#’']+/u).filter(Boolean);
/** Whether one word of a pair is another form of the other: "operation" and "operating", "led" and "leading". */
const nearly = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && a.slice(0, 4) === b.slice(0, 4)) || SAME.some((g) => g.has(a) && g.has(b));
/**
 * Stretches of the old line that the new one says nothing of. A few words put another way are just rewording; five in
 * a row with no trace are a detail gone.
 */
export function gaps(now: string, old: string, least = 5): string[] {
  const mine = wordsOf(now).map(stem), tight = now.toLowerCase().replace(/[^\p{L}\d]/gu, ''), out: string[] = []; let run: string[] = [];
  const end = (): void => { if (run.length >= least) out.push(run.join(' ')); run = []; };
  for (const w of wordsOf(old)) {
    const s = stem(w); if (s.length < 3 || PLAIN.has(w.toLowerCase()) || EMPTY.has(s)) continue;
    // "Hyper growth" is still there in "hypergrowth".
    if (tight.includes(s) || mine.some((m) => nearly(m, s))) end(); else run.push(w);
  }
  end(); return out;
}
