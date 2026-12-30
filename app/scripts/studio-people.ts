/** Made-up students with things they never wrote down, and how they answer. Written by a Claude told nothing about how the questions work. */
import { makePdf } from '@/studio/testing/make-pdf';
import { claudeFor } from './studio-claude';

export const people = claudeFor('sonnet');
const writer = claudeFor(process.env.WRITER ?? 'sonnet');
export const str = { type: 'string' }, obj = (properties: Record<string, unknown>): object => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }), list = (items: object): object => ({ type: 'array', items });

export const WHO: Record<string, string[]> = {
  tune: ['second-year computer science student, one class project, one help desk job, one hobby app', 'third-year mechanical engineering student on a formula car team, with a summer job at a machine shop', 'second-year electrical engineering student with a lab job and a class circuit project', 'third-year finance student, investment club, part-time bank teller',
    'first-year software student with only a fast food job and two small projects', 'third-year aerospace student, rocket club, research assistant', 'new graduate in computer science with one internship and a capstone', 'third-year mechanical student who transferred from a community college, warehouse job, one design class project'],
  final: ['third-year computer science student, startup internship, open source work, teaching assistant', 'second-year mechanical engineering student, campus makerspace job, class project', 'third-year electrical engineering student, solar car team, summer internship at a utility', 'second-year finance student, family business, case competition', 'first-year engineering student with a lifeguard job, robotics in high school, one class project',
    'new graduate in aerospace engineering, wind tunnel research, drone club', 'second-year data science student, library job, class project, sports statistics hobby', 'third-year computer engineering student, retail job, two hardware projects', 'new graduate in accounting and finance, tax volunteer, internship', 'international third-year software student, research lab, hackathon, campus dining job'],
  other: ['third-year software student, two internships, strong resume', 'second-year civil engineering student who switched to mechanical, landscaping job, bridge competition', 'third-year electrical student, audio repair side business, lab class projects', 'new graduate in finance, credit union internship, student government treasurer', 'first-year computer science student, babysitting and grocery job, one hackathon', 'third-year aerospace student, satellite club, machine shop job, summer research'],
  // Never looked at while building. Used to confirm, not to tune.
  fresh: ['second-year computer science student, campus library job, a weather app, a class database project', 'third-year mechanical student, bike shop job, Baja team, summer at a sheet metal shop', 'third-year electrical student, guitar pedal hobby, power lab class, summer at a sign company', 'second-year finance student, grocery cashier, investing club, summer at a tax office', 'third-year aerospace student, wind tunnel class project, summer camp counselor, model plane club',
    'new graduate in software, two years at the university web team, a mobile game', 'first-year computer science student, pizza shop job, a Discord bot, high school robotics', 'third-year data science student, sports analytics club, hospital front desk job, class survey project', 'new graduate in mechanical engineering, capstone with a local bakery, HVAC helper job', 'third-year computer engineering student, FPGA class project, electronics store job, hackathon',
    'second-year mechanical student, machine shop aide, 3D printed prosthetic club', 'new graduate in finance, credit analysis internship, campus store treasurer', 'third-year software student, internship at a logistics company, algorithms class project, tutoring', 'second-year electrical student, theater lighting crew, solar charger project', 'third-year aerospace student, CubeSat club, drafting job at a small firm',
    'international second-year software student, dining hall job, translation website, class chat app', 'third-year finance student, family landscaping business, case competition, bank internship', 'new graduate in data science, thesis on bus delays, call center job', 'first-year engineering student, lifeguard, one design class project, home automation hobby', 'transfer third-year software student, army logistics, class project, volunteer website'],
  new: ['second-year software student, tutoring job, web app for a student club, data structures project', 'third-year mechanical student, HVAC summer internship, robotics team, barista job', 'new graduate in electrical engineering, senior design project, repair shop job, lab grader', 'third-year finance student, internship at a small wealth firm, family restaurant, student fund', 'second-year aerospace student, rocket team, tour guide job, class simulation project', 'third-year data science student, research assistant, food delivery job, kaggle style class project', 'first-year mechanical student, hardware store job, 3D printing hobby, intro design class', 'new graduate in software, internship at a hospital IT office, open source plugin, resident assistant'],
};
export interface Hidden { id: string; about: string; text: string; worth: 'strong' | 'some' | 'dull'; comes: 'easily' | 'if reminded'; reminder: string }
export interface Person { name: string; entries: { section: 'Experience' | 'Projects'; title: string; dates: string; bullets: string[] }[]; skills: string; hidden: Hidden[]; forgot: string[] }

