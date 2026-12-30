/** What a job asks for, what the resume already shows, and what is worth asking about. */
import type { JobDetails } from '@/details/types';
import { findSkills, knownSkill, withMeant } from './skills';
import type { Judged } from './judge';
import type { Resume, ResumeLine } from './reader';
import type { Fact } from './verify';
import type { Question } from './questions';

export interface Ask {
  /** Any one of these is enough: "Java, Python or C++". */
  names: string[];
  need: 'required' | 'preferred' | 'work';
  /** The posting's own words. */
  from: string;
  /** Lines that already show it. */
  lines: string[];
  /** Shown by the resume or an answer. */
  met: boolean;
}

/** Real things to know, but nobody lists or is asked about them on their own. */
const BROAD = new Set(['algorithms', 'data structures', 'statistics', 'project management', 'quantitative analysis', 'object-oriented programming', 'Agile', 'Microsoft Office', 'PowerPoint', 'systems engineering', 'UAV', 'technical writing', 'public speaking', 'root cause analysis', 'data visualization']);
/** "Pursuing a degree in Statistics" names a major, not a skill. */
const DEGREE = /\b(degree|pursuing|bachelor|master[’']?s|ph\.?d|majoring|major|enrolled|graduate student)\b/i;
const WANTED = /\b(experience|proficien\w*|familiar\w*|knowledge|skill\w*|fluen\w*|hands-on|ability|comfortable|understanding|background|exposure|required|must|coursework)\b/i;
const KNOWS = /\b(experience (with|in|using)|proficien\w*|familiar\w*|knowledge of)\b/i;
/** Longer than this and it is about the company, not about you. */
const LONG = 320;
const NEEDS = ['required', 'responsibilities', 'preferred'] as const;
export function jobText(details: JobDetails): string {
  const parts = NEEDS.flatMap((k) => details.sections[k].map((e) => e.text));
  const text = parts.join('\n').trim();
  return (text.length > 200 ? text : details.document).slice(0, 7000);
}

export function jobAsks(details: JobDetails, resume: Pick<Resume, 'text' | 'lines'>, facts: readonly Fact[]): Ask[] {
  const asks: Ask[] = [];
  const have = withMeant(findSkills([resume.text, ...facts.filter((f) => f.source === 'answer').map((f) => f.text)].join('\n')).map((s) => s.name));
  const byLine = resume.lines.map((l) => ({ id: l.id, kind: l.kind, skills: withMeant(findSkills(l.text).map((s) => s.name)) }));
  const read = (text: string, need: Ask['need']): void => {
    for (const row of text.split(/\n|(?<=[.;])\s+(?=[A-Z])/)) {
      if ((DEGREE.test(row) || (row.length > LONG && !/^\s*[-•●*]/.test(row))) && !KNOWS.test(row)) continue;
      const found = findSkills(row).map((s) => s.name);
      if (!found.length) continue;
      const either = found.length > 1 && /\bor\b|\/|\b(one|any|some) of\b|such as|e\.g\.|like\b/i.test(row);
      for (const names of either ? [found] : found.map((n) => [n])) {
        if (asks.some((a) => a.names.some((n) => names.includes(n)))) continue;
        const shown = byLine.filter((l) => names.some((n) => l.skills.has(n)));
        asks.push({ names, need, from: row.trim().slice(0, 240), met: names.some((n) => have.has(n)), lines: shown.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'bullet' ? -1 : 1)).map((l) => l.id) });
      }
    }
  };
  for (const kind of NEEDS) for (const e of details.sections[kind]) read(e.text, kind === 'responsibilities' ? 'work' : kind);
  if (!asks.length) read(details.document, 'work');
  const shown = asks.filter((a) => a.met || !a.names.every((n) => BROAD.has(n)));
  const rank = { required: 0, work: 1, preferred: 2 };
  return shown.sort((a, b) => rank[a.need] - rank[b.need]);
}

