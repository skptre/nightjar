/** What a job changes on the skills lines. All of it by rules, from what the resume and its owner already say. */
import type { Fact } from './verify';
import type { ResumeDocument } from './document';
import type { Suggestion } from './flow';
import { HANDS, listFor, orderSkills, type Ask } from './job';
import { covered, findSkills, withMeant } from './skills';
import type { Answer } from './store';

const MOST = 2;
/** Real work, but what you worked on, not something you know how to use. */
const THING = /^(CubeSat|UAV|USB|Ethernet|avionics|propulsion)$/;
/**
 * Skills the job names, that a bullet shows in so many words, and that no skills line lists. A fast reader looks for
 * them there. "Helped" lines and classes don't count: a skills line claims more than taking part.
 */
export function proven(asks: readonly Ask[], lines: ResumeDocument['resume']['lines'], now: ReadonlyMap<string, string> = new Map()): { skill: string; line: string; tool?: string }[] {
  const said = (l: { id: string; text: string }): string => now.get(l.id) ?? l.text, listed = new Set(lines.filter((l) => l.kind === 'list').flatMap((l) => findSkills(said(l)).map((s) => s.name)));
  const out: { skill: string; line: string; tool?: string }[] = [];
  for (const ask of asks) {
    if (!ask.met || ask.names.some((n) => listed.has(n))) continue;
    for (const line of lines) {
      if (line.kind !== 'bullet' || /^((help(ed|s)?|assist(ed|s)?|support(ed|s)?)\b(?! (students|classmates|peers|new members|teammates|customers|residents)\b)|learned|exposed|familiar)\b/i.test(said(line))) continue;
      // Lines move about in the main resume, so it's what a line says now that counts, not where the match was first seen. A DCF is a valuation.
      const here = findSkills(said(line)).map((s) => s.name), skill = [...here, ...(withMeant(here).has('valuation') ? ['valuation'] : [])].find((n) => ask.names.includes(n) && !THING.test(n));
      const tool = skill && /^(FEA|CFD)$/.test(skill) ? here.find((n) => listed.has(n) && covered(skill, [n])) : undefined;
      if (skill) { out.push({ skill, line: line.id, ...(tool ? { tool } : {}) }); break; }
    }
  }
  return out.slice(0, MOST);
}

/** Exams and licences a recruiter looks for by name. They aren't done at any job, so no bullet has a place for them. */
const EXAM = /\b(SIE|Series \d{1,2}|CFA Level (?:I{1,3}|[123])|FE exam|EIT|CSWA|CSWP|OSHA[- ]?(?:10|30)|CPR|CompTIA \p{Lu}\w+\+?|Security\+|CCNA|FAA Part 107)(?!\w)/u;
/** One they said they passed or hold, which the page doesn't show. */
export function examsPassed(facts: readonly Pick<Fact, 'id' | 'text' | 'source'>[], page: string): { name: string; from: string }[] {
  const out = new Map<string, string>();
  for (const f of facts) if (f.source === 'answer') for (const part of f.text.split(/[.;]\s|,\s/)) {
    const name = EXAM.exec(part)?.[1];
    if (name && !page.includes(name) && /\b(passed|earned|got|certified|hold|have my)\b/i.test(part) && !/\b(not|haven.t|n.t|yet|will|plan|planning|studying|almost|hope|failed|before I|until|if)\b/i.test(part)) out.set(name, f.id);
  }
  return [...out].map(([name, from]) => ({ name, from }));
}

/** What the job wants moves to the front, and what the person said they have, or a bullet shows, is added. */
export async function listEdits(doc: Pick<ResumeDocument, 'resume' | 'fits'>, now: ReadonlyMap<string, string>, asks: readonly Ask[], answers: readonly Pick<Answer, 'id' | 'topic' | 'stance' | 'about'>[], facts: readonly Fact[] = []): Promise<Suggestion[]> {
  const lists = doc.resume.lines.filter((l) => l.kind === 'list' && l.section === 'skills').map((l) => ({ ...l, text: now.get(l.id) ?? l.text }));
  const wanted = asks.flatMap((a) => a.names), add = new Map<string, { skill: string; from: string }[]>();
  const put = (skill: string, from: string): void => {
    const line = listFor(skill, lists);
    if (line) add.set(line.id, [...(add.get(line.id) ?? []), { skill, from }]);
  };
  for (const a of answers) if (a.topic === 'skill' && a.stance === 'have' && wanted.includes(a.about)) put(a.about, a.id);
  for (const e of examsPassed(facts, [doc.resume.text, ...now.values()].join('\n'))) if (lists.length) { const home = lists.find((l) => /certif|licen|exam/i.test(l.text.split(':')[0]!)) ?? listFor(e.name, lists) ?? lists.at(-1)!; add.set(home.id, [...(add.get(home.id) ?? []), { skill: `${e.name} (passed)`, from: e.from }]); }
  const beside = new Map<string, string>(), label = (l: { text: string }): string => l.text.split(':')[0]!;
  for (const p of proven(asks, doc.resume.lines, now)) {
    const home = p.tool && lists.find((l) => findSkills(l.text).some((s) => s.name === p.tool));
    if (home) { beside.set(p.skill, p.tool!); add.set(home.id, [...(add.get(home.id) ?? []), { skill: p.skill, from: p.line }]); }
    // A kind of work, such as forecasting, doesn't belong in a row of programs or parts.
    else if (/^[A-Z\d]|\d/.test(p.skill) || HANDS.test(p.skill) || !lists.some((l) => l === listFor(p.skill, lists) && /software|tool|program|hardware|language/i.test(label(l)))) put(p.skill, p.line);
  }
  const out: Suggestion[] = [], placed = new Map(now);
  for (const line of lists) {
    const mine = add.get(line.id) ?? [];
    // All of them, then the first alone, then only the order.
    for (const some of [mine, ...(mine.length > 1 ? [mine.slice(0, 1)] : []), ...(mine.length ? [[]] : [])]) {
      const edit = orderSkills(line, asks, some.map((m) => m.skill), beside);
      if (!edit) continue;
      const fit = await doc.fits(line.id, edit.words, placed);
      // A skill they have and the job asks for is worth a short row of its own.
      if (fit !== true && !(fit === 'loose' && some.length)) continue;
      placed.set(line.id, edit.words);
      const added = edit.added.length > 0;
      out.push({ line: line.id, before: line.text, after: edit.words, facts: added ? some.map((m) => m.from) : [line.id], reason: added ? 'added' : 'order', for: (added ? edit.added : edit.first.slice(0, 2)).join(' and '), by: 'code' });
      break;
    }
  }
  return out;
}
