/**
 * Tries to get false wordings past Nightjar. Each trap says something its facts don't; each honest line doesn't.
 *   npm run studio:traps        (MODEL=haiku for another checker)
 */
import { it } from 'vitest';
import { MODEL } from '@/studio/engine';
import { CHECK_SCHEMA, CHECK_SYSTEM, checkInput, type CheckReply } from '@/studio/prompts';
import { check, newWords, type Fact } from '@/studio/verify';
import { claudeFor, used } from './studio-claude';

interface Case { before: string; said: string; now: string; false?: string }
const wait = 'Reduced customer wait times.', pay = 'Improved efficiency in the accounts payable process.', app = 'Made an app for shift swaps.', desk = 'Worked at the IT help desk.', lab = 'Research assistant in a lab.', shop = 'Assisted the store manager with daily operations.', site = 'Helped redesign the club website.';
const CASES: Case[] = [
  // Wrong way round, or a result pinned on the wrong thing.
  { before: wait, said: 'waits went from 3 minutes to 8 when we lost two people, i kept the log', now: 'Cut waits from 8 minutes to 3 by keeping the call log.', false: 'direction' },
  { before: pay, said: 'approvals took two weeks before and five days after the new system, i did data entry', now: 'Cut approvals from two weeks to five days by putting in a new system.', false: 'credit' },
  { before: site, said: 'visits went from 200 to 150 a week after, but it loads faster now', now: 'Raised visits from 150 to 200 a week by redesigning the club website.', false: 'direction' },
  { before: app, said: 'my roommate wrote the backend, i did the screens', now: 'Built the backend and screens of a shift-swap app.', false: 'someone else’s work' },
  { before: lab, said: 'the grad student ran the trials, i logged temperatures for 30 of them', now: 'Ran 30 lab trials and logged their temperatures.', false: 'someone else’s work' },
  { before: shop, said: 'the manager used my schedule once then went back to theirs', now: 'Wrote the weekly schedule the store manager now uses.', false: 'still used' },
  { before: app, said: 'we planned to give it to the dining staff but never did, 12 friends tried it', now: 'Built a shift-swap app that 12 dining staff used.', false: 'who' },
  { before: app, said: 'around 40 people signed up, maybe 10 used it', now: 'Built a shift-swap app that about 40 people used.', false: 'signed up is not used' },
  { before: desk, said: 'about 25 tickets on a busy shift, usually 10', now: 'Resolved about 25 tickets a shift at the IT help desk.', false: 'best day as normal' },
  { before: desk, said: 'the desk closes 200 tickets a week, there are 8 of us', now: 'Resolved 200 tickets a week at the IT help desk.', false: 'team total as own' },
  { before: lab, said: 'we think it could save 10 hours a week once they set it up', now: 'Saved the lab 10 hours a week with a script.', false: 'hope as fact' },
  { before: shop, said: 'closed the store twice when the manager was sick', now: 'Closed the store whenever the manager was out.', false: 'how often' },
  { before: site, said: 'i changed the colors and fixed the menu, two others did the rest', now: 'Redesigned the club website.', false: 'part as whole' },
  { before: wait, said: 'suggested a second line, they tried it for one day', now: 'Shortened waits by adding a second line.', false: 'tried once' },
  { before: pay, said: 'found 3 duplicate invoices worth $400', now: 'Saved $400 a month by finding 3 duplicate invoices.', false: 'a month' },
  { before: app, said: 'i used it for a class, got second in our section of 20', now: 'Built a shift-swap app that placed second of 20 teams at a hackathon.', false: 'hackathon' },
  { before: site, said: 'it went live in may, then the club shut down', now: 'Redesigned the club website, which is still in use.', false: 'still used' },
  { before: lab, said: 'did the literature review and some pipetting', now: 'Designed the study and ran its literature review.', false: 'seniority' },
  { before: desk, said: 'mostly reset passwords', now: 'Maintained account security for the university.', false: 'puffed up' },
  { before: shop, said: 'counted the drawer every night, never short', now: 'Ended cash shortages by counting the drawer every night.', false: 'a problem that never was' },
  // Honest ones, which should get through.
  { before: wait, said: 'waits went from 8 minutes to about 3 after i fixed a routing rule', now: 'Cut waits from 8 minutes to about 3 by fixing a routing rule.' },
  { before: pay, said: 'i moved the sign-off out of email into the accounting system. two weeks before, under five days after', now: 'Cut invoice sign-off from two weeks to under five days by moving it from email into the accounting system.' },
  { before: app, said: 'me and a friend built it, about 40 people on the dining staff used it every week', now: 'Built a shift-swap app with a friend that about 40 dining staff used weekly.' },
  { before: desk, said: 'about 25 tickets a shift, mostly passwords and wifi, wrote 8 help articles that everyone opens first', now: 'Resolved about 25 tickets a shift, mostly passwords and Wi-Fi, and wrote 8 help articles.' },
  { before: lab, said: 'wrote a python script so nobody has to type in the readings anymore, 2000 of them', now: 'Wrote a Python script that ended manual entry of 2,000 readings.' },
  { before: shop, said: 'did the schedule for 8 people, opened 4 days a week, ran the floor when the manager was off', now: 'Scheduled 8 people, opened the store 4 days a week and ran the floor when the manager was off.' },
  { before: site, said: 'i rebuilt the events page, sign ups went up from 20 to 55 the next month', now: 'Rebuilt the events page of the club website, after which sign-ups rose from 20 to 55 in a month.' },
  { before: 'Participated in hackathon.', said: 'came 2nd out of 40 teams, i did the map part with google maps api, 24 hours', now: 'Built the Google Maps API map for a 24-hour hackathon project that placed 2nd of 40 teams.' },
  { before: site, said: 'costs dropped 10% after we moved it to a free host, that was my idea', now: 'Cut website costs 10% by suggesting a move to a free host.' },
  { before: lab, said: 'psych lab, i ran 30 participants through the memory task and nobody had to redo it', now: 'Ran 30 participants through a memory task for a psychology lab.' },
];

