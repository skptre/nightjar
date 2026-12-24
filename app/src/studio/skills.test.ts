import { describe, expect, it } from 'vitest';
import { findSkills } from './skills';
const names = (t: string): string[] => findSkills(t).map((s) => s.name);
describe('finding skills', () => {
  it('knows other spellings', () => expect(names('Built with ReactJS, k8s and Postgres; FEA in Solid Works')).toEqual(['React', 'PostgreSQL', 'FEA', 'SolidWorks']));
  it('reads one-letter languages only in company', () => {
    expect(names('Languages: C, C++, R, Go, Java')).toEqual(['C', 'C++', 'R', 'Go', 'Java']);
    expect(names('Section C covers what R stands for. Go to the desk.')).toEqual([]);
  });
  it('is not fooled by ordinary words', () => {
    expect(names('We excel at swift service, can react to change, express interest and rust never sleeps')).toEqual([]);
    expect(names('You can go far here, with a notion of unity and an Eagle eye.')).toEqual([]);
  });
  it('does not find a name inside another', () => {
    expect(names('JavaScript')).toEqual(['JavaScript']);
    expect(names('SystemVerilog testbench')).toEqual(['SystemVerilog']);
    expect(names('C++ and C#')).toEqual(['C++', 'C#']);
  });
});
