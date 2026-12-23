import { describe, expect, it } from 'vitest';
import type { Highlights } from '@/details/highlights';
import type { Profile } from '@/profile/types';
import type { PostingRowData } from '@/views/Feed/PostingRow';
import { gradFit, yearsLeft } from './grad-rule';
import { rankForYou, termIsOver } from './match';

const now = new Date('2026-12-20T12:00:00');
let n = 0;
const job = (title: string, highlights: Highlights = {}, rest: Partial<PostingRowData> = {}): PostingRowData => ({
  id: String(++n), company: `Company ${String(n)}`, company_slug: `c${String(n)}`, title, location: 'Boston, MA', locations: ['Boston, MA'], url: '', source: '',
  first_seen_at: '2026-12-15T00:00:00Z', posted_at: '2026-12-15T00:00:00Z', closed_at: null, category: 'swe', category_tags: ['swe'], term: 'summer_2027',
  eligibility: null, score: null, score_breakdown: null, compensation: null, highlights, ...rest,
});
const junior: Profile = { degree_type: 'bachelors', graduation: '2028-05', grad_window: ['2027-11', '2028-06'], current_class_year: 'unknown', work_auth: 'us_citizen',
  requires_sponsorship: false, target_categories: ['swe'], locations: [], excluded_companies: [], tiers: {}, contacts: {} };
const titles = (rows: PostingRowData[], profile: Partial<Profile> = {}, options = {}): string[] =>
  rankForYou(rows, { ...junior, ...profile }, { now, ...options }).map((item) => item.posting.title);

describe('graduation rules', () => {
  it.each([
    ['Graduating December 2027 – Spring 2028', '2028-05', 'yes'], ['Graduating December 2027 – Spring 2028', '2029-05', 'no'],
    ['Graduating 2028', '2028-05', 'yes'], ['Graduating Dec 2027 or later', '2029-05', 'yes'], ['Graduating Dec 2027 or later', '2027-05', 'no'],
    ['Graduating before August 2027', '2028-05', 'no'], ['Graduating by Spring 2028', '2028-05', 'yes'], ['Graduating after August 2027', '2028-05', 'yes'],
    ['Graduating JUNE, 2028', '2028-05', 'yes'], ['Class of 2028', '2028-05', 'yes'], ['Graduating Spring 2027 – Fall 2026', '2028-05', 'unknown'],
    ['Junior', '2028-05', 'yes'], ['Rising senior', '2028-05', 'yes'], ['Rising junior or senior', '2029-05', 'yes'], ['Senior', '2028-05', 'close'],
    ['Final year', '2029-05', 'no'], ['Sophomore or above', '2027-05', 'yes'], ['Sophomore or above', '2030-05', 'close'], ['Junior', '2026-05', 'no'],
    ['At least one semester remaining', '2028-05', 'unknown'], [undefined, '2028-05', 'unknown'], ['Junior', undefined, 'unknown'], ['Junior', 'unknown', 'unknown'],
  ])('%s for %s → %s', (rule, graduation, fit) => { expect(gradFit(rule, graduation, now)).toBe(fit); });
  it('turns the school year over in August', () => {
    expect(yearsLeft(2028 * 12 + 4, new Date('2027-07-15'))).toBe(1);
    expect(yearsLeft(2028 * 12 + 4, new Date('2027-08-15'))).toBe(0);
    expect(yearsLeft(2027 * 12 + 11, now)).toBe(1); // December 2027 belongs to the 2027–28 year
  });
});

