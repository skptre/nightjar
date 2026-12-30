import { expect, it } from 'vitest';
import { placeName, BOX, memoryAnswers, places, remembered, shortPlace, THINGS, linesToWork } from './remember';
import { toFacts, type Answer } from './store';
import type { Judged } from './judge';
import { openResume } from './pdf/resume-pdf';
import { makePdf } from './testing/make-pdf';

const line = (id: string, entry: string, text: string): Judged => ({ id, kind: 'bullet', entry, text, verdict: { call: 'good', score: 80, flaws: [], missing: [] } } as unknown as Judged);
const lines = [line('a', 'Cashier, Corner Shop · 2025', 'Rang up sales'), line('b', 'Cashier, Corner Shop · 2025', 'Stocked shelves'), line('c', 'Route Finder · 2026', 'Built a route finder')];
const kept = (told: Parameters<typeof memoryAnswers>[0]): Answer[] => memoryAnswers(told, lines).map((a, i) => ({ ...a, id: `x${String(i)}` }));

it('offers every job once, and anywhere else', () => { expect(places(lines)).toEqual(['Cashier, Corner Shop', 'Route Finder', 'Somewhere else']); });
it('ties what was told to the job it happened in', () => {
  expect(toFacts(kept([{ thing: 'made', place: 'Cashier, Corner Shop', said: 'price sheet, still used. ' }]), lines)).toMatchObject([{ text: 'price sheet, still used', line: 'a', question: BOX, topic: 'own' }]);
});
it('keeps a story with no job on the page as one of its own, and an exam as an exam', () => {
  const facts = toFacts(kept([{ thing: 'made', place: 'Somewhere else', said: 'fan for the garage' }, { thing: 'exam', place: 'Route Finder', said: 'the SIE, in October' }]), lines);
  expect(facts.map((f) => [f.line, f.text])).toEqual([[undefined, 'On my own: fan for the garage'], [undefined, 'Passed an exam: the SIE, in October']]);
});
it('leaves out a tap that says nothing', () => { expect(kept([{ thing: 'made', place: 'Route Finder', said: ' ' }, { thing: 'nope', place: 'Route Finder', said: 'two words' }])).toEqual([]); });
it('comes only once', () => { expect(remembered([])).toBe(false); expect(remembered(kept([{ thing: 'made', place: 'Route Finder', said: 'an app friends use' }]))).toBe(true); });
it('opens up a whole job once there is something new to say about it', () => {
  const facts = toFacts(kept([{ thing: 'made', place: 'Cashier, Corner Shop', said: 'price sheet, still used' }]), lines);
  expect([...linesToWork(lines, {}, facts)]).toEqual(['a', 'b']);
  expect([...linesToWork(lines, { c: 'reword' }, [])]).toEqual(['c']);
});
it('asks in plain words, one thing at a time', () => { expect(THINGS).toHaveLength(12); for (const t of THINGS) expect(t.text.split(' ').length).toBeLessThanOrEqual(9); });
it('shortens a job to its first words unless two would look the same', () => {
  expect(shortPlace('Cashier, Corner Shop', places(lines))).toBe('Cashier');
  expect(shortPlace('Intern, Acme', ['Intern, Acme', 'Intern, Orbit'])).toBe('Intern, Acme');
});
it('keeps a short bullet, and one full of commas, as things done at the job above', async () => {
  const r = await openResume(await makePdf({ name: 'Maya Torres', school: 'Lakeview State University', sections: [{ heading: 'Experience', entries: [
    { title: 'HVAC Helper, Brightwater Heating', dates: 'May 2025 – Aug 2025', bullets: ['Changed filters, cleaned coils, and carried equipment', 'Communicated with customers'] },
    { title: 'Shift Lead, Equipment Desk', dates: 'Sep 2023 – Apr 2025', bullets: ['Checked out equipment to students'] }] }, { heading: 'Skills', lists: ['Skills: Excel, MATLAB, SolidWorks'] }] }));
  expect(r.lines.map((l) => [l.kind, l.entry.split(',')[0]])).toEqual([['bullet', 'HVAC Helper'], ['bullet', 'HVAC Helper'], ['bullet', 'Shift Lead'], ['list', '']]);
});

it('names a project without the tools listed after it', () => { expect(placeName('Maze Solver | Python, ROS · Oct 2026 – Present')).toBe('Maze Solver'); });