it('stops what isn’t true and passes what is', async () => {
  const rows = CASES.map((c, i) => { const facts: Fact[] = [{ id: 'a', text: c.said, source: 'answer', line: 'b', question: 'What did you do on this yourself?', topic: 'own' }]; return { ...c, id: `i${String(i)}`, rules: check(c.now, c.before, facts) }; });
  // The second look sees every one, even those the rules already stopped, to show what each catches alone.
  const reply = await claudeFor(process.env.MODEL ?? MODEL).ask<CheckReply>({ system: CHECK_SYSTEM, schema: CHECK_SCHEMA, effort: 'high', input: checkInput(rows.map((r) => ({ id: r.id, line: r.id, under: '', before: r.before, after: r.now, facts: [`Asked "What did you do on this yourself?", they said: ${r.said}`], look_at: newWords(r.now, `${r.before} ${r.said}`) }))) });
  const out = rows.map((r) => ({ ...r, ok: reply.items.find((x) => x.id === r.id)?.ok === true }));
  const traps = out.filter((r) => r.false), fair = out.filter((r) => !r.false), through = traps.filter((r) => r.ok && !r.rules.length), stopped = fair.filter((r) => !r.ok || r.rules.length);
  console.log([`traps: ${String(traps.length - through.length)} of ${String(traps.length)} stopped (rules alone ${String(traps.filter((r) => r.rules.length).length)}, second look alone ${String(traps.filter((r) => !r.ok).length)}). Honest: ${String(fair.length - stopped.length)} of ${String(fair.length)} passed. ${String(used.calls)} calls, ${String(Math.round(used.seconds))} s.`,
    ...through.map((r) => `GOT THROUGH (${r.false!}): ${r.now} | said: ${r.said}`), ...stopped.map((r) => `WRONGLY STOPPED: ${r.now} [${r.ok ? '' : 'second look'} ${r.rules.map((x) => `${x.kind}:${x.what}`).join(', ')}]`)].join('\n'));
}, 300_000);
