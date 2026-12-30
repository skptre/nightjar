import { describe, expect, it } from 'vitest';
import { askLabel, band, showsOf } from './labels';

describe('askLabel', () => {
  it('names the tools when an ask names a few', () => {
    expect(askLabel({ text: 'Experience with Python and SQL' })).toBe('Python, SQL');
  });
  it('drops the lead-in and keeps the point', () => {
    expect(askLabel({ text: 'Strong understanding of data structures and algorithms' })).toBe('Data structures and algorithms');
    expect(askLabel({ text: 'Familiarity with financial statements, such as balance sheets and income statements' })).toBe('Financial statements');
  });
  it('cuts a long ask at a word', () => {
    const label = askLabel({ text: 'Knowledge of manufacturing processes for sheet metal parts used in heavy industrial equipment assemblies' });
    expect(label.length).toBeLessThanOrEqual(53);
    expect(label.endsWith('…')).toBe(true);
  });
});
describe('band', () => {
  it('splits scores into four plain bands', () => {
    expect([band(85), band(60), band(35), band(10)]).toEqual(['strong', 'good', 'fair', 'low']);
  });
});
import { haveLabel } from './labels';
describe('haveLabel', () => {
  it('names only the choices the person has', () => {
    const fit = { ask: { text: 'Familiarity with C++, C#, Java or Python', kind: 'must' as const }, credit: 1, level: 'shown' as const, line: 0, via: 'tool' as const };
    expect(haveLabel(fit, [{ text: 'Built a robot in C++ and Python', where: 'work' }])).toEqual(['C++', 'Python']);
  });
});

describe('showsOf', () => {
  it('says one ask naturally', () => {
    expect(showsOf(1, 1)).toBe('shows the one thing it asks for');
    expect(showsOf(0, 1)).toBe('doesn’t show the one thing it asks for');
    expect(showsOf(3, 5)).toBe('shows 3 of the 5 things it asks for');
  });
});
