/** What a job asks for, what the resume already shows, and what is worth asking about. */
import type { JobDetails } from '@/details/types';
import { findSkills, knownSkill } from './skills';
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
  const have = new Set(findSkills([resume.text, ...facts.filter((f) => f.source === 'answer').map((f) => f.text)].join('\n')).map((s) => s.name));
  const byLine = resume.lines.map((l) => ({ id: l.id, kind: l.kind, skills: new Set(findSkills(l.text).map((s) => s.name)) }));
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

/** At most two, and never about something already answered. */
export function jobQuestions(asks: readonly Ask[], settled: ReadonlySet<string>): Question[] {
  return asks.filter((a) => !a.met && (a.need === 'required' || (a.need === 'work' && WANTED.test(a.from))) && a.names.length === 1 && !BROAD.has(a.names[0]!) && !settled.has(a.names[0]!.toLowerCase()))
    .slice(0, 2)
    .map((a) => ({ id: `s-${a.names[0]!.toLowerCase()}`, line: '', topic: 'skill', skill: a.names[0]!, ask: `This job asks for ${a.names[0]!}. Have you worked with it?`, options: ['Yes', 'No'] }));
}

export interface ListEdit { line: string; words: string; first: string[]; added: string[] }
const SPLIT = /,\s+(?![^()]*\))/;
/** Moves what the job asks for to the front of a skills line, and adds a skill the person said they have. */
export function orderSkills(line: ResumeLine, asks: readonly Ask[], add: readonly string[] = []): ListEdit | null {
  const label = /^[^:]{2,40}:\s*/.exec(line.text)?.[0] ?? '';
  const rest = line.text.slice(label.length), stop = /\.$/.test(rest) ? '.' : '';
  const items = rest.replace(/\.$/, '').split(SPLIT);
  if (items.length < 2 || items.some((i) => /^(and|or)\b/i.test(i))) return null;
  const wanted = asks.flatMap((a) => a.names);
  const place = (item: string): number => {
    const at = findSkills(item).map((s) => wanted.indexOf(s.name)).filter((i) => i >= 0);
    return at.length ? Math.min(...at) : Infinity;
  };
  const fresh = add.filter((s) => !findSkills(line.text).some((k) => k.name === s));
  const all = [...items, ...fresh];
  const first = all.filter((i) => place(i) < Infinity).sort((a, b) => place(a) - place(b));
  const words = `${label}${[...first, ...all.filter((i) => !first.includes(i))].join(', ')}${stop}`;
  if (words === line.text || (!fresh.length && items.slice(0, first.length).every((i) => first.includes(i)))) return null;
  return { line: line.id, words, first, added: fresh };
}

/** The skills line a new skill belongs on: the one already holding its kind. */
export function listFor(skill: string, lines: readonly ResumeLine[]): ResumeLine | null {
  const field = knownSkill(skill)?.field;
  const lists = lines.filter((l) => l.kind === 'list' && l.section === 'skills' && l.text.length + skill.length + 2 <= (l.room.most ?? l.room.max));
  const score = (l: ResumeLine): number => findSkills(l.text).filter((s) => s.field === field).length + (/tool|framework|software|technolog/i.test(l.text.split(':')[0]!) ? 1.5 : 0) - (/language/i.test(l.text.split(':')[0]!) && !/^(Python|Java|C|C\+\+|C#|R|Go|Rust|SQL|MATLAB|TypeScript|JavaScript|Verilog|VHDL|Swift|Kotlin|Ruby|Scala|Bash)$/.test(skill) ? 3 : 0);
  return lists.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** Lines worth showing Claude for this job: those near its asks, and weak ones people will read first. */
export function linesForJob(lines: readonly Judged[], asks: readonly Ask[]): Judged[] {
  const near = new Set(asks.flatMap((a) => a.lines));
  return lines.filter((l) => l.kind === 'bullet' && (near.has(l.id) || l.verdict.call !== 'good' || l.section !== 'other')).slice(0, 30);
}