/** One card with everything the job wants that the resume doesn't show, or none when nothing is missing. Never anything already answered. */
export function jobCard(asks: readonly Ask[], settled: ReadonlySet<string>): Question | null {
  const names = asks.filter((a) => !a.met && (a.need !== 'work' || WANTED.test(a.from))).flatMap((a) => a.names).filter((n) => !BROAD.has(n) && !settled.has(n.toLowerCase()));
  const picks = [...new Set(names)].map((text) => ({ text, more: 'where?' }));
  return picks.length ? { id: 'skills', line: '', topic: 'skill', ask: picks.length === 1 ? 'Have you used this?' : 'Which of these have you used?', options: [], picks } : null;
}

const NOWHERE = ['In a class', 'On my own'];
/** The name of a job or project without its dates, places, or the tools listed after it ("Maze Solver | Python, ROS"). */
const short = (entry: string): string => entry.split(/ · |\s+\|\s+/)[0]!.trim();
/** The skill a "where" card is about, or null for any other card. */
export const whereOf = (q: Pick<Question, 'id'>): string | null => (q.id.startsWith('w-') ? q.id.slice(2) : null);
/** What the job needs and only a skills list shows: a word nobody can check. One card each asks where it was used. */
export function whereCards(asks: readonly Ask[], resume: Pick<Resume, 'lines'>, facts: readonly Fact[], settled: ReadonlySet<string>): Question[] {
  const kind = new Map(resume.lines.map((l) => [l.id, l.kind])), told = withMeant(findSkills(facts.filter((f) => f.source === 'answer').map((f) => f.text).join('\n')).map((s) => s.name));
  const places = [...new Set(resume.lines.filter((l) => l.kind === 'bullet' && l.entry).map((l) => short(l.entry)))].slice(0, 6);
  return asks.filter((a) => a.met && a.need !== 'preferred' && a.lines.length > 0 && a.lines.every((id) => kind.get(id) === 'list')).flatMap((a) => {
    const name = a.names.find((n) => resume.lines.some((l) => l.kind === 'list' && withMeant(findSkills(l.text).map((s) => s.name)).has(n)));
    if (!name || BROAD.has(name) || told.has(name) || settled.has(name.toLowerCase())) return [];
    return [{ id: `w-${name}`, line: '', topic: 'skill' as const, ask: `Where did you use ${name}?`, options: [], picks: [...places, ...NOWHERE].map((text) => ({ text, more: 'what did you do with it?' })) }];
  });
}
/** Asked once, ever: people forget that what isn't on the page could be. */
export const ELSE = 'Have you done any of these?';
const ELSEWHERE: { text: string; more: string; shown: RegExp }[] = [
  { text: 'Passed an exam', more: 'which one, and when?', shown: /\b(certif\w*|licen[cs]\w*|exam)\b/i },
  { text: 'Volunteered', more: 'what did you do there, and how much of it?', shown: /\bvolunt\w+/i },
  { text: 'Helped teach a class', more: 'which class, and what did you do?', shown: /\b(grader|grading|graded|teaching assistant|TA)\b/ },
  { text: 'Made something people use', more: 'what is it, and who uses it?', shown: /$^/ },
  { text: 'Built a class project', more: 'what is it, and what did you do on it?', shown: /$^/ },
];
export function elseCard(resume: Pick<Resume, 'text'>, settled: ReadonlySet<string>): Question | null {
  if (ELSEWHERE.some((e) => settled.has(e.text.toLowerCase()))) return null;
  return { id: 'else', line: '', topic: 'skill', ask: ELSE, options: [], picks: ELSEWHERE.filter((e) => !e.shown.test(resume.text)).map(({ text, more }) => ({ text, more })) };
}

