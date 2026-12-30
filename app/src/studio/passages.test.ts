import { describe, expect, it } from 'vitest';
import type { Material } from './materials';
import { guessEntry, passagesFor, sentences } from './passages';

const mat = (text: string, entry = '', name = 'Report.pdf'): Material => ({ id: name, name, kind: 'pdf', entry, text, added: '' });
const REPORT = `Abstract. We present a low-cost robotic gripper for sorting recycling.
Introduction. Sorting by hand is slow. Prior systems [3] cost over $20,000.
Methods. The gripper uses a camera and a suction cup. The learning rate was set to 0.001 for 40 epochs.
Results. Our gripper sorted 1,200 items per hour with 94% accuracy, up from 61% for the baseline classifier.
Table 2: 0.91 0.88 0.93 0.87 0.90 0.89
Conclusion. The prototype cut sorting cost by 38% at the campus recycling center.`;
const HOMEWORK = `Kant argues that duty comes from reason alone. The categorical imperative asks whether a maxim could be universal law.
Mill replies that the greatest happiness for the greatest number decides what is right, and Bentham counted 7 dimensions of pleasure.`;
const ENTRIES = [
  { entry: 'Robotics Club · Gripper project', lines: ['Built a robotic gripper with a camera to sort recycling'] },
  { entry: 'Campus Dining · Student Developer', lines: ['Made an app for shift swaps', 'Fixed bugs in the online menu'] },
];

describe('reading their files', () => {
  it('splits text into sentences', () => {
    expect(sentences('One thing. Another thing! A third?')).toEqual(['One thing.', 'Another thing!', 'A third?']);
  });
  it('guesses which job a file is about, and says not sure when it can’t tell', () => {
    expect(guessEntry(REPORT, ENTRIES)).toBe('Robotics Club · Gripper project');
    expect(guessEntry(HOMEWORK, ENTRIES)).toBe('');
  });
  it('finds the result of the work, not its settings, tables or others’ numbers', () => {
    const got = passagesFor({ text: 'Built a robotic gripper with a camera to sort recycling', entry: 'Robotics Club · Gripper project' }, [mat(REPORT, 'Robotics Club · Gripper project')]);
    expect(got[0]!.text).toMatch(/94% accuracy|38%/);
    expect(got.some((p) => /learning rate|Table 2|\$20,000/.test(p.text))).toBe(false);
  });
  it('ignores a file about something else', () => {
    expect(passagesFor({ text: 'Built a robotic gripper with a camera to sort recycling', entry: 'Robotics Club · Gripper project' }, [mat(HOMEWORK)])).toEqual([]);
  });
  it('offers nothing the line already says', () => {
    const got = passagesFor({ text: 'Built a gripper that sorted 1,200 items an hour at 94% accuracy and cut cost 38%', entry: 'Robotics Club · Gripper project' }, [mat(REPORT, 'Robotics Club · Gripper project')]);
    expect(got.every((p) => !/94%/.test(p.text) || /61%/.test(p.text))).toBe(true);
  });
  it('only looks in files about this job or unplaced ones', () => {
    expect(passagesFor({ text: 'Made an app for shift swaps', entry: 'Campus Dining · Student Developer' }, [mat(REPORT, 'Robotics Club · Gripper project')])).toEqual([]);
  });
});
