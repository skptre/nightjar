import { describe, expect, it } from 'vitest';
import type { Word } from '@/studio/pdf/pdf-text';
import { compareWords } from './stage';

const words = (text: string): Word[] => text.split(' ').map((t) => ({ text: t }) as Word);
const read = (a: string, b: string, list = false): string => compareWords(words(a), words(b), list)
  .map((m) => m.kind === 'same' ? m.to.text : m.kind === 'del' ? `-${m.from.text}` : `+${m.to.text}`).join(' ');

describe('what moves when a line changes', () => {
  it('keeps shared words in place and swaps only the rest', () => {
    expect(read('Worked on Python scripts for sensor data.', 'Wrote Python scripts that clean sensor data.')).toBe('-Worked -on +Wrote Python scripts -for +that +clean sensor data.');
  });
  it('treats a reordered skill as moved, not deleted and typed again', () => {
    const moves = compareWords(words('JavaScript, SQL, Python, C++'), words('C++, Python, JavaScript, SQL'), true);
    expect(moves.every((m) => m.kind === 'same')).toBe(true);
    expect(moves.map((m) => m.kind === 'same' ? m.to.text : '')).toEqual(['C++,', 'Python,', 'JavaScript,', 'SQL']);
  });
  it('does nothing to a line that stays the same', () => expect(read('Built a robot.', 'Built a robot.')).toBe('Built a robot.'));
});