/** What a "where" card tells: about a line of the job it happened in, or about the skill itself when it has no place on the page yet. */
export function whereSaid(skill: string, tapped: readonly { text: string; said: string }[], lines: readonly Pick<ResumeLine, 'kind' | 'entry' | 'text' | 'id'>[]): { line: string | null; answer: string }[] {
  return tapped.flatMap((t): { line: string | null; answer: string }[] => {
    const said = t.said.trim(), home = lines.find((l) => l.kind === 'bullet' && short(l.entry) === t.text);
    if (home) return [{ line: home.id, answer: said ? `Used ${skill} here: ${said}` : `Used ${skill} here` }];
    return said ? [{ line: null, answer: `${t.text}: ${said}` }] : [];
  });
}

export interface ListEdit { line: string; words: string; first: string[]; added: string[] }
const SPLIT = /,\s+(?![^()]*\))/;
/** Moves what the job asks for to the front of a skills line, and adds a skill the person said they have. */
export function orderSkills(line: ResumeLine, asks: readonly Ask[], add: readonly string[] = [], beside: ReadonlyMap<string, string> = new Map()): ListEdit | null {
  const label = /^[^:]{2,40}:\s*/.exec(line.text)?.[0] ?? '';
  const rest = line.text.slice(label.length), stop = /\.$/.test(rest) ? '.' : '';
  const items = rest.replace(/\.$/, '').split(SPLIT);
  if (items.length < 2 || items.some((i) => /^(and|or)\b/i.test(i))) return null;
  const wanted = asks.flatMap((a) => a.names);
  const place = (item: string): number => {
    // Read as part of a list, since "C" alone could be anything.
    const at = [...withMeant(findSkills(`: ${item},`).map((s) => s.name))].map((s) => wanted.indexOf(s)).filter((i) => i >= 0);
    return at.length ? Math.min(...at) : Infinity;
  };
  const fresh = add.filter((s) => !findSkills(line.text).some((k) => k.name === s));
  // "Ansys (FEA)" rather than FEA as if it were a program of its own.
  const named = (i: string): string => { const s = fresh.find((f) => beside.has(f) && findSkills(`: ${i},`).some((k) => k.name === beside.get(f))); return s && !i.includes('(') ? `${i} (${s})` : i; };
  const shown = items.map(named), all = [...shown, ...fresh.filter((f) => !shown.some((i, n) => i !== items[n] && i.endsWith(`(${f})`)))];
  const first = all.filter((i) => place(i) < Infinity).sort((a, b) => place(a) - place(b));
  const words = `${label}${[...first, ...all.filter((i) => !first.includes(i))].join(', ')}${stop}`;
  if (words === line.text || (!fresh.length && items.slice(0, first.length).every((i) => first.includes(i)))) return null;
  return { line: line.id, words, first, added: fresh };
}

/** Things you hold or do with your hands, which look careless under "Software". */
export const HANDS = /^(STM32|ESP32|Arduino|Raspberry Pi|microcontrollers|FPGA|oscilloscopes|logic analyzers|multimeters|spectrum analyzers|function generators|soldering|thermocouples|strain gauges|load cells|PCB design|3D printing|CNC machining|machining|laser cutting|welding)$/;
/** The skills line a new skill belongs on: the one already holding its kind. */
export function listFor(skill: string, lines: readonly ResumeLine[]): ResumeLine | null {
  const field = knownSkill(skill)?.field;
  const lists = lines.filter((l) => l.kind === 'list' && l.section === 'skills' && l.text.length + skill.length + 2 <= (l.room.most ?? l.room.max));
  const score = (l: ResumeLine): number => findSkills(l.text).filter((s) => s.field === field).length + (/tool|framework|software|technolog/i.test(l.text.split(':')[0]!) ? 1.5 : 0) - (/language/i.test(l.text.split(':')[0]!) && !/^(Python|Java|C|C\+\+|C#|R|Go|Rust|SQL|MATLAB|TypeScript|JavaScript|Verilog|VHDL|Swift|Kotlin|Ruby|Scala|Bash)$/.test(skill) ? 3 : 0) - (/software|program|^cad$/i.test(l.text.split(':')[0]!) && HANDS.test(skill) ? 4 : 0);
  return lists.sort((a, b) => score(b) - score(a))[0] ?? null;
}
