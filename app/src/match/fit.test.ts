import { expect, it } from 'vitest';
import type { Highlights } from '@/details/highlights';
import type { Profile } from '@/profile/types';
import type { PostingRowData } from '@/views/Feed/PostingRow';
import { explainFit, FITS_GRADUATION, forYou, leftOut } from './match';

const now = new Date('2026-12-20T12:00:00');
let n = 0;
const job = (highlights: Highlights = {}, rest: Partial<PostingRowData> = {}): PostingRowData => ({
  id: String(++n), company: 'Acme', company_slug: 'acme', title: 'Intern', location: 'Boston, MA', locations: ['Boston, MA'], url: '', source: '',
  first_seen_at: '2026-12-15T00:00:00Z', posted_at: '2026-12-15T00:00:00Z', closed_at: null, category: 'swe', category_tags: ['swe'], term: 'summer_2027',
  eligibility: null, score: null, score_breakdown: null, compensation: null, highlights, ...rest,
});
const citizen: Profile = { degree_type: 'bachelors', graduation: '2028-05', grad_window: ['2027-11', '2028-06'], current_class_year: 'unknown', work_auth: 'us_citizen',
  requires_sponsorship: false, target_categories: ['swe'], locations: [], excluded_companies: [], tiers: {}, contacts: {} };
const student: Profile = { ...citizen, work_auth: 'f1_opt_cpt', requires_sponsorship: true };

it('names every obstacle, once each', () => {
  const fit = explainFit(job({ auth: 'citizen', grad: 'Graduating 2027', degrees: ['PhD'] }), student, { now });
  expect(fit.against).toHaveLength(3);
  expect(new Set(fit.against).size).toBe(3);
});
it('mentions a silent posting only to someone who needs a visa', () => {
  expect(explainFit(job(), student, { now }).ask).toMatch(/CPT or OPT/);
  expect(explainFit(job(), citizen, { now }).ask).toBeNull();
  expect(explainFit(job({ cpt: true }), student, { now }).ask).toBeNull();
});
it('says when the graduation date matches', () => {
  expect(explainFit(job({ grad: 'Graduating 2028' }), citizen, { now })).toMatchObject({ against: [], good: expect.arrayContaining([FITS_GRADUATION]) });
});
it('accounts for every job: shown or left out for a reason', () => {
  const rows = [job(), job({ auth: 'citizen' }), job({ degrees: ['PhD'] }), job({}, { category: 'finance', category_tags: ['finance'] }), job({ grad: 'Graduating 2027' })];
  const shown = forYou(rows, student, { now }).length, out = leftOut(rows, student, { now });
  expect(shown + out.length).toBe(rows.length);
  expect(out.map((item) => item.why).sort()).toEqual(['auth', 'degree', 'graduation', 'role']);
});
it('keeps to the chosen places only when asked to', () => {
  const rows = [job(), job({}, { location: 'Austin, TX', locations: ['Austin, TX'] })];
  expect(forYou(rows, { ...citizen, locations: ['Boston'] }, { now })).toHaveLength(2);
  expect(forYou(rows, { ...citizen, locations: ['Boston'], only_locations: true }, { now })).toHaveLength(1);
});
