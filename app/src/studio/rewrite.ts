/**
 * Claude rewrites the whole resume in one call. It is good at wording, so its wording is what the page gets. Code then
 * reads every line against the old one and what the person told us, and puts the old line back when a detail went
 * missing or something appeared that nobody said.
 */
import { isDeed, keepPast } from './judge';
import { BREAK } from './split';
import { check, gaps, newWords, tidy, type Fact } from './verify';

/** The same thing written two ways reads the same: "$ 120 000" and "$120,000", "4th quarter" and "Q4", "#WEB" and "WEB". */
const level = (t: string): string => t.replace(/#(?=\p{L})/gu, '').replace(/([$€£])\s+(?=\d)/g, '$1').replace(/(\d), (?=\d{3}\b)/g, '$1,').replace(/(,\d{3}) (?=\d{3}\b)/g, '$1,').replace(/\b\d{1,3}(?: \d{3})+\b/g, (n) => n.replace(/ /g, '')).replace(/%(?=\p{L})/gu, '% ').replace(/(\d) percentage points?/gi, '$1% points')
  .replace(/%\s?pts?\b\.?/gi, '% points').replace(/(\d) points?\b/gi, '$1% points').replace(/\bAB[- ]?(?=test)/g, 'A/B ').replace(/\b3rd[- ]part(?=y|ies)/gi, 'third-part')
  .replace(/\b(one|two|three)[- ](third|quarter|half)s?\b/gi, (_, a: string, b: string) => `${WORD[a.toLowerCase()]!}/${b.toLowerCase() === 'third' ? 3 : b.toLowerCase() === 'half' ? 2 : 4}`)
  .replace(/\b(two|three|four|five|six|seven|eight|nine|ten|\d+(?:\.\d+)?)(?:[- ]?fold| times)\b/gi, (_, n: string) => `${WORD[n.toLowerCase()] ?? n}x`)
  .replace(/\b([1-4])(?:st|nd|rd|th) quarter\b/gi, 'Q$1').replace(/\b(company|campus|nation|world)[- ]?wide\b/gi, '$1-wide').replace(/\b(?:in|over|during) the course of\b/gi, 'over');

const WORD: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };

const ROLE = /\b(led|managed|headed|directed|founded|supervised|owned)\b(?! (?:to|by)\b)/i;
/**
 * The real harm a new wording can do to a line: a figure, tool or name nobody gave, one that went missing, a bigger
 * role, or a whole detail gone. Nothing means it may be used. It stops there on purpose. Told to stay truthful, Claude
 * rarely strays, and finer checks on 192 real bullets were wrong about 20 times for every fault they found.
 */
export function faults(raw: string, was: string, told: readonly Fact[], place = ''): string[] {
  if (!raw.trim() || raw.includes(BREAK)) return ['empty'];
  // "Cut costs by [amount]": a blank for them to fill in.
  if (/\[[^\]]*\]|\bX+%/.test(raw) && !/\[/.test(was)) return ['blank'];
  const words = level(raw), old = level(was), facts = told.map((f) => ({ ...f, text: level(f.text) }));
  const issues = check(words, old, facts, place).filter((i) => ['number', 'tool', 'name', 'lost'].includes(i.kind) || (i.kind === 'lead' && ROLE.test(i.what)) || (i.kind === 'limit' && /^(help|assist|about|under|\d)/i.test(i.what)));
  const known = [old, ...facts.map((f) => f.text)].join(' . ');
  return [...issues.map((i) => `${i.kind}: ${i.what}`), ...gaps(words, old).map((g) => `lost: ${g}`), ...harm(words, old, known)];
}

