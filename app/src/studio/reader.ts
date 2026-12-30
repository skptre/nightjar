/**
 * Turns the letters of a resume into its parts: sections, jobs, and the lines
 * that may be edited. Names, employers, titles, dates and schools are never in
 * an editable line, so nothing later can change them.
 */
import { isDeed } from './judge';
import type { Bullet, Line, PageText } from './pdf/pdf-text';

export type SectionKind = 'education' | 'experience' | 'projects' | 'skills' | 'summary' | 'other';
export interface ResumeLine {
  id: string;
  kind: 'bullet' | 'list';
  section: SectionKind;
  sectionName: string;
  /** The job or project the line belongs to, as written. */
  entry: string;
  /** Counts jobs and projects from the top of the page. */
  entryIndex: number;
  /** Still doing it, so the present tense is right. */
  current: boolean;
  text: string;
  rows: number;
  /** How many characters fit in the rows the line has now, and in one row more when the page has space for it. */
  room: { min: number; max: number; most?: number };
}
export interface Resume {
  name: string;
  lines: ResumeLine[];
  /** Everything on the page, in reading order. */
  text: string;
  pages: number;
  blocks: Map<string, Bullet>;
  /** Where each section and each job or project starts, top to bottom. Everything until the next one is part of it. */
  parts: Part[];
}
export interface Part { id: string; kind: 'section' | 'entry'; section: SectionKind; name: string; page: number; /** Its first row on that page. */ row: number }

