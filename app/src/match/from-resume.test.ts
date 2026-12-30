import { describe, expect, it } from 'vitest';
import { fromResume } from './from-resume';

const NOW = new Date('2026-12-28');
describe('fromResume', () => {
  it('reads the degree and when it ends', () => {
    expect(fromResume([], 'Education\nLakeview State University\nB.S. Mechanical Engineering, Expected May 2028\nGPA 3.6', NOW)).toEqual({ degree: 'bachelors', graduation: '2028-05', roles: ['mechE'] });
    expect(fromResume([], 'Carnegie Mellon University — M.S. in Robotics, December 2027', NOW)).toEqual({ degree: 'masters', graduation: '2027-12' });
  });
  it('leaves out what it can’t read plainly', () => {
    expect(fromResume([], 'Experience\nBarista, Copper Finch Coffee, May 2025', NOW)).toEqual({});
    expect(fromResume([], 'University of Somewhere, Bachelor of Arts, May 2019', NOW)).toEqual({ degree: 'bachelors' });
  });
  it('suggests the kinds of role it fits best once enough jobs are scored', () => {
    const fits = new Map(Array.from({ length: 60 }, (_, i) => [`j${String(i)}`, { score: i < 30 ? 80 : 20, counted: 5 } as never]));
    const cat = (id: string) => (Number(id.slice(1)) < 20 ? 'hardware' : Number(id.slice(1)) < 30 ? 'swe' : 'finance') as never;
    expect(fromResume([], '', NOW, fits, cat).roles).toEqual(['hardware', 'swe']);
  });
});

describe('roles from the major', () => {
  it('puts the major first, then what the resume fits best', () => {
    const fits = new Map(Array.from({ length: 60 }, (_, i) => [`j${String(i)}`, { score: 80, counted: 5 } as never]));
    const got = fromResume([], 'Loyola Marymount University\nBachelor of Science, Computer Science; Minor: Psychology, May 2028', NOW, fits, () => 'marketing' as never);
    expect(got.roles).toEqual(['swe', 'data-ml', 'marketing']);
  });
});
