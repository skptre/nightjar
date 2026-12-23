import { describe, expect, it } from 'vitest';
import { authLabel, parseHighlights, permissionNote, payLine, payTag, whoCanApply } from './highlights';

describe('parseHighlights', () => {
  it('keeps well-formed fields', () => {
    const h = parseHighlights({
      responsibilities: ['Build services'], looks_for: ['Experience with SQL'], grad: 'Graduating 2028',
      degrees: ['BS', 'MS'], majors: ['computer science'], auth: 'no_sponsorship', mode: 'hybrid',
      pay: { min: 40, max: 48, unit: 'hour', estimated: false },
    });
    expect(h).toEqual({
      responsibilities: ['Build services'], looks_for: ['Experience with SQL'], grad: 'Graduating 2028',
      degrees: ['BS', 'MS'], majors: ['computer science'], auth: 'no_sponsorship', mode: 'hybrid',
      pay: { min: 40, max: 48, unit: 'hour' },
    });
  });

  it('drops anything malformed instead of showing it', () => {
    const h = parseHighlights({
      responsibilities: 'not a list', looks_for: [1, '', 'Real line'], auth: 'whatever', mode: 'moon',
      pay: { min: 50, max: 10, unit: 'hour' }, degrees: [],
    });
    expect(h).toEqual({ looks_for: ['Real line'] });
  });

  it('accepts the JSON text SQLite hands back, and nothing at all', () => {
    expect(parseHighlights('{"mode":"remote"}')).toEqual({ mode: 'remote' });
    expect(parseHighlights('not json')).toBeNull();
    expect(parseHighlights(null)).toBeNull();
    expect(parseHighlights({})).toBeNull();
  });

  it('caps each list at its display size', () => {
    const h = parseHighlights({ responsibilities: ['a', 'b', 'c'], looks_for: ['1', '2', '3', '4'] });
    expect(h?.responsibilities).toHaveLength(2);
    expect(h?.looks_for).toHaveLength(3);
  });
});

describe('pay', () => {
  it('formats the list tag and the sheet line', () => {
    expect(payTag({ min: 45, max: 55, unit: 'hour' })).toBe('$45–55/hr');
    expect(payTag({ min: 57, max: 57, unit: 'hour' })).toBe('$57/hr');
    expect(payTag({ min: 95000, max: 110000, unit: 'year' })).toBe('$95K–110K/yr');
    expect(payTag({ min: 6500, max: 8500, unit: 'month' })).toBe('$6.5K–8.5K/mo');
    expect(payLine({ min: 42.75, max: 42.75, unit: 'hour' })).toBe('$42.75 an hour');
  });

  it('shows nothing when there is no pay', () => {
    expect(payTag(undefined)).toBeNull();
    expect(payLine(undefined)).toBeNull();
  });
});

describe('who can apply', () => {
  it('fits degree, majors and graduation on one line, and is silent when the posting is', () => {
    expect(whoCanApply({ degrees: ['BS', 'MS'], majors: ['computer science', 'statistics'], grad: 'Graduating Dec 2027 – Jun 2028' }))
      .toBe('BS/MS · Computer Science, Statistics · Graduating Dec 2027 – Jun 2028');
    expect(whoCanApply({ majors: ['computer science', 'physics', 'math', 'statistics', 'economics'] })).toBe('Computer Science, Physics, Math +2');
    expect(whoCanApply({ looks_for: ['Python'] })).toBeNull();
    expect(whoCanApply(null)).toBeNull();
  });
  it('flags only the rules that can rule someone out', () => {
    expect(authLabel('citizen')).toEqual({ text: 'US citizens only', warn: true });
    expect(authLabel('sponsorship')?.warn).toBe(false);
    expect(authLabel(undefined)).toBeNull();
  });
});

describe('visa rules', () => {
  it('says what the posting says about CPT and OPT, apart from sponsorship', () => {
    expect(permissionNote({ auth: 'no_sponsorship' })).toEqual({ text: 'No visa sponsorship', warn: true });
    expect(permissionNote({ auth: 'no_sponsorship', cpt: false, opt: false })?.text).toBe('No visa sponsorship · CPT and OPT not accepted');
    expect(permissionNote({ cpt: true, opt: true })).toEqual({ text: 'CPT and OPT accepted', warn: false });
    expect(permissionNote({ cpt: true, opt: false })?.text).toBe('CPT accepted, OPT not accepted');
    expect(permissionNote({ opt: false })?.text).toBe('OPT not accepted');
    expect(permissionNote({ auth: 'citizen', cpt: false, opt: false })?.text).toBe('US citizens only');
    expect(permissionNote({ grad: 'Junior' })).toBeNull();
  });
  it('reads only real yes or no values', () => {
    expect(parseHighlights({ cpt: false, opt: 'no' })).toEqual({ cpt: false });
  });
});
