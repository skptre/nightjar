import { describe, expect, it } from 'vitest';
import { check, numbers, tidy, type Fact } from './verify';
const answer = (text: string, topic: Fact['topic'] = 'size'): Fact => ({ id: 'a1', text, source: 'answer', topic: topic! });
const kinds = (now: string, before: string, ...facts: Fact[]): string[] => check(now, before, facts).map((i) => `${i.kind}:${i.what}`);
const APP = 'Made an app for shift swaps.', SCRIPTS = 'Worked on Python scripts for the robot’s sensor data.';

describe('the honesty check', () => {
  it('passes wording its facts support', () => {
    expect(kinds('Built a shift-swap app that about 40 people used.', APP, answer('about 40 people used it'))).toEqual([]);
    expect(kinds('Wrote Python scripts that clean the robot’s sensor data.', SCRIPTS, answer('I wrote the scripts that clean the data', 'own'))).toEqual([]);
    expect(kinds('Cut build time from 42 to 9 minutes by caching Docker layers.', 'Worked with Docker to cache layers, build went from 42 to 9 minutes.', answer('i did it myself', 'own'))).toEqual([]);
  });
  it.each([
    ['a made-up number', 'Built a shift-swap app that 40 people used.', 'number:40'],
    ['a made-up percentage', 'Built a shift-swap app, 30% faster.', 'number:30%'],
    ['a made-up tool', 'Built a shift-swap app in React.', 'tool:React'],
    ['a made-up place', 'Built a shift-swap app for Marriott.', 'name:Marriott'],
    ['a made-up result', 'Built a shift-swap app that improved scheduling.', 'result:improved'],
    ['made-up leadership', 'Led work on an app for shift swaps.', 'lead:Led'],
    ['made-up reach', 'Built a real-time app for shift swaps.', 'claim:real-time'],
    ['sales talk', 'Built a robust app for shift swaps.', 'hype:robust'],
  ])('catches %s', (_, now, issue) => expect(kinds(now, APP)).toContain(issue));
  it('keeps "about", and does not round up', () => {
    const f = answer('maybe around 40 people');
    expect(kinds('Built a shift-swap app that 40 people used.', APP, f)).toContain('limit:about 40');
    expect(kinds('Built a shift-swap app that over 40 people used.', APP, answer('40 people'))).toContain('number:over 40');
    expect(kinds('Built a shift-swap app that 50 people used.', APP, answer('10 to 50 people'))).toContain('limit:50 is one end of a range');
    expect(kinds('Built a shift-swap app that 10 to 50 people used.', APP, answer('10 to 50 people'))).toEqual([]);
  });
  it('does not turn helping into doing without an answer', () => {
    expect(kinds('Wrote Python scripts for the robot’s sensor data.', SCRIPTS)).toContain('limit:Worked on');
    expect(kinds('Designed a brake mount.', 'Designed a brake mount with a team of four.')).toContain('limit:team');
  });
  it('keeps limits people put on their own work', () => {
    expect(kinds('Built a drone controller in C++.', 'Built a prototype drone controller in C++.')).toContain('limit:prototype');
    expect(kinds('Built a shift-swap app used by the kitchen.', APP, answer('it was just a prototype the kitchen used', 'result'))).toContain('limit:prototype');
  });
  it('never loses a number or tool that was already there', () => {
    expect(kinds('Wrote scripts for the robot’s sensor data.', SCRIPTS, answer('I wrote them', 'own'))).toContain('lost:Python');
    expect(kinds('Tested brake pads.', 'Tested 12 brake pads.')).toContain('lost:12');
  });
  it('refuses wording that wandered off', () => expect(kinds('Built an app giving kitchen managers clear visibility into staffing gaps before busy weekends.', APP).some((k) => k.startsWith('drift'))).toBe(true));
  it('reads numbers however they are written', () => {
    expect(numbers('forty people, 1,200 rows, 3k users, $2.5 million, 15 percent').map((n) => [n.value, n.unit])).toEqual([[40, ''], [1200, ''], [3000, ''], [2500000, '$'], [15, '%']]);
  });
  it('straightens habits', () => expect(tidy("built a **thing** — it's good", 'Made a thing.')).toBe('Built a thing, it’s good.'));
});
