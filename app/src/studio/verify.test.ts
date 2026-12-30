import { describe, expect, it } from 'vitest';
import { check, craft, numbers, tidy, unsure, type Fact } from './verify';
const answer = (text: string, topic: Fact['topic'] = 'size'): Fact => ({ id: 'a1', text, source: 'answer', topic: topic! });
const kinds = (now: string, before: string, ...facts: Fact[]): string[] => check(now, before, facts).map((i) => `${i.kind}:${i.what}`);
const APP = 'Made an app for shift swaps.', SCRIPTS = 'Worked on Python scripts for the robot’s sensor data.';

describe('the honesty check', () => {
  it('passes wording its facts support', () => {
    expect(kinds('Built a shift-swap app that about 40 people used.', APP, answer('about 40 people used it'))).toEqual([]);
    expect(kinds('Wrote Python scripts that clean the robot’s sensor data.', SCRIPTS, answer('I wrote the scripts that clean the data', 'own'))).toEqual([]);
    expect(kinds('Cut build time from 42 to 9 minutes by caching Docker layers.', 'Worked with Docker to cache layers, build went from 42 to 9 minutes.', answer('i did it myself', 'own'))).toEqual([]);
  });
  it.each([
    ['a made-up number', 'Built a shift-swap app that 40 people used.', 'number:40'],
    ['a made-up percentage', 'Built a shift-swap app, 30% faster.', 'number:30%'],
    ['a made-up tool', 'Built a shift-swap app in React.', 'tool:React'],
    ['a made-up place', 'Built a shift-swap app for Marriott.', 'name:Marriott'],
    ['a made-up result', 'Built a shift-swap app that improved scheduling.', 'result:improved'],
    ['made-up leadership', 'Led work on an app for shift swaps.', 'lead:Led'],
    ['made-up reach', 'Built a real-time app for shift swaps.', 'claim:real-time'],
    ['sales talk', 'Built a robust app for shift swaps.', 'hype:robust'],
  ])('catches %s', (_, now, issue) => expect(kinds(now, APP)).toContain(issue));
  it('keeps "about", and does not round up', () => {
    const f = answer('maybe around 40 people');
    expect(kinds('Built a shift-swap app that 40 people used.', APP, f)).toContain('limit:about 40');
    expect(kinds('Built a shift-swap app that over 40 people used.', APP, answer('40 people'))).toContain('number:over 40');
    expect(kinds('Built a shift-swap app that 50 people used.', APP, answer('10 to 50 people'))).toContain('limit:50 is one end of a range');
    expect(kinds('Built a shift-swap app that 10 to 50 people used.', APP, answer('10 to 50 people'))).toEqual([]);
  });
  it('does not turn helping into doing without an answer', () => {
    expect(kinds('Wrote Python scripts for the robot’s sensor data.', SCRIPTS)).toContain('limit:Worked on');
    expect(kinds('Designed a brake mount.', 'Designed a brake mount with a team of four.')).toContain('limit:team');
  });
  it('keeps limits people put on their own work', () => {
    expect(kinds('Built a drone controller in C++.', 'Built a prototype drone controller in C++.')).toContain('limit:prototype');
    expect(kinds('Built a shift-swap app used by the kitchen.', APP, answer('it was just a prototype the kitchen used', 'result'))).toContain('limit:prototype');
  });
  it('never loses a number or tool that was already there', () => {
    expect(kinds('Wrote scripts for the robot’s sensor data.', SCRIPTS, answer('I wrote them', 'own'))).toContain('lost:Python');
    expect(kinds('Tested brake pads.', 'Tested 12 brake pads.')).toContain('lost:12');
  });
  it('refuses wording that wandered off', () => expect(kinds('Built an app giving kitchen managers clear visibility into staffing gaps before busy weekends.', APP).some((k) => k.startsWith('drift'))).toBe(true));
  it('lets a result be told in plainer words than the answer used', () => {
    expect(kinds('Cut hosting costs 10% by moving the site.', 'Worked on the site.', answer('i moved the site, costs down 10%', 'own'))).toEqual([]);
    expect(kinds('Cut sign-off from two weeks to five days.', 'Worked on sign-off.', answer('two weeks before, five days after i moved it', 'own'))).toEqual([]);
    expect(kinds('Handled Wi-Fi tickets.', 'Worked the help desk.', answer('i did the wifi tickets', 'own'))).toEqual([]);
  });
  it('still wants to be told that anything changed at all', () => {
    expect(kinds('Cut hosting costs by moving the site.', 'Worked on the site.', answer('i moved the site', 'own'))).toContain('result:Cut');
    expect(kinds('Built a shift-swap app that 40 people used.', APP, answer('just a prototype, 40 people used it', 'own')).some((k) => k.startsWith('limit'))).toBe(true);
  });
  it('lets a tool stand for what it is made of, never the other way', () => {
    expect(kinds('Analyzed bus delays in Python with pandas.', 'Analyzed bus delays with pandas.')).toEqual([]);
    expect(kinds('Analyzed bus delays in Python with pandas.', 'Analyzed bus delays in Python.')).toContain('tool:pandas');
  });
  it('allows the exact tool in place of the broad one', () => {
    expect(kinds('Predicted house prices with gradient boosting.', 'Predicted house prices with machine learning.', answer('gradient boosting', 'how'))).toEqual([]);
    expect(kinds('Predicted house prices.', 'Predicted house prices with machine learning.')).toContain('lost:machine learning');
  });
  it('prefers the wording that tells more, in a surer voice', () => {
    const f = [answer('10 minutes long, i filmed it and edited it, 3 classes still use it', 'own')], of = (w: string): number => craft(w, 'Created a documentary.', f);
    expect(of('Filmed and edited a 10-minute documentary that 3 classes still use.')).toBeLessThan(of('Filmed and edited a 10-minute documentary.'));
    expect(of('Filmed and edited a 10-minute documentary.')).toBeLessThan(of('Made a 10-minute documentary, filming and editing it.'));
  });
  it('reads "within 24 hours" as 24 hours', () => expect(kinds('Built a 24-hour hackathon prototype.', 'Participated in hackathon.', answer('built the prototype within the 24 hours', 'own'))).toEqual([]));
  it('reads numbers however they are written', () => {
    expect(numbers('forty people, 1,200 rows, 3k users, $2.5 million, 15 percent').map((n) => [n.value, n.unit])).toEqual([[40, ''], [1200, ''], [3000, ''], [2500000, '$'], [15, '%']]);
  });
  it('straightens habits', () => expect(tidy("built a **thing** — it's good", 'Made a thing.')).toBe('Built a thing, it’s good.'));
});

