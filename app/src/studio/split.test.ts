import { describe, expect, it } from 'vitest';
import { joinDeeds, splitDeeds } from './split';
import { makePdf } from './testing/make-pdf';
import { fitsResume, openResume, writeResume } from './pdf/resume-pdf';

describe('two things done in one line', () => {
  it.each([
    ['Monitor holdings on the consumer sector team, including the grocery stock I pitched, and passed the SIE in October', 'Monitor holdings on the consumer sector team, including the grocery stock I pitched\nPassed the SIE in October'],
    ['Built a table-editing plugin for a note-taking app, used by strangers, and wrote tests checking that sorting keeps formulas.', 'Built a table-editing plugin for a note-taking app, used by strangers.\nWrote tests checking that sorting keeps formulas.'],
    ['Ran Trace block load calculations used to size rooftop units for a medical office, and caught outdated lighting wattage in the template before it went further', 'Ran Trace block load calculations used to size rooftop units for a medical office\nCaught outdated lighting wattage in the template before it went further'],
    ['Traced double-logged boardings on some buses to a fare box update, and worked with transit staff to decode undocumented status codes', 'Traced double-logged boardings on some buses to a fare box update\nWorked with transit staff to decode undocumented status codes'],
  ])('become two bullets, and one again', (one, two) => { expect(splitDeeds(one)).toBe(two); expect(joinDeeds(two)).toBe(one); });
  it('keeps the rest of a list together, so both read as whole sentences', () => {
    expect(splitDeeds('Compared equipment submittals against project specs, caught equipment whose voltage did not match, and drafted review comments an engineer signed off')).toBe('Compared equipment submittals against project specs\nCaught equipment whose voltage did not match, and drafted review comments an engineer signed off');
  });
  it.each([
    'Designed how the app stores events and equipment for the whole club, and wrote instructions for its next maintainer',
    'Built a DCF and comparables valuation of a discount grocery chain after a rejected pitch, and the fund voted to buy',
    'Designed competition gearbox side plates and other drivetrain parts in SolidWorks, and machined and assembled parts',
    'Added login, equipment check-out and return, and Firebase security rules so only officers can edit inventory',
    'Count the cash drawer against the day’s sales at close, and tracked down why one came up short',
    'Built a shift-swap app, and tested it',
  ])('stay one when the second can’t stand alone: %s', (one) => { expect(splitDeeds(one)).toBeNull(); });
});

it.each(['times', 'helvetica'] as const)('a second bullet gets its own mark and space on the page (%s)', async (face) => {
  const before = await makePdf({ name: 'Maya Torres', sections: [{ heading: 'Experience', entries: [{ title: 'Student Developer, Campus Dining', dates: 'May 2025 – Dec 2025', bullets: ['Made an app for shift swaps.', 'Fixed the online menu.'] }] }] }, face), r = await openResume(before), first = r.lines[0]!.id;
  const two = 'Built a shift-swap app that dining hall workers used every week.\nWrote a guide for the next student who looks after the app.';
  expect(await fitsResume(before, first, two)).toBe(true);
  const now = await openResume((await writeResume(before, new Map([[first, two]]))).bytes), y = now.lines.map((l) => now.blocks.get(l.id)!.lines[0]!.y);
  expect(now.lines.map((l) => l.text)).toEqual([...two.split('\n'), 'Fixed the online menu.']);
  expect(y[0]! - y[1]!).toBeCloseTo(y[1]! - y[2]!, 1);
});

it.each(['times', 'helvetica'] as const)('a project that wasn’t on the resume gets a name and a bullet like the others (%s)', async (face) => {
  const before = await makePdf({ name: 'Maya Torres', sections: [{ heading: 'Projects', entries: [{ title: 'Maze Solver', dates: 'Fall 2025', bullets: ['Built a small robot.', 'Tested it in a maze.'] }, { title: 'Trail Finder', bullets: ['Built an offline trail map app.'] }] }, { heading: 'Skills', lists: ['Languages: Python, C++, SQL'] }] }, face), r = await openResume(before);
  const host = r.lines.filter((l) => l.section === 'projects').at(-1)!, words = `${host.text}\nLibrary App (class project):\nWrote most of the SQL queries for a library app.`;
  expect(await fitsResume(before, host.id, words)).toBe(true);
  const now = await openResume((await writeResume(before, new Map([[host.id, words]]))).bytes), ys = (o: typeof r, of: string): number => o.blocks.get(o.lines.find((l) => l.text === of)!.id)!.lines[0]!.y;
  expect(now.lines.map((l) => [l.entry.split(' ·')[0], l.text]).slice(2, 4)).toEqual([['Trail Finder', 'Built an offline trail map app.'], ['Library App (class project)', 'Wrote most of the SQL queries for a library app.']]);
  // As far below its neighbour as that one is below the first.
  expect(ys(now, host.text) - ys(now, 'Wrote most of the SQL queries for a library app.')).toBeCloseTo(ys(r, 'Tested it in a maze.') - ys(r, host.text), 1);
  expect(joinDeeds(words)).toBe(host.text);
});