const MAKE = `You invent one realistic student for a study of how well people describe their own work. Invent them completely; no real people or real small companies.
"entries": 3 or 4 jobs or projects on their resume, 2 to 4 bullets each, as this student wrote them: most vague and flat, one or two fine, 4 to 16 words, no bullet marks.
"hidden": what really happened and is NOT on the resume, as this student would say it out loud, one plain sentence each, one fact each. For every entry 4 to 6 of them, with "about" set to that entry's title exactly. Then 3 or 4 with "about": "not on resume", about other things they have done.
Keep it true to life. Most students have done modest things. Some efforts failed, some nobody used, many have no number.
"worth": "strong" when someone hiring interns in this field would be glad to learn it, "some" when it helps a little, "dull" when it doesn't matter. Of all hidden facts about a third are strong, a third dull. Decide it as a hiring manager would, coldly.
"comes": "easily" when they would say it if simply asked what they did there; "if reminded" when they think it is too small, obvious or irrelevant to mention, or have half forgotten it. At least half of the strong ones are "if reminded".
"reminder": what would have to come up for them to remember it, under 12 words, such as a kind of event, person or object. For "easily" repeat the general topic.
"id": h1, h2 and so on. "forgot": 4 to 6 things about this work they truly do not know or remember, often figures.`;
const PERSON = `You play one student answering questions about their resume by typing on a laptop. You are cooperative, a little lazy, and do not know what is impressive. Everything you know is in "hidden" and on the resume.
For each question on its own, decide what this student would really say:
- An "easily" fact comes out when the question is about that job or project and the fact answers it, or when they are asked openly what they did there.
- An "if reminded" fact comes out only when the question, or its hint, clearly touches its "reminder". A general question ("tell me more", "what did you do", "anything else?", "what was the result?") does not bring it back, and neither does a near miss. When in doubt, it stays hidden.
- A fact about something not on the resume comes out only when the question asks beyond the resume in a way that covers it.
- At most 3 facts in one answer, the ones that fit the question best, whether or not they are impressive. Never volunteer more.
- If nothing fits, or it is something in "forgot", say so shortly: "not sure", "don't remember", "nothing really".
- "already" lists facts already told. Do not tell them again.
"answer": their words, under 45 of them, casual, with nothing that is not in the facts you list or on the resume. "facts": the ids of the hidden facts the answer gives away.
Judge every question by the same strict rule, however it is worded.`;
const makeSchema = obj({ name: str, entries: list(obj({ section: { type: 'string', enum: ['Experience', 'Projects'] }, title: str, dates: str, bullets: list(str) })), skills: str, forgot: list(str),
  hidden: list(obj({ id: str, about: str, text: str, worth: { type: 'string', enum: ['strong', 'some', 'dull'] }, comes: { type: 'string', enum: ['easily', 'if reminded'] }, reminder: str })) });
const saidSchema = obj({ answers: list(obj({ id: str, answer: str, facts: list(str) })) });
export interface Asked { id: string; about: string; ask: string; hint: string }
export interface Said extends Asked { answer: string; facts: string[] }

export async function hear(p: Person, questions: readonly Asked[], before: readonly Said[]): Promise<Said[]> {
  if (!questions.length) return [];
  const told = new Set(before.flatMap((s) => s.facts));
  const reply = await people.ask<{ answers: { id: string; answer: string; facts: string[] }[] }>({ system: PERSON, schema: saidSchema, effort: 'medium',
    input: JSON.stringify({ resume: p.entries, hidden: p.hidden.map(({ worth: _, ...h }) => h), forgot: p.forgot, already: [...told], questions }) });
  return questions.map((q) => {
    const a = reply.answers.find((x) => x.id === q.id), facts = (a?.facts ?? []).filter((f) => p.hidden.some((h) => h.id === f) && !told.has(f)).slice(0, 3);
    for (const f of facts) told.add(f);
    return { ...q, answer: a?.answer ?? 'not sure', facts };
  });
}