describe('what the rules leave to the second look', () => {
  const said = (text: string): Fact => ({ id: 'a1', text, source: 'answer', line: 'b1', topic: 'what' });
  it('takes "daily" for "day-to-day", and "so no …" for something avoided', () => {
    expect(check('Ran daily work for four developers.', 'Managed developers.', [said('ran the day-to-day for four devs')]).map((i) => i.kind)).not.toContain('claim');
  });
  it('is unsure about rewording and concepts, never about numbers or a tool named nowhere else', () => {
    expect(unsure([{ kind: 'drift', what: 'x' }], [])).toBe(true);
    expect(unsure([{ kind: 'lost', what: 'natural language processing' }], [])).toBe(true);
    expect(unsure([{ kind: 'lost', what: 'Excel' }], [])).toBe(false);
    expect(unsure([{ kind: 'lost', what: 'Excel' }], ['Tools: Excel, SQL'])).toBe(true);
    expect(unsure([{ kind: 'lost', what: '40%' }], ['40%'])).toBe(false);
    expect(unsure([{ kind: 'drift', what: 'x' }, { kind: 'number', what: '9' }], [])).toBe(false);
    expect(unsure([], [])).toBe(false);
  });
});

describe('ways of saying the same number, name or duty', () => {
  const kinds = (now: string, was: string, said = ''): string[] => check(now, was, said ? [{ id: 'a1', text: said, source: 'answer', line: 'b1', topic: 'what' }] : []).map((i) => `${i.kind}:${i.what}`);
  it('knows both ends of a percentage', () => expect(kinds('Raised coverage from about 40% to 85%.', 'Wrote tests.', 'coverage went from about 40 to 85 percent')).toEqual([]));
  it('takes a stretch of time for what it is, and still minds real counts', () => {
    expect(kinds('Trained four hires over two seasons.', 'Trained four hires.', 'did it two seasons')).toEqual([]);
    expect(kinds('Trained four hires one fall.', 'Trained four hires in the fall.')).toEqual([]);
    expect(kinds('Served over 40 people.', 'Served 40 people.')).toContain('number:over 40');
  });
  it('reads "200-plus", "month one" and "threw out" the way people do', () => {
    expect(kinds('Managed a queue of 200+ tickets a week.', 'Managed the queue.', '200-plus tickets a week')).toEqual([]);
    expect(kinds('Handled returns with no manager checks after month one.', 'Handled returns.', 'no manager checks after the first month')).toEqual([]);
    expect(kinds('Checked 30 summaries and removed four.', 'Checked summaries.', '30 of them, threw out four')).toEqual([]);
  });
  it('lets a tool be joined to what it did', () => {
    expect(kinds('Checked 40 ChatGPT-drafted blurbs.', 'Used ChatGPT for 40 blurbs.')).toEqual([]);
    expect(kinds('Checked 40 Gemini-drafted blurbs.', 'Used ChatGPT for 40 blurbs.').length).toBeGreaterThan(0);
  });
  it('lets what was theirs be owned, and nothing else', () => {
    expect(kinds('Owned deploys for 14 services.', 'Worked on 14 services.', 'deploys were mine')).not.toContain('lead:Owned');
    expect(kinds('Owned deploys for 14 services.', 'Worked on 14 services.', 'did deploys')).toContain('lead:Owned');
  });
  it('doesn’t call something fixed when only the cause was found', () => {
    expect(kinds('Fixed wrong dates on the dashboard.', 'Worked on the dashboard.', 'dates were wrong, figured out the timestamps were all read as one time zone')).toContain('claim:Fixed');
    expect(kinds('Fixed wrong dates on the dashboard.', 'Worked on the dashboard.', 'dates were wrong, figured out why and changed how they are read')).not.toContain('claim:Fixed');
  });
  it('puts a line told in order ahead of a tangled one', () => {
    const facts: Fact[] = [], was = 'Used AI for summaries.';
    expect(craft('Drafted 25 summaries with AI, then checked each one and fixed 3 errors.', was, facts)).toBeLessThan(craft('Errors were fixed in 25 summaries when AI drafts were checked before class, which I did after drafting.', was, facts));
  });
});