describe('what For you leaves out', () => {
  it('drops only what the posting rules out, and keeps what it doesn’t say', () => {
    expect(titles([job('silent'), job('phd', { degrees: ['PhD'] }), job('masters', { degrees: ['MS', 'PhD'] }), job('Pharmacy', { degrees: ['PharmD'] }), job('wrong year', { grad: 'Graduating 2027' }),
      job('PhD Research Intern'), job('other field', {}, { category: 'finance', category_tags: ['finance'] })])).toEqual(['silent']);
  });
  it.each([
    ['us_citizen', false, ['citizen', 'us_person', 'no_sponsorship']], ['permanent_resident', false, ['no_sponsorship', 'us_person']],
    ['f1_opt_cpt', true, ['no_sponsorship']], ['h1b', true, []], ['unknown', false, ['citizen', 'no_sponsorship', 'us_person']],
  ])('work authorization %s', (work_auth, requires_sponsorship, allowed) => {
    const rows = (['citizen', 'us_person', 'no_sponsorship'] as const).map((auth) => job(auth, { auth }));
    expect(titles(rows, { work_auth, requires_sponsorship }).sort()).toEqual([...allowed].sort());
  });
  it('keeps "no sponsorship" and "no CPT or OPT" apart for F-1 students', () => {
    const f1 = { work_auth: 'f1_opt_cpt', requires_sponsorship: true };
    const rows = [job('refuses both', { auth: 'no_sponsorship', cpt: false, opt: false }), job('silent', { auth: 'no_sponsorship' }), job('unsaid'),
      job('takes both', { auth: 'no_sponsorship', cpt: true, opt: true }), job('cpt only', { cpt: true, opt: false }), job('no opt', { auth: 'no_sponsorship', opt: false })];
    expect(titles(rows, f1).sort()).toEqual(['cpt only', 'no opt', 'silent', 'takes both', 'unsaid']);
    expect(titles(rows, f1)[0]).toBe('takes both');
    // After graduation only OPT counts.
    const grad = [job('Engineer, New Grad', { opt: false }, { term: 'new_grad' }), job('Analyst, New Grad', { cpt: false, opt: true }, { term: 'new_grad' })];
    expect(titles(grad, { ...f1, graduation: '2027-05' })).toEqual(['Analyst, New Grad']);
    // It says nothing about anyone else.
    expect(titles([rows[0]!])).toEqual(['refuses both']);
  });
  it('knows new-grad roles from internships', () => {
    const rows = [job('Software Intern'), job('Software Engineer, New Grad', {}, { term: 'new_grad' }), job('New Grad Program Intern', {}, { term: 'new_grad' })];
    expect(titles(rows).sort()).toEqual(['New Grad Program Intern', 'Software Intern']); // graduating too late for full-time
    expect(titles(rows, { graduation: '2027-05' })[0]).toBe('Software Engineer, New Grad');
    expect(titles(rows, { graduation: '2027-05', looking_for: 'internship' })).not.toContain('Software Engineer, New Grad');
    expect(titles(rows, { graduation: '2027-05', looking_for: 'new_grad' })).toEqual(['Software Engineer, New Grad']);
  });
  it('drops finished terms, former-intern-only roles and very old postings', () => {
    expect(titles([job('Fall 2026 Intern'), job('Systems Engineer (2026 Interns Only)'), job('Intern Conversion: Analyst'), job('Intern', {}, { posted_at: '2024-01-01' }), job('Intern, Summer 2027')])).toEqual(['Intern, Summer 2027', ]);
    for (const [title, over] of [['Summer 2026 Intern', true], ['2026 Summer Intern', true], ['Intern - Fall/Winter 2026', false], ['2026-2027 Intern', false], ['2026 Software Intern', true], ['Intern', false]] as const) expect(termIsOver(title, new Date('2026-12-20')), title).toBe(over);
  });
  it('respects companies the user excluded', () => { expect(titles([job('a', {}, { company: 'ACME' }), job('b')], { excluded_companies: ['Acme'] })).toEqual(['b']); });
});

describe('what For you puts first', () => {
  it('a clear fit, then the right place, then the newest', () => {
    const rows = [job('old', {}, { posted_at: '2026-10-01' }), job('new'), job('fits', { grad: 'Graduating 2028' }), job('place', {}, { locations: ['Austin, TX'], location: 'Austin, TX' })];
    expect(titles(rows)).toEqual(['fits', 'new', 'place', 'old']);
    expect(titles(rows, { locations: ['Austin, TX'] })[0]).toBe('place');
    expect(titles(rows, { locations: ['US'] })).toEqual(titles(rows));
  });
  it('shows the city the person asked for first', () => {
    const [first] = rankForYou([job('x', {}, { locations: ['Toronto, Canada', 'Austin, TX', 'Boston, MA'] })], { ...junior, locations: ['TX'] }, { now });
    expect(first?.posting.locations).toEqual(['Austin, TX', 'Toronto, Canada', 'Boston, MA']);
  });
  it('falls back on what the community list says when the description is silent', () => {
    expect(titles([job('a', {}, { listed: { degrees: ['PhD'] } }), job('b', {}, { listed: { auth: 'citizen' } }), job('c', { degrees: ['BS'] }, { listed: { degrees: ['PhD'] } })], { work_auth: 'h1b' })).toEqual(['c']);
  });
  it('gives reasons it can stand behind', () => {
    const [first] = rankForYou([job('x', { grad: 'Junior', auth: 'sponsorship' })], { ...junior, requires_sponsorship: true, work_auth: 'h1b', locations: ['MA'] }, { now });
    expect(first?.match.reasons).toEqual(['MA', 'Sponsors visas', 'Fits your graduation']);
  });
  it('doesn’t let one company fill the top, and lifts companies the user watches', () => {
    const many = Array.from({ length: 5 }, (_, i) => job(`Big ${String(i)}`, {}, { company: 'Big' }));
    expect(titles([...many, job('Small', {}, { posted_at: '2026-12-12' })]).indexOf('Small')).toBeLessThan(3);
    expect(titles([job('a'), job('b', {}, { company: 'Watched' })], {}, { watched: new Set(['watched']) })[0]).toBe('b');
  });
  it('lets roles picked in Filters replace the profile’s', () => {
    expect(titles([job('f', {}, { category: 'finance', category_tags: ['finance'] })], {}, { anyRole: true })).toEqual(['f']);
  });
});