/** What they want from a job, not what they did: "A chance to work with …", "Repetitive tasks that do not challenge me". */
const WISH = /\b(opportunit(y|ies) to|a chance to|(environment|place|role|team|company|culture) that (allows|encourages|lets|supports|values)|seeking|looking (for|to)|i want|i'd like|would like|hope to|eager to|(do|does) not challenge me|further my|allows me|encourages me|to be (adequately )?(compensated|paid))\b/i;
const BOSSED = /\b(led|managed|supervised|directed|headed|oversaw)\b(?: [\w-]+){0,4} (team|staff|group|crew|department|employees|people|engineers|developers|associates|members)\b/i;
const STILL_BOSS = /\b(led|lead(ing|s)?|manag\w*|supervis\w*|direct(ed|ing|s)?|head(ed|ing)?|overs(aw|ee\w*)|ran|run(ning)?|mentor\w*|captain\w*|in charge)\b/i;
const ME = /\b(I|I[’']ve|I[’']d|my|me|myself)\b/;
/**
 * Harm the line-by-line comparison can't see, found in 1,686 saved rewrites (Dec 29 audit): a wish turned into a deed,
 * a team someone ran that is no longer theirs, and "I" or "my" put into a line that had none.
 */
function harm(now: string, old: string, known: string): string[] {
  const out: string[] = [];
  const deed = /^(?:[^:]{2,48}:\s+)?\p{L}+ed\b/u.test(now) || isDeed(now);
  // Only when nothing in the old words was done: "I was looking for a fix, so I wrote a script" is a deed.
  const done = /\b\p{L}{3,}ed\b|\b(was|were|did|made|built|wrote|ran|led|got|took|went|found|won|grew|taught|sold|set up)\b/iu.test(old.replace(new RegExp(WISH.source, 'gi'), '').replace(/\b(advanced|experienced|related|based|skilled|detailed|interested|motivated|dedicated|talented|varied|need(ed)?)\b/gi, ''));
  if (WISH.test(old) && !WISH.test(now) && deed && !done) out.push('claim: a wish written as something done');
  if (BOSSED.test(old) && !STILL_BOSS.test(now)) out.push(`lost: ${BOSSED.exec(old)![0]}`);
  if (ME.test(now) && !ME.test(known)) out.push(`person: ${ME.exec(now)![0]}`);
  return out;
}

const LABEL = /^(\p{Lu}[^:.]{2,48}?)\s?:\s+(?=\p{Lu})/u;
/** Straightened, and with the label it began with ("Payments API:") back in front if its words were dropped. */
export function neat(raw: string, old: string): string {
  const words = tidy(raw, old), label = LABEL.exec(old)?.[1];
  // "Responsibilities include:" isn't a name for anything.
  if (!words || !label || isDeed(label) || label.split(/\s+/).length > 5 || /\b(responsib\w+|duties|tasks|includ\w+)\b/i.test(label)) return words;
  return gaps(words, `${label} ${label}`, 1).length ? `${label}: ${words}` : words;
}

/**
 * A line kept as it was still gets the small fixes any careful reader would make, which
 * change no fact: a capital to start, "2x" for "x2", a bracket closed, one space between
 * words. Plain Claude makes these in passing; a line the check put back would keep them.
 */
export function touchUp(text: string): string {
  let out = text.replace(/[ \t\u00a0]{2,}/g, ' ').replace(/\s+([,.;:])/g, '$1').trim();
  out = out.replace(/(^|[\s(])x(\d+(?:\.\d+)?)\b/g, '$1$2x');
  const open = (out.match(/\(/g) ?? []).length - (out.match(/\)/g) ?? []).length;
  if (open === 1) out = /[.]$/.test(out) ? `${out.slice(0, -1)}).` : `${out})`;
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

export interface Line { id: string; text: string; /** What they told us about this very line. */ told: readonly Fact[]; place?: string }
export interface Kept { words: string; /** Why Claude's wording was turned down, if it was. */ stopped?: { words: string; why: string[] } }
/** The wording each line ends up with. Lines come in the order they stand on the page. */
export function keep(lines: readonly Line[], reply: ReadonlyMap<string, string>): Map<string, Kept> {
  const out = new Map<string, Kept>(), said = lines.map((l) => ownless(neat(reply.get(l.id) ?? '', l.text), l.text)), tense = said.map((t, i) => (t ? keepPast(t, lines[i]!.text) : t));
  lines.forEach((l, i) => {
    const words = tense[i] ?? said[i]!; if (words === l.text || !words.trim()) { out.set(l.id, { words: touchUp(l.text) }); return; }
    // A line that came back empty went into its neighbour, so neither may stand.
    const merged = [i - 1, i + 1].some((n) => lines[n] && lines[n].place === l.place && !said[n]!.trim()), why = faults(words, l.text, l.told, l.place);
    if (tense[i] === null) why.push('tense');
    if (merged && why.length === 0 && gained(words, l, [lines[i - 1], lines[i + 1]])) why.push('merged');
    out.set(l.id, why.length ? { words: touchUp(l.text), stopped: { words, why } } : { words });
  });
  return out;
}
/**
 * "A test suite of my own development", "a framework I created": Claude's way of keeping "I built it" when it opens the
 * line with the result. A resume line is already theirs, so those words go and the rest of the line stays.
 */
export function ownless(text: string, old: string): string {
  if (ME.test(old) || !ME.test(text)) return text;
  return text.replace(/,?\s+of my own (?:design|development|making|creation|work)(?: and (?:design|development|implementation|making|creation))?\b/gi, '').replace(/\s+(?:that |which )?I (?:had )?(?:created|built|designed|developed|wrote|made|set up|implemented)\b/g, '');
}
/** Whether a line now says things only the lines next to it said. */
const gained = (words: string, l: Line, near: readonly (Line | undefined)[]): boolean => newWords(words, [l.text, ...l.told.map((f) => f.text)].join(' ')).filter((w) => near.some((n) => n?.text.toLowerCase().includes(w.toLowerCase()))).length > 1;
