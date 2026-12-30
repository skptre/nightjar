import { expect, it } from 'vitest';
import { ELSE, elseCard, whereCards, whereSaid, type Ask } from './job';
import type { ResumeLine } from './reader';
import { toFacts } from './store';
import { whole } from './questions';

const line = (id: string, text: string, entry: string, kind: ResumeLine['kind'] = 'bullet'): ResumeLine => ({ id, kind, section: kind === 'list' ? 'skills' : 'projects', sectionName: '', entry, entryIndex: 0, current: false, text, rows: 1, room: { min: 1, max: 100 } });
const lines = [line('b0', 'Built a maze robot in C++.', 'Maze Solver · Fall 2025'), line('b1', 'Tested it.', 'Maze Solver · Fall 2025'), line('s0', 'Languages: Python, C++, SQL', '', 'list')];
const ask = (name: string, at: string[], need: Ask['need'] = 'required'): Ask => ({ names: [name], need, from: name, lines: at, met: true });

it('asks where a skill was used only when the job needs it and nothing but the skills list shows it', () => {
  const cards = whereCards([ask('SQL', ['s0']), ask('C++', ['b0', 's0']), ask('Python', ['s0'], 'preferred')], { lines }, [], new Set());
  expect(cards.map((c) => [c.ask, c.picks!.map((p) => p.text)])).toEqual([['Where did you use SQL?', ['Maze Solver', 'In a class', 'On my own']]]);
  expect(whereCards([ask('SQL', ['s0'])], { lines }, [], new Set(['sql']))).toEqual([]);
  expect(whereCards([ask('SQL', ['s0'])], { lines }, [{ id: 'a', text: 'Wrote SQL reports', source: 'answer' }], new Set())).toEqual([]);
});
it('ties what was said to its project, and keeps the rest with the skill', () => {
  expect(whereSaid('SQL', [{ text: 'Maze Solver', said: 'logged runs' }, { text: 'In a class', said: 'library app' }, { text: 'On my own', said: '' }], lines)).toEqual([{ line: 'b0', answer: 'Used SQL here: logged runs' }, { line: null, answer: 'In a class: library app' }]);
});
it('asks once about what isn’t on the page, and leaves out what already is', () => {
  const picks = (text: string, settled: string[] = []) => elseCard({ text }, new Set(settled))?.picks?.map((p) => p.text);
  expect(picks('Volunteer Tax Preparer')).not.toContain('Volunteered');
  expect(picks('Cashier')).toContain('Volunteered');
  expect(picks('Cashier', ['volunteered'])).toBeUndefined();
  const said = (answer: string) => toFacts([{ id: 'a', about: 'Volunteered', topic: 'skill', question: ELSE, answer, stance: 'have' }], []).map((f) => f.text);
  expect(said('filed twenty tax returns')).toEqual(['Volunteered: filed twenty tax returns']);
  expect(said('')).toEqual([]);
});
it('asks for the end of the story in the same box, and only where there is one', () => {
  expect(whole('Wrote a checklist', 'what was it for?')).toBe('what was it for, and what came of it?');
  expect(whole('Wrote a checklist', '')).toBe('what came of it?');
  expect(whole('Fixed a bug', 'what changed after?')).toBe('what changed after?');
  expect(whole('Worked the front desk', 'how busy was it?')).toBe('how busy was it?');
});