const HEADINGS: [SectionKind, RegExp][] = [
  ['education', /^(education|academics?|academic background|relevant coursework|coursework)( and [a-z ]+| & [a-z ]+)?$/],
  ['projects', /^(selected |personal |academic |technical |engineering |software |class |course |relevant |design |research |key |side )*(projects?|portfolio)( and [a-z ]+| & [a-z ]+| experience)?$/],
  ['skills', /^(technical |core |key |relevant |programming |computer |professional |additional )*(skills?|technologies|competenc(y|ies)|proficienc(y|ies)|tools|languages|toolkit)( summary| set)?(,? (and|&) [a-z ,&]+)?$/],
  ['summary', /^((professional |career |executive )?(summary|profile|objective|about)( me| statement)?)$/],
  ['experience', /^([a-z]+ |[a-z]+ (and|&) )*(experiences?|employment|work history|internships?|leadership|involvement|activities|extracurriculars?|volunteering|organizations?|clubs?|research|teaching)( (and|&) [a-z ]+)?$/],
  ['other', /^(awards?|honou?rs?|achievements?|certifications?|certificates?|publications?|interests|hobbies|references|scholarships?|patents?|training|languages spoken)( (and|&) [a-z ]+)?$/],
];
export function headingKind(text: string): SectionKind | null {
  const plain = text.toLowerCase().replace(/[^a-z&, ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain || plain.split(' ').length > 5) return null;
  return HEADINGS.find(([, re]) => re.test(plain))?.[0] ?? null;
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATES = new RegExp(`\\b(?:${MONTH}|spring|summer|fall|autumn|winter)\\s*,?\\s*(?:'|’)?\\d{2,4}\\b|\\b(?:19|20)\\d{2}\\s*[-–—]\\s*(?:(?:19|20)?\\d{2}|present|current|now)|\\b\\d{1,2}/(?:19|20)?\\d{2}\\b|\\b(?:present|current)\\b`, 'i');
const wide = (l: Line): boolean => l.words.some((w, i) => i > 0 && w.x - l.words[i - 1]!.end > w.size * 2.2);
const rowText = (l: Line): string => l.words.map((w, i) => (i && w.x - l.words[i - 1]!.end > w.size * 1.6 ? '  ' : i ? ' ' : '') + w.text).join('');

export function room(b: Bullet, rows = b.lines.length): { min: number; max: number } {
  const width = b.right - b.lines[0]!.x;
  const drawn = b.lines.reduce((n, l) => n + l.end - l.x, 0);
  const each = drawn / Math.max(1, b.text.length - (b.lines.length - 1));
  // The last word of each row rarely lands right on the edge.
  const perRow = Math.floor(width / each) - 1;
  const max = Math.max(b.text.length, perRow * rows - (rows - 1) * 5);
  return { min: rows === 1 ? 1 : Math.min(b.text.length, perRow * (rows - 1) + 4), max };
}

export function readStructure(pages: PageText[]): Resume {
  const blocks = new Map<string, Bullet>();
  const lines: ResumeLine[] = [];
  let section: SectionKind = 'other', sectionName = '', entry: string[] = [], entryIndex = -1, open = false;
  let name = '';
  const add = (b: Bullet, kind: ResumeLine['kind']): void => {
    blocks.set(b.id, b);
    const header = entry.join(' · ').replace(/\s{2,}/g, ' · ');
    lines.push({ id: b.id, kind, section, sectionName, entry: header, entryIndex: Math.max(0, entryIndex), current: /\b(present|current|now)\b/i.test(header), text: b.text, rows: b.lines.length, room: room(b) });
    open = false;
  };
  const parts: Part[] = [];
  let page = pages[0]!;
  const header = (text: string, row: number): void => { if (!open) { entry = []; entryIndex++; open = true; parts.push({ id: `e${String(entryIndex)}`, kind: 'entry', section, name: text, page: page.index, row }); } entry.push(text.replace(/^[•◦▪●○∙·–*-]\s+/, '')); };

  for (page of pages) {
    const owner = new Map<number, Bullet>();
    for (const b of page.bullets) for (const l of b.lines) for (const w of l.words) owner.set(page.lines.findIndex((x) => x.words.includes(w)), b);
    const used = new Set<string>();
    const sizes = page.glyphs.map((g) => Math.round(g.size * 10) / 10).sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] ?? 10;
    let extra = 0;
    for (let i = 0; i < page.lines.length; i++) {
      const line = page.lines[i]!, text = rowText(line).trim();
      const b = owner.get(i);
      if (b) {
        if (used.has(b.id)) continue;
        used.add(b.id);
        // A marked line with nothing but a name is a job or project, not something done there.
        // Right under a job's own title, with nothing indented below it, it is a line that says too little.
        const below = owner.get(page.lines.findIndex((l, k) => k > i && owner.get(k) !== b)), title = !open || (below !== undefined && below.lines[0]!.x > b.lines[0]!.x + 3);
        if (b.text.split(' ').length < 4 && title && !/[.;]$/.test(b.text) && section !== 'skills' && !didIt(b.text)) header(b.text, i);
        else if (section === 'skills' || isList(b.text)) add(b, 'list');
        else if (section === 'experience' || section === 'projects' || section === 'other') add(b, 'bullet');
        continue;
      }
      const kind = headingKind(text);
      const letters = line.words.flatMap((w) => w.glyphs);
      if (kind && !wide(line) && (letters[0]!.size > body + 0.4 || line.words.every((w) => w.font.bold) || text === text.toUpperCase() || /caps|csc/i.test(line.words[0]!.font.name))) {
        section = kind; sectionName = text; entry = []; open = false;
        entryIndex++;
        parts.push({ id: `s${String(entryIndex)}`, kind: 'section', section: kind, name: text, page: page.index, row: i });
        continue;
      }
      if (!name && page.index === 0 && !sectionName && /^\p{Lu}/u.test(text) && !/[@\d]/.test(rowText(line).split('  ')[0]!)) name = rowText(line).split('  ')[0]!;
      // Lines without a bullet mark: skills lists, and sentences under a job.
      const starts = section === 'skills' ? !wide(line) && line.words.length > 1 : (section === 'experience' || section === 'projects') && entry.length > 0 && !wide(line) && isSentence(text, line);
      if (!starts) { if (section === 'experience' || section === 'projects') header(text, i); continue; }
      const mine = [line];
      const right = Math.max(...page.lines.map((l) => l.end));
      while (i + 1 < page.lines.length && !owner.has(i + 1)) {
        const next = page.lines[i + 1]!, last = mine.at(-1)!, nextText = rowText(next);
        const size = line.words[0]!.size;
        if (last.y - next.y > size * 1.75 || last.y <= next.y || wide(next) || headingKind(nextText) || Math.abs(next.words[0]!.size - size) > 0.3) break;
        // A row that stopped early ended its sentence or list; so did one followed by a new label.
        if (right - last.end > next.words[0]!.end - next.x + size || /^[^,:]{2,40}:/.test(nextText) || Math.abs(next.x - last.x) > 1.5) break;
        mine.push(next); i++;
      }
      const made: Bullet = { id: `p${page.index}t${extra++}`, page: page.index, lines: mine, right, size: line.words[0]!.size, text: mine.map((l) => l.words.map((w) => w.text).join(' ')).join(' ') };
      add(made, section === 'skills' || isList(made.text) ? 'list' : 'bullet');
    }
  }
  return { name, lines, parts, pages: pages.length, blocks, text: pages.map((p) => p.lines.map(rowText).join('\n')).join('\n') };
}

/** "Communicated with customers": something done, where a name would be "Automated Test Bench". */
const didIt = (text: string): boolean => isDeed(text) || /^\p{Lu}\p{Ll}+ed\s+(\p{Ll}+\s+)*\p{Ll}{4,}/u.test(text);
/** "Languages: Python, C++, SQL" and the like. "Changed filters, cleaned coils, and carried equipment" is work. */
function isList(text: string): boolean {
  if (didIt(text)) return false;
  const items = text.replace(/^[^:]{2,40}:/, '').split(/[,;|•·]/);
  return items.length > 2 && items.every((x) => x.trim().split(/\s+/).length <= 4) && !/\.$/.test(text.trim());
}
function isSentence(text: string, line: Line): boolean {
  const words = line.words.length;
  if (DATES.test(text) && words < 16) return false;
  if (line.words.filter((w) => w.font.bold || w.font.italic).length > words * 0.5) return false;
  return words >= 9 || (words >= 5 && /[.;]$/.test(text));
}
