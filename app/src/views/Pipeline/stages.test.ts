import { expect, it } from 'vitest';
import { nextDate, realSteps } from './stages';

const row = (status: string, next: string | null, deadline: string | null) => ({ status, next_action_at: next, deadline });
it('counts a closing date only until the application is sent', () => {
  expect(nextDate(row('saved', null, '2027-01-05'))).toEqual({ at: '2027-01-05', kind: 'deadline' });
  expect(nextDate(row('applied', null, '2027-01-05'))).toBeNull();
  expect(nextDate(row('applied', '2027-01-09', '2027-01-05'))).toEqual({ at: '2027-01-09', kind: 'next' });
});
it('goes by whichever of the two comes first', () => {
  expect(nextDate(row('saved', '2027-01-09', '2027-01-05'))?.kind).toBe('deadline');
  expect(nextDate(row('saved', '2027-01-02', '2027-01-05'))?.kind).toBe('next');
});
it('asks nothing of a closed application', () => { expect(nextDate(row('rejected', '2027-01-09', null))).toBeNull(); });

it('leaves a stage picked by mistake out of the history', () => {
  const at = (status: string, time: string) => ({ status, at: `2026-12-05T${time}:00Z` });
  expect(realSteps([at('applied', '10:00'), at('rejected', '12:00'), at('applied', '12:01'), at('oa', '18:00')]).map((step) => step.status)).toEqual(['applied', 'oa']);
});