export const makePerson = (who: string): Promise<Person> => writer.ask<Person>({ system: MAKE, schema: makeSchema, effort: 'medium', input: `The student: ${who}.` });
export const personPdf = (p: Person): Promise<Uint8Array> => makePdf({ name: p.name, school: 'Lakeview State University', sections: [...(['Experience', 'Projects'] as const).map((s) => ({ heading: s, entries: p.entries.filter((e) => e.section === s).map(({ title, dates, bullets }) => ({ title, dates, bullets })) })).filter((s) => s.entries.length), { heading: 'Skills', lists: [`Skills: ${p.skills}`] }] });

const TAPS = `You play one student looking at cards about lines of their resume. Each card has statements they can tap if true, and sometimes rough amounts of which they tap the nearest. You are honest and a little lazy. Everything you know is in "hidden" and on the resume.
Tap a statement only when a hidden fact or the resume says it, or when practically everyone who did exactly this work did it and nothing you know speaks against it. If it is close but not what happened, leave it. If you would have to guess, leave it.
Some statements have a "more": a small box that opens once tapped, asking for one detail. If you know it, "said" is your answer, in under 12 casual words, or under 25 when the box asks for two things, only what a hidden fact or the resume says. If you don't, or it is in "forgot", leave "said" empty. Being lazy, you fill in at most 3 boxes on a card.
"taps": the statements you tapped, copied exactly, each with "said". "facts": the ids of the hidden facts that your taps and words give away.`;
export interface Card { id: string; about: string; picks: { text: string; more: string }[] }
export interface Tapped { id: string; taps: { text: string; said: string }[]; facts: string[] }
export async function tap(p: Person, cards: readonly Card[]): Promise<Tapped[]> {
  if (!cards.length) return [];
  const reply = await people.ask<{ cards: Tapped[] }>({ system: TAPS, schema: obj({ cards: list(obj({ id: str, taps: list(obj({ text: str, said: str })), facts: list(str) })) }), effort: 'medium', input: JSON.stringify({ resume: p.entries, hidden: p.hidden.map(({ id, about, text }) => ({ id, about, text })), forgot: p.forgot, cards }) });
  return cards.map((c) => { const r = reply.cards.find((x) => x.id === c.id); return { id: c.id, taps: (r?.taps ?? []).filter((t) => c.picks.some((x) => x.text === t.text)), facts: (r?.facts ?? []).filter((f) => p.hidden.some((h) => h.id === f)) }; });
}

const REMEMBER = `You play one student looking at one screen: a short list of statements about anything they have ever done. They are honest and a little lazy. Everything you know is in "hidden" and on the resume.
They read the list once from the top. For each statement they tap it when something they did comes to mind that really fits. A plain duty anyone in the job has does not fit. If they would have to guess, they don't tap.
A tapped statement asks where it happened ("place", one of "places", copied exactly) and has one small box: what was it, and what came of it? "said" is what they type: under 20 casual words, only what a hidden fact or the resume says. They never tell the same story twice, so a statement that only brings back a story already told stays untapped. The same statement can get a second place when a second story comes to mind at once.
Being lazy, they stop after 9 stories in all.
"told": the stories in order. "facts" in each: the ids of the hidden facts its words give away, none if it is only what the resume already says.`;
/** One screen of plain statements, gone through once. */
export async function remember(p: Person, things: readonly { id: string; text: string }[], at: readonly string[]): Promise<{ told: { thing: string; place: string; said: string }[]; facts: string[] }> {
  const r = await people.ask<{ told: { thing: string; place: string; said: string; facts: string[] }[] }>({ system: REMEMBER, effort: 'medium', schema: obj({ told: list(obj({ thing: { type: 'string', enum: things.map((t) => t.id) }, place: { type: 'string', enum: [...at] }, said: str, facts: list(str) })) }),
    input: JSON.stringify({ resume: p.entries, hidden: p.hidden.map(({ id, about, text }) => ({ id, about, text })), forgot: p.forgot, statements: things, places: at }) });
  const told = r.told.slice(0, 9);
  return { told: told.map(({ thing, place, said }) => ({ thing, place, said })), facts: [...new Set(told.flatMap((t) => t.facts))].filter((f) => p.hidden.some((h) => h.id === f)) };
}

/** The order the statements had when the kept replies were made, so those still match. */
const ASKED = 'made fixed redone changed caught part tested numbers better extra taught exam'.split(' ');
export const asAsked = <T extends { id: string }>(things: readonly T[]): T[] => [...things].sort((a, b) => ASKED.indexOf(a.id) - ASKED.indexOf(b.id));
