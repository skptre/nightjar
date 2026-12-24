import { describe, expect, it } from 'vitest';
import { judge } from './judge';
import { plainQuestion, saysNothing, usable } from './questions';
import { jobAsks, jobQuestions, listFor, orderSkills } from './job';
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
  it('knows when an answer says nothing', () => { expect(saysNothing('idk')).toBe(true); expect(saysNothing('Not sure.')).toBe(true); expect(saysNothing('no one but me and 3 friends')).toBe(false); });
});

describe('matching a job', () => {
  it('finds what is shown, and asks only about real gaps', () => {
    const asks = jobAsks(job(['Experience with Python and Docker', 'Java, Python or Go', 'Familiar with SolidWorks or CATIA']), resume, []);
    expect(asks.map((a) => [a.names[0], a.met])).toEqual([['Python', true], ['Docker', false], ['SolidWorks', true]]);
    expect(jobQuestions(asks, new Set()).map((q) => q.skill)).toEqual(['Docker']);
    expect(jobQuestions(asks, new Set(['docker']))).toEqual([]);
  });
  it('leaves out majors, company blurbs and things nobody can answer', () => {
    const asks = jobAsks(job(['Pursuing a degree in Statistics or Computer Vision', 'Strong grasp of algorithms and data structures', 'Cable and harness assembly', 'Eligible to work with American Express', 'Experience with soldering']), resume, []);
    expect(asks.map((a) => a.names.join())).toEqual(['soldering']);
  });
  it('asks two things at most', () => expect(jobQuestions(jobAsks(job(['Docker', 'Kubernetes', 'Terraform', 'Ansible']), resume, []), new Set())).toHaveLength(2));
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
