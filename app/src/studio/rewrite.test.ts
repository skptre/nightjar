import { describe, expect, it } from 'vitest';
import { faults, keep, neat, ownless, type Line, touchUp } from './rewrite';
import type { Fact } from './verify';

const told = (text: string): Fact[] => [{ id: 'a', text, source: 'answer', topic: 'result' }];
it.each([
  ['Cut storage costs by $120,000 a year', 'Reduced storage cost with yearly saving of $ 120 000', ''],
  ['Raised sign-ups by 12.5% with a shorter form', 'Made the form shorter', 'sign-ups up 12,5%'],
  ['Moved search to Elasticsearch', 'Moved the search to Elastic Search', ''],
  ['Managed the monthly stock count', 'Responsible for the monthly stock count', ''],
  ['Rolled out a company-wide rota', 'Rolled out company wide rota', ''],
  ['Won the region’s best project award for Q4 2024', 'Got best project award of the region in 4th quarter 2024', ''],
  ['Grew the club from 12 members to 60 over 2 years', 'Grew the club in the course of 2 years', 'from 12 members to 60'],
])('lets through the same thing written another way: %s', (now, old, more) => { expect(faults(now, old, more ? told(more) : [])).toEqual([]); });
it.each([
  ['Closed the kitchen, cutting waste by 30%', 'Closed the kitchen'],
  ['Closed the kitchen with Kubernetes', 'Closed the kitchen'],
  ['Led the kitchen crew', 'Worked with the kitchen crew'],
  ['Closed the kitchen, saving [hours] a week', 'Closed the kitchen'],
  ['Built a scraper that runs every hour', 'Built a scraper that runs every hour, comparing page fingerprints to skip repeats, spot removed listings and visit busy sites more often'],
])('stops real harm: %s', (now, old) => { expect(faults(now, old, [])).not.toEqual([]); });
it('keeps a project’s label, once', () => {
  expect(neat('Built a queue in Go', 'Payments API: Made a queue in Go')).toBe('Payments API: Built a queue in Go');
  expect(neat('Built a queue in Go for the payments API', 'Payments API: Made a queue in Go')).toBe('Built a queue in Go for the payments API');
});
it('turns down a line that swallowed the one next to it', () => {
  const line = (id: string, text: string): Line => ({ id, text, told: [], place: 'Shop' }), rows = [line('a', 'Repaired bikes'), line('b', 'Ordered brake cables from suppliers'), line('c', 'Swept floors')];
  const out = keep(rows, new Map([['a', 'Repaired bikes and ordered brake cables from suppliers'], ['b', ''], ['c', 'Swept the floors']]));
  expect([...out.values()].map((k) => k.words)).toEqual(['Repaired bikes', 'Ordered brake cables from suppliers', 'Swept the floors']);
});
it.each([
  ['Builds a React app for the web', 'Built a React app for web', 'Built a React app for the web'],
  ['Build a pose estimator in Python', 'Built in Python a pose estimator', 'Built a pose estimator in Python'],
  ['Cuts error by 4x with a new filter', 'Tested a new filter, cutting error by 4x', 'Cut error by 4x with a new filter'],
  ['Design the docking software for a CubeSat', 'Designing docking software for a CubeSat', 'Design the docking software for a CubeSat'],
  // Two verbs slipped, so their own line stays.
  ['Build a scraper and test it nightly', 'Built a scraper and tested it nightly', 'Built a scraper and tested it nightly'],
])('keeps finished work in the past: %s', (now, old, want) => { expect(keep([{ id: 'a', text: old, told: [] }], new Map([['a', now]])).get('a')!.words).toBe(want); });

describe('touchUp', () => {
  it('makes only the fixes that change no fact', () => {
    expect(touchUp('created a GTM strategy and gained x2 paid audience')).toBe('Created a GTM strategy and gained 2x paid audience');
    expect(touchUp('mentoring interns (5 grew to senior roles')).toBe('Mentoring interns (5 grew to senior roles)');
    expect(touchUp('Cut costs by 30% , saving  $4k.')).toBe('Cut costs by 30%, saving $4k.');
  });
  it('leaves a sound line alone', () => {
    const line = 'Built a navigation stack in C++ and ROS 2 (tested on 40 runs).';
    expect(touchUp(line)).toBe(line);
    expect(touchUp('Used Python 3.x and NumPy')).toBe('Used Python 3.x and NumPy');
  });
});

