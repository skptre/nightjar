import { describe, expect, it } from 'vitest';
import { covered, findSkills, withMeant } from './skills';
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

it('knows regression testing from regression', () => {
  expect(names('Write Python or Bash for regression testing')).not.toContain('regression');
  expect(names('Run unit, integration and regression tests')).not.toContain('regression');
  expect(names('Built a linear regression model')).toContain('regression');
  expect(names('Experience with regression and time series')).toContain('regression');
});

describe('tools outside software', () => {
  const names = (t: string): string[] => findSkills(t).map((s) => s.name);
  it('reads a slash list, and keeps names that hold a slash', () => {
    expect(names('Microsoft Word/Excel/PowerPoint')).toEqual(expect.arrayContaining(['Word', 'Excel', 'PowerPoint']));
    expect(names('Set up CI/CD with GitHub Actions')).toContain('CI/CD');
    expect(names('Ran A/B testing on the signup page')).toContain('A/B testing');
  });
  it('counts Excel, Word or PowerPoint toward Microsoft Office', () => {
    expect(covered('Microsoft Office', ['Excel'])).toBe(true);
    expect(names('Be proficient in Microsoft Office Suite')).toContain('Microsoft Office');
  });
  it('knows civil and lab tools', () => {
    expect(names('Experience using AutoCAD Civil 3D, SAP2000 or ETABS')).toEqual(expect.arrayContaining(['Civil 3D', 'SAP2000', 'ETABS']));
    expect(names('Knowledge of Esri ArcPro GIS')).toEqual(expect.arrayContaining(['ArcGIS', 'GIS']));
    expect(withMeant(['ArcGIS']).has('GIS')).toBe(true);
    expect(names('Ran HPLC and qPCR assays under GMP')).toEqual(expect.arrayContaining(['HPLC', 'PCR', 'GMP']));
  });
  it('leaves ordinary words alone', () => {
    expect(names('Your word is your bond. The outlook is good.')).toEqual([]);
    expect(names('Worked with teams across the company')).toEqual([]);
  });
});