describe('spelling', () => {
  it('is American, unless theirs is not', () => {
    expect(tidy('Trialled a model on labelled tickets and organised them.', 'Tried a model.')).toBe('Tried a model on labeled tickets and organized them.');
    expect(tidy('Sorted labelled tickets.', 'Labelled tickets.')).toBe('Sorted labelled tickets.');
    expect(tidy('Raised and supervised three analyses.', 'Did three analyses.')).toBe('Raised and supervised three analyses.');
  });
});

describe('numbers, as found in the Dec 29 audit', () => {
  it('reads "or more", "longer than" and "in excess of" as more than', () => {
    expect(numbers('a team of twelve or more')[0]!.mod).toBe('over');
    expect(numbers('stayed longer than four years')[0]!.mod).toBe('over');
    expect(numbers('saved in excess of $1.4M')[0]!.mod).toBe('over');
  });
  it('ties a range to its own place, not to the same figure elsewhere', () => {
    const n = numbers('Worked with more than 20 freelancers . revenue rose 15-20%');
    expect(n[0]!.range).toBeUndefined();
    expect(n.find((x) => x.value === 15)!.range).toBe(20);
  });
  it('reads "+10k users" as 10k or more, and "+12%" as a rise', () => {
    expect(numbers('gained +10k users')[0]).toMatchObject({ value: 10000, mod: 'over' });
    expect(numbers('cart conversion +12% on mobile')[0]).toMatchObject({ value: 12, unit: '%', mod: '' });
    expect(kinds('Found a market gap, leading to a new product that gained 10k+ users.', 'Found a gap in the market.', answer('leading to a new product that gained +10k users', 'result'))).toEqual([]);
  });
  it('does not take a range end for a figure that stood alone', () => expect(kinds('Picked 5 experts from more than 20 freelancers.', 'Picked 5 experts out of more than 20 freelancers.', answer('revenue rose 15-20%'))).toEqual([]));
});
