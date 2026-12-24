import { describe, expect, it } from 'vitest';
import { isBetter, judge } from './judge';

describe('judging a line', () => {
  it.each([
    'Cut nightly build time from 42 to 9 minutes by caching Docker layers in GitHub Actions.',
    'Designed a brake pedal box in SolidWorks that passed 2,000 N load tests and saved 310 g over last year’s car.',
    'Built a DCF model in Excel for 6 mid-cap retailers, used by two analysts in their quarterly pitch.',
    'Payments API: Wrote a retry queue in Go that recovered 1,200 failed charges in its first month.',
    'Routed a 4-layer PCB in KiCad for the flight computer and brought it up on the first spin, replacing a $300 module.',
  ])('leaves a strong line alone: %s', (t) => expect(judge(t).call).toBe('good'));
  it.each([
    ['Worked on Python scripts for the robot’s sensor data.', 'own'],
    ['Helped other students in the lab with the codebase.', 'own'],
    ['Made an app for shift swaps.', 'result'],
    ['Wrote tests for navigation code.', 'size'],
    ['Responsible for various tasks in the machine shop.', 'result'],
  ])('asks when only the person knows: %s', (t, missing) => { const v = judge(t); expect(v.call).toBe('ask'); expect(v.missing).toContain(missing); });
  it.each([
    'Successfully utilized Python in order to parse 40 GB of flight logs, reducing review time by 3 hours.',
    'Was given the task of rebuilding the wind tunnel mount in SolidWorks, which cut setup from 2 hours to 20 minutes.',
  ])('rewords when the substance is there: %s', (t) => expect(judge(t).call).toBe('reword'));
  it('wants a real step up', () => {
    expect(isBetter('Made an app for shift swaps.', 'Built a shift-swap app that about 40 coworkers used every week.')).toBe(true);
    expect(isBetter('Built a shift-swap app that about 40 coworkers used.', 'Developed a shift-swap app that about 40 coworkers used.')).toBe(false);
    expect(isBetter('Wrote tests for navigation code.', 'Leveraged robust testing for navigation code.')).toBe(false);
  });
});