// Shapes found in 1,682 saved rewrites (audit of Dec 29). The lines are invented; each mirrors a real case.
describe('the Dec 29 audit', () => {
  it.each([
    ['Ran A/B tests on the sign-up page with designers', 'Ran AB tests on the sign-up page with designers'],
    ['Cut onboarding time by two-thirds within four months', 'Reduced onboarding time by 2/3 within four months'],
    ['Saved the city library an estimated $2 million', 'Proposed a change which saved the city library an estimated $2 million (2,000.000.00)'],
    ['Let all members book rooms in real time', 'Let 100% of members book rooms in real time'],
    ['Met 100% of sprint deadlines', 'Successfully met all sprint deadlines'],
    ['Lifted brand awareness 4 percentage points YoY', 'Lifted brand awareness by 4%pts YoY'],
    ['Integrated third-party APIs for sharing photos', 'Worked with 3rd party APIs for sharing photos'],
    ['Grew the club threefold', 'Increased the club three times'],
    ['Doubled the crew from three to six people', 'Expanded the crew from three people to six'],
    ['Kept 40% of volunteers for more than three years', 'Kept 40% of volunteers longer than three (3) years'],
    ['Led a team of 9+ tutors', 'Managed a team of nine or more tutors'],
    ['Headed growth of the outreach group', 'Was in charge of growing the outreach group'],
    ['Directed $2M in parts purchasing', 'In command of $2MM parts purchasing'],
    ['Led the turnaround of the plant', 'Provided the leadership and direction for the turnaround of the plant'],
    ['Managed the weekly stock count for 12 shops', 'Handled the weekly stock count for 12 shops'],
    ['Led new member and safety orientations', 'Performed new member and safety orientation'],
    ['Escalated issues to HR and QA teams', 'Escalated issues to Human Resources and quality assurance teams'],
    ['Ran R&D trials on new mixers', 'Ran research and development trials on new mixers'],
    ['Tracked P&L and shrink for 6 stores', 'Tracked PNL and shrink for 6 stores'],
    ['Opened New Mexico’s first mobile clinic', 'Opened the first mobile clinic in NM'],
    ['Designed a motor control center (MCC) for a 400 hp pump', 'Designed MCC for a 400 hp pump'],
    ['Brought in an additional $12,000 in revenue in May 2019', 'Revived an account which brought an additional 12,000 revenue in May of 2019'],
    ['Saved over $40,000 a year in licence costs', 'Switched vendors, which will save over $40,000 a year in licence costs'],
    ['Restored 900 pages covering 30+ years of club history', 'Restored 900 pages covering over 30 years of club history'],
    ['Reported 2018–2020 spending to the board', 'Reported 2018, 2019, and 2020 spending to the board'],
  ])('lets through what says the same: %s', (now, old) => { expect(faults(now, old, [])).toEqual([]); });
  it.each([
    ['Learned new skills in a supportive team', 'A supportive team that encourages me to learn new skills', 'claim'],
    ['Handled repetitive tasks', 'Repetitive tasks that do not challenge me or further my career', 'claim'],
    ['Had the chance to work with new tools', 'A chance to work with new tools and an opportunity to grow', 'claim'],
    ['Cut contractor costs by $50,000 by shrinking the help desk crew from 4 to 1', 'Managed the help desk crew and shrank it from 4 to 1, saving $50,000 in contractor costs', 'lost'],
    ['Booked 30 Paid Time Off requests in the HR system', 'Booked 30 Personal Time Off requests in the HR system', 'name'],
    ['Led a gap analysis with the safety committee', 'Conducted a gap analysis with the safety committee', 'lead'],
  ])('stops %s', (now, old, kind) => { expect(faults(now, old, []).some((f) => f.startsWith(kind))).toBe(true); });
  it('does not take a wish for a deed when something was done', () => {
    expect(faults('Wrote a script that sorted orders faster', 'I was looking for a faster way to sort orders, so I wrote a script', [])).toEqual([]);
  });
  it('takes out "I" and "my own" that Claude adds, and keeps the rest', () => {
    expect(ownless('Cut test time by 50% with a test framework of my own design and implementation', 'Designed a test framework')).toBe('Cut test time by 50% with a test framework');
    expect(ownless('Raised sign-ups by 10%, using a dashboard I created to track them', 'Created a dashboard')).toBe('Raised sign-ups by 10%, using a dashboard to track them');
    expect(ownless('Built my first app', 'Built my first app in Swift')).toBe('Built my first app');
    const out = keep([{ id: 'a', text: 'Wrote a suite of tests for the shop app', told: [{ id: 'f', text: 'bugs reaching customers fell by 30%', source: 'answer', topic: 'result' }] }], new Map([['a', 'Cut bugs reaching customers by 30% with a test suite of my own development']]));
    expect(out.get('a')!.words).toBe('Cut bugs reaching customers by 30% with a test suite');
  });
  it('puts back a past verb that came back in the present', () => {
    expect(keep([{ id: 'a', text: 'Assisted in building boards for four teams', told: [] }], new Map([['a', 'Assist in building boards for four teams']])).get('a')!.words).toBe('Assisted in building boards for four teams');
  });
});
