import { describe, expect, it } from 'vitest';
import { judge } from './judge';
import { answerOf, asked, plainQuestion, saysNothing, usable, TAP } from './questions';
import { jobAsks, jobCard, listFor, orderSkills } from './job';
import type { JobDetails } from '@/details/types';
import type { ResumeLine } from './reader';

const line = (id: string, text: string, kind: ResumeLine['kind'] = 'bullet', max = 110): ResumeLine => ({ id, kind, text, section: kind === 'list' ? 'skills' : 'experience', sectionName: '', entry: '', entryIndex: 0, current: false, rows: 1, room: { min: 1, max } });
const LINES = [line('b0', 'Built a robot arm controller in C++ and ROS 2.'), line('l0', 'Languages: JavaScript, SQL, Python, C++', 'list'), line('l1', 'Tools: Git, Linux, SolidWorks', 'list')];
const job = (required: string[], work: string[] = []): JobDetails => {
  const e = (text: string): JobDetails['sections']['other'][number] => ({ text, start: 0, end: 0, section: 'required' });
  return { version: 1, document: '', acquisition: 'available', authorization: [], graduation: [], compensation: { status: 'not_listed', ranges: [], passages: [] },
    sections: { required: required.map(e), responsibilities: work.map(e), preferred: [], authorization: [], compensation: [], timing: [], company: [], other: [] } };
};
const resume = { text: LINES.map((l) => l.text).join('\n'), lines: LINES };

describe('questions', () => {
  it('asks who did what when a line hides behind helping', () => {
    const text = 'Helped the team with testing.';
    expect(plainQuestion({ id: 'p0b1', text, verdict: judge(text) })).toMatchObject({ topic: 'own', line: 'p0b1' });
  });
  it.each([
    ['What was the impact and what metrics improved?', false], ['Did you use Kubernetes for this?', false], ['Did it save 30 hours?', false],
    ['What did you do? And who used it?', false], ['About how many people used the app?', true],
  ])('uses "%s": %s', (q, ok) => expect(usable(q, [], 'Made an app for shift swaps.')).toBe(ok));
  const text = 'Made an app for shift swaps.', row = { ask: '', hint: 'who used it', picks: ['Fixed swaps that got lost', 'Tested it with two managers', 'Still used by the crew'] }, more = (text: string, ask = ''): { text: string; more: string } => ({ text, more: ask });
  const card = (over: Partial<typeof row>): ReturnType<typeof asked> => asked({ id: 'b0', text, verdict: judge(text) }, 'own', { ...row, ...over, picks: (over.picks ?? row.picks).map((t) => more(t)) });
  it('offers only plain things that could be true, never a boast or a figure', () => {
    const q = card({ picks: [...row.picks, 'Improved efficiency across the team', 'Saved 40 hours a week', 'Spearheaded the rollout', 'fixed swaps that got lost', 'Yes'] });
    expect(q).toMatchObject({ ask: TAP, picks: [more('fixed swaps that got lost', 'what came of it?'), more('Tested it with two managers'), more('Still used by the crew')] });
    const boxes = asked({ id: 'b0', text, verdict: judge(text) }, 'own', { ...row, picks: [more('Fixed lost swaps', 'what was wrong?'), more('Used by the crew', 'like 40 people?'), more('Tested it first', 'in Jest?')] }).picks!;
    expect(boxes.map((b) => b.more)).toEqual(['what was wrong, and what came of it?', '', '']);
  });
  it('asks in words when there is too little to tap', () => {
    expect(card({ picks: ['Tested it with two managers'], ask: 'Was this an app or a website?' })).toMatchObject({ ask: 'Was this an app or a website?' });
    expect(card({ picks: [], ask: '' }).ask).toBe(plainQuestion({ id: 'b0', text, verdict: judge(text) }).ask);
  });
  it('makes one answer of everything tapped and typed', () => expect(answerOf([{ text: 'Fixed swaps', said: 'they got lost.' }, { text: 'Tested it', said: ' ' }], ' my boss asked ')).toBe('Fixed swaps: they got lost. Tested it. my boss asked'));
  it('never lets a hint name a tool or a number', () => {
    expect(card({ hint: 'what you made, what you used' }).hint).toBe('what you made, what you used');
    expect(card({ hint: 'such as React or Docker' }).hint).not.toMatch(/React/); expect(card({ hint: 'about 40 people used it' }).hint).not.toMatch(/40/);
  });
  it('knows when an answer says nothing', () => { expect(saysNothing('idk')).toBe(true); expect(saysNothing('Not sure.')).toBe(true); expect(saysNothing('no one but me and 3 friends')).toBe(false); });
});

describe('matching a job', () => {
  it('finds what is shown, and asks only about real gaps', () => {
    const asks = jobAsks(job(['Experience with Python and Docker', 'Java, Python or Go', 'Familiar with SolidWorks or CATIA']), resume, []);
    expect(asks.map((a) => [a.names[0], a.met])).toEqual([['Python', true], ['Docker', false], ['SolidWorks', true]]);
    expect(jobCard(asks, new Set())?.picks?.map((p) => p.text)).toEqual(['Docker']);
    expect(jobCard(asks, new Set(['docker']))).toBeNull();
  });
  it('leaves out majors, company blurbs and things nobody can answer', () => {
    const asks = jobAsks(job(['Pursuing a degree in Statistics or Computer Vision', 'Strong grasp of algorithms and data structures', 'Cable and harness assembly', 'Eligible to work with American Express', 'Experience with soldering']), resume, []);
    expect(asks.map((a) => a.names.join())).toEqual(['soldering']);
  });
  it('knows what a tool can’t be without', () => {
    const pandas = { text: 'Tools: Excel, pandas', lines: [line('l0', 'Tools: Excel, pandas', 'list')] };
    expect(jobAsks(job(['Strong Python']), pandas, [])[0]).toMatchObject({ names: ['Python'], met: true, lines: ['l0'] });
    expect(orderSkills(pandas.lines[0]!, jobAsks(job(['Strong Python']), pandas, []))?.words).toBe('Tools: pandas, Excel');
    expect(jobAsks(job(['Experience with PyTorch']), pandas, [])[0]!.met).toBe(false);
  });
  it('sees C when it stands before a chip, and moves it up', () => {
    const list = line('l0', 'Software: Verilog, C, Python', 'list'), asks = jobAsks(job(['Firmware in C on STM32']), { text: list.text, lines: [list] }, []);
    expect(asks.map((a) => a.names[0])).toContain('C');
    expect(orderSkills(list, asks)?.words).toBe('Software: C, Verilog, Python');
  });
  it('asks about everything missing on one card', () => expect(jobCard(jobAsks(job(['Docker', 'Kubernetes or Nomad', 'Terraform', 'Python']), resume, []), new Set())?.picks?.map((p) => p.text)).toEqual(expect.arrayContaining(['Docker', 'Kubernetes', 'Terraform'])));
  it('puts what the job wants first and keeps the rest', () => {
    const asks = jobAsks(job(['Strong Python and C++']), resume, []);
    expect(orderSkills(LINES[1]!, asks)).toMatchObject({ words: 'Languages: Python, C++, JavaScript, SQL', added: [] });
    expect(orderSkills(LINES[2]!, asks)).toBeNull();
  });
  it('adds a skill to the line where it belongs', () => {
    const at = listFor('Docker', LINES)!;
    expect(at.id).toBe('l1');
    expect(orderSkills(at, jobAsks(job(['Docker']), resume, []), ['Docker'])).toMatchObject({ words: 'Tools: Docker, Git, Linux, SolidWorks', added: ['Docker'] });
  });
});
