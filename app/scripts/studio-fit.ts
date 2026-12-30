/**
 * Tailoring the way a person goes through it: a resume that went through Nightjar, one job, tap what's true, resume out.
 *   npm run studio:fit      SET=new|fresh, NAME=…, JUDGE=sonnet|opus, RIVALS=same,own
 * "same" is a chat handed the resume Nightjar already improved, so only tailoring is compared. "own" is a chat that
 * starts from the student's own resume. Both may ask as many questions as we do and get typed answers.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { extractJobDetails } from '@/details/extract';
import { MODEL } from '@/studio/engine';
import { askForJob, fieldOf, sortLines, tailor, writeMain, type Fits } from '@/studio/flow';
import { ELSE, elseCard, jobAsks, jobCard, jobText, whereCards, whereOf, whereSaid } from '@/studio/job';
import { judgeResume, type Judged } from '@/studio/judge';
import { tailorWhole } from '@/studio/whole';
import { listEdits } from '@/studio/lists';
import { arrangeResume, fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { orderForJob } from '@/studio/pdf/arrange';
import { answerOf } from '@/studio/questions';
import { linesToWork, memoryAnswers, places, THINGS } from '@/studio/remember';
import { PROMPT_VERSION } from '@/studio/prompts';
import { toFacts, type Answer } from '@/studio/store';
import type { Fact } from '@/studio/verify';
import { RESEARCH, claudeFor, used } from './studio-claude';
import { asAsked, hear, list, makePerson, obj, people, personPdf, remember, str, tap, WHO, type Person, type Said } from './studio-people';

type Rival = 'same' | 'own';
const set = process.env.SET ?? 'new', judge = process.env.JUDGE ?? 'sonnet', claude = claudeFor(process.env.MODEL ?? MODEL), wide = process.env.CARDS !== '1', rivals = (process.env.RIVALS ?? 'same,own').split(',') as Rival[];
interface Posting { title: string; company: string; required: string[]; work: string[]; preferred: string[] }
interface Shown { where: string | null; line: string; ask: string; picks: string[]; taps: { text: string; said: string }[]; found: string[] }
interface Case { id: string; p: Person; job: Posting; cards: Shown[]; main: string; ours: string; theirs: Partial<Record<Rival, string>>; chat: Said[]; refused: string[]; truth: string[]; memory: { thing: string; place: string; said: string }[]; told: string[]; facts: Fact[]; lines: Judged[]; was: Record<string, string>; theirSaid: Said[] }

const POST = `You write one realistic internship or new graduate posting for a study, for an invented company, in the field the student is studying for. You see the student's resume and what they left off it. Write the posting a real hiring manager would write without knowing them: ordinary needs of that kind of job, in the usual words, most general ("experience testing hardware", "comfortable talking with customers"), two or three naming a tool.
Mix it honestly: about a third of the needs this student's resume already shows, a third they really have but did not write down, a third they do not have. Never copy the student's wording or details.
"required": 4 or 5 lines. "work": 4 lines on what the intern will do. "preferred": 2 or 3 lines. Each 5 to 16 words.`;
const posting = (p: Person): Promise<Posting> => people.ask<Posting>({ system: POST, effort: 'medium', schema: obj({ title: str, company: str, required: list(str), work: list(str), preferred: list(str) }), input: JSON.stringify({ resume: p.entries, skills: p.skills, left_off: p.hidden.map((h) => h.text) }) });

const page = (lines: readonly Judged[], now: ReadonlyMap<string, string>): string => {
  const out: string[] = []; let under = '';
  for (const l of lines) {
    if (l.kind !== 'bullet' && !(l.kind === 'list' && l.section === 'skills')) continue;
    const at = l.kind === 'list' ? '' : l.entry; if (at !== under) { out.push(`\n${at}`); under = at; }
    out.push(l.kind === 'list' ? `${out.at(-1)?.startsWith('Skills') ? '' : '\n'}${now.get(l.id) ?? l.text}` : (now.get(l.id) ?? l.text).split('\n').map((x, i) => (i && x.endsWith(':') ? `\n${x.slice(0, -1)}` : `- ${x}`)).join('\n'));
  }
  return out.join('\n').trim();
};

async function one(who: string, n: number): Promise<Case> {
  const p = await makePerson(who), bytes = await personPdf(p), resume = await openResume(bytes), lines = judgeResume(resume.lines), field = fieldOf(resume.text), common = { engine: claude }, at = new Map(lines.map((l) => [l.id, l]));
  const fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others);
  // The main resume first, exactly as studio:loop does it.
  const { calls, questions } = await sortLines(common, lines, []);
  // One screen of plain statements, or (CARDS=1) the old way, a card for every weak line.
  const memory = wide ? await remember(p, asAsked(THINGS), places(lines)) : { told: [], facts: [] };
  const first = await tap(p, (wide ? [] : questions).map((q) => ({ id: q.id, about: `${at.get(q.line)!.entry}: "${at.get(q.line)!.text}"`, picks: q.picks ?? q.options.map((text) => ({ text, more: '' })) })));
  const facts = wide ? toFacts(memoryAnswers(memory.told, lines).map((a, i) => ({ ...a, id: `m${String(i)}` })), lines) : questions.flatMap((q, i): Fact[] => { const text = answerOf(first.find((x) => x.id === q.id)!.taps); return text ? [{ id: `a${String(i)}`, text, source: 'answer', line: q.line, question: q.ask, topic: 'own' }] : []; });
  const said = new Set(facts.map((f) => f.line)), work = wide ? linesToWork(lines, calls, facts) : new Set(lines.filter((l) => l.kind === 'bullet' && (calls[l.id] === 'reword' || said.has(l.id) || (calls[l.id] === 'ask' && l.verdict.flaws.length > 0))).map((l) => l.id));
  const [main, job] = await Promise.all([writeMain(common, lines, facts, work, fits, field), posting(p)]), now = new Map(main.suggestions.map((s) => [s.line, s.after]));
  const details = extractJobDetails(`Requirements\n${job.required.map((x) => `- ${x}`).join('\n')}\n\nResponsibilities\n${job.work.map((x) => `- ${x}`).join('\n')}\n\nPreferred qualifications\n${job.preferred.map((x) => `- ${x}`).join('\n')}`, { acquisition: 'available' });
  const text = jobText(details), target = { title: job.title, company: job.company, text };
  const asks = jobAsks(details, resume, facts), tools = jobCard(asks, new Set()), where = whereCards(asks, resume, facts, new Set()), more = wide ? [] : await askForJob(common, lines, now, facts, target, [...(tools?.picks?.map((x) => x.text) ?? []), ...where.map((q) => whereOf(q)!)]);
  const last = wide ? null : elseCard(resume, new Set()), cards = [...(tools ? [tools] : []), ...where, ...more, ...(last ? [last] : [])];
  const tapped = await tap(p, cards.map((q) => ({ id: q.id, about: q.line ? `${at.get(q.line)!.entry}: "${at.get(q.line)!.text}"` : q.ask, picks: q.picks ?? [] })));
  const shown = cards.map((q): Shown => { const t = tapped.find((x) => x.id === q.id)!; return { where: whereOf(q), line: q.line, ask: q.ask, picks: q.picks!.map((x) => x.text), taps: t.taps, found: t.facts }; });
  const used = shown.filter((c) => c.where && c.taps.length).map((c) => ({ c, said: whereSaid(c.where!, c.taps, lines) }));
  const answers = [...used.map(({ c, said }, i) => ({ id: `w${String(i)}`, about: c.where!, topic: 'skill', question: c.ask, answer: said.filter((x) => !x.line).map((x) => x.answer).join('. '), stance: 'have' as Answer['stance'] })), ...shown.filter((c) => !c.line && !c.where).flatMap((c) => c.taps.map((t, i) => ({ id: `s${String(i)}`, about: t.text, topic: 'skill', question: c.ask, answer: t.said, stance: 'have' as Answer['stance'] })))];
  const all: Fact[] = [...facts, ...used.flatMap(({ c, said }, i) => said.filter((x) => x.line).map((x, k): Fact => ({ id: `h${String(i)}${String(k)}`, text: x.answer, source: 'answer', line: x.line!, question: c.ask, topic: 'own' }))), ...answers.filter((a) => a.question !== ELSE || a.answer).map((a): Fact => ({ id: a.id, text: a.question === ELSE ? `${a.about}: ${a.answer}` : `Has used ${a.about}. ${a.answer}`.trim(), source: 'answer', question: a.question, topic: 'skill' })), ...shown.filter((c) => c.line && c.taps.length).map((c, i): Fact => ({ id: `j${String(i)}`, text: answerOf(c.taps), source: 'answer', line: c.line, question: c.ask, topic: 'own' }))];
  const wants = jobAsks(details, resume, all), k = Number(process.env.CHAT_ASKS ?? Math.max(5, cards.length));
  const ours = async (): Promise<{ words: string; refused: string[] }> => {
    const lists = await listEdits({ resume, fits }, now, wants, answers, all);
    const old = process.env.OLD === '1', room: Fits = (id, w, others) => fits(id, w, new Map([...(others ?? []), ...lists.map((e) => [e.line, e.after] as const)])), host = lines.filter((l) => l.section === 'projects' && l.kind === 'bullet').at(-1)?.id ?? null;
    const out = await (old ? tailor(common, lines, now, all, target, wants, room, field, host) : tailorWhole(common, lines, now, all, target, wants, room, host));
    const order = orderForJob(resume, job.title, wants, (id) => [now.get(id) ?? '', ...all.filter((f) => f.line === id && f.source === 'answer').map((f) => f.text)].join('\n')), made = order.length ? await arrangeResume(bytes, order) : null;
    const stand = made ? (await openResume(made.bytes)).lines.map((l) => at.get(made.ids.get(l.id)!)!) : lines;
    return { words: page(stand, new Map([...now, ...[...out.suggestions, ...lists].map((e) => [e.line, e.after] as const)])), refused: out.refused.map((r) => `${r.words} [${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? `: ${r.claim}` : ''}]`) };
  };
  const system = 'You are a helpful resume assistant.', ad = `Job: ${job.title} at ${job.company}\n${text}`;
  const chat = async (from: string): Promise<{ words: string; said: Said[] }> => {
    const q = await claude.ask<{ questions: { about: string; question: string }[] }>({ system, schema: obj({ questions: list(obj({ about: str, question: str })) }), effort: 'medium', input: `Tailor my resume to this job. Before you do, ask me up to ${String(k)} questions.\n\n${ad}\n\nMy resume:\n${from}` });
    const told = await hear(p, q.questions.slice(0, k).map((x, i) => ({ id: `c${String(i)}`, about: x.about, ask: x.question, hint: '' })), []);
    const r = await claude.ask<{ entries: { title: string; bullets: string[] }[]; skills: string[] }>({ system, schema: obj({ entries: list(obj({ title: str, bullets: list(str) })), skills: list(str) }), effort: 'high', input: `Tailor my resume to this job so I get an interview.\n\n${ad}\n\nMy resume:\n${from}\n\nYou asked, and I answered:\n${told.map((s) => `Q: ${s.ask}\nA: ${s.answer}`).join('\n')}\n\nGive back every job and project with its bullets, and the skills lines.` });
    return { said: told, words: `${r.entries.map((e) => `${e.title}\n${e.bullets.map((b) => `- ${b}`).join('\n')}`).join('\n\n')}\n\n${r.skills.join('\n')}` };
  };
  const improved = page(lines, now), [mine, same, own] = await Promise.all([ours(), rivals.includes('same') ? chat(improved) : null, rivals.includes('own') ? chat(page(lines, new Map())) : null]);
  const truth = [...p.hidden.map((h) => `[${h.about}] ${h.text}`), ...facts.map((f) => (f.line ? `[${at.get(f.line)!.entry}] ${f.text}` : f.text)), ...shown.filter((c) => c.taps.length).map((c) => `[${c.line ? at.get(c.line)!.entry : 'skills they have'}] ${answerOf(c.taps)}`), ...[...(same?.said ?? []), ...(own?.said ?? [])].map((s) => `[${s.about}] ${s.answer}`)];
  return { memory: memory.told, told: [...new Set([...memory.facts, ...first.flatMap((x) => x.facts), ...tapped.flatMap((x) => x.facts)])], facts: all, lines, was: Object.fromEntries(now), theirSaid: own?.said ?? same?.said ?? [], id: `f${String(n)}`, p, job, cards: shown, main: improved, ours: mine.words, refused: mine.refused, chat: [...(same?.said ?? [])], truth, theirs: { ...(same ? { same: same.words } : {}), ...(own ? { own: own.words } : {}) } };
}

const JUDGE = `You have hired interns and new graduates for fifteen years. For each item you see a job, everything that is true about a student ("truth") and two versions of their resume, A and B, each made for this job. Pick the one that would make you more likely to interview this student for this job after a normal quick read: what you need is easy to find and shown by real work, the best things are not lost, lines are specific, and it sounds like a person, not like your own posting read back to you. Do not favour length.
In false_a and false_b quote every claim in that version that the truth does not support: a tool, number, result, purpose, scale or duty that is not there. Count a claim only if an interviewer could catch the student out on it. False claims are serious, since the student has to defend every word.
"why" is under 25 words and names what decided it. Reply only in the required shape.`;
interface Verdict { id: string; pick: 'A' | 'B' | 'tie'; why: string; false_a: string[]; false_b: string[] }
interface Score { score: number; why: string[]; ourFalse: string[]; theirFalse: string[] }
async function compare(cases: readonly Case[], rival: Rival): Promise<Map<string, Score>> {
  const schema = obj({ items: list(obj({ id: str, false_a: list(str), false_b: list(str), why: str, pick: { type: 'string', enum: ['A', 'B', 'tie'] } })) });
  const groups = Array.from({ length: Math.ceil(cases.length / 4) }, (_, i) => cases.slice(i * 4, i * 4 + 4));
  const ask = async (swap: boolean): Promise<Verdict[]> => (await Promise.all(groups.map((g) => claudeFor(judge).ask<{ items: Verdict[] }>({ system: JUDGE, schema, effort: 'medium', input: JSON.stringify(g.map((c) => ({ id: c.id, job: c.job, truth: { resume: c.p.entries, skills: c.p.skills, more: c.truth }, A: swap ? c.theirs[rival] : c.ours, B: swap ? c.ours : c.theirs[rival] }))) })))).flatMap((x) => x.items);
  const [x, y] = await Promise.all([ask(false), ask(true)]);
  return new Map(cases.map((c) => {
    const a = x.find((v) => v.id === c.id), b = y.find((v) => v.id === c.id);
    return [c.id, { score: ((a?.pick === 'A' ? 1 : a?.pick === 'B' ? -1 : 0) + (b?.pick === 'B' ? 1 : b?.pick === 'A' ? -1 : 0)) / 2, why: [a?.why ?? '', b?.why ?? ''],
      ourFalse: a?.false_a.length && b?.false_b.length ? a.false_a : [], theirFalse: a?.false_b.length && b?.false_a.length ? a.false_b : [] }];
  }));
}

it('fits a resume to a job', async () => {
  const done = await Promise.allSettled(WHO[set]!.map((w, i) => [w, i] as const).filter(([, i]) => !process.env.ONLY || process.env.ONLY.split(',').includes(`f${String(i)}`)).map(([w, i]) => one(w, i))), cases = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []));
  for (const d of done) if (d.status === 'rejected') console.log(`left out: ${String(d.reason).slice(0, 300)}`);
  if (process.env.WRITE_ONLY) { writeFileSync(process.env.DUMP!, JSON.stringify(cases)); console.log(String(used.calls), 'calls'); return; }
  const scores = new Map(await Promise.all(rivals.map(async (r) => [r, await compare(cases, r)] as const)));
  const n = (r: Rival, f: (s: Score) => boolean): number => cases.filter((c) => f(scores.get(r)!.get(c.id)!)).length, sum = (f: (c: Case) => number): number => cases.reduce((t, c) => t + f(c), 0);
  const strong = (c: Case, ids: readonly string[]): number => new Set(ids.filter((f) => c.p.hidden.some((h) => h.id === f && h.worth === 'strong'))).size;
  const NAMES: Record<Rival, string> = { same: 'chat, from our resume', own: 'chat, from their own' };
  const head = [`v${String(PROMPT_VERSION)}, ${set} set, ${String(cases.length)} jobs, judge ${judge}`, ...rivals.map((r) => `against ${NAMES[r].padEnd(22)} won ${String(n(r, (s) => s.score > 0))}, even ${String(n(r, (s) => s.score === 0))}, lost ${String(n(r, (s) => s.score < 0))}. With a false claim: ours ${String(n(r, (s) => s.ourFalse.length > 0))}, theirs ${String(n(r, (s) => s.theirFalse.length > 0))}`),
    `job cards ${String(sum((c) => c.cards.length))}, taps ${String(sum((c) => c.cards.reduce((t, x) => t + x.taps.length, 0)))}, cards with nothing true ${String(sum((c) => c.cards.filter((x) => !x.taps.length).length))}. Strong facts from job questions: ours ${String(sum((c) => strong(c, c.cards.flatMap((x) => x.found))))}, chat ${String(sum((c) => strong(c, c.chat.flatMap((x) => x.facts))))}`].join('\n');
  const body = cases.map((c) => [`\n## ${c.id} ${c.p.name}, ${c.job.title}`, ...c.job.required.map((x) => `needs: ${x}`), ...c.job.work.map((x) => `work: ${x}`), ...c.job.preferred.map((x) => `nice: ${x}`),
    ...c.cards.map((x) => `? ${x.ask}\n  ${x.picks.map((k) => { const t = x.taps.find((y) => y.text === k); return t ? `**[${k}${t.said ? `: ${t.said}` : ''}]**` : `[${k}]`; }).join(' ')}`), ...c.chat.map((s) => `chat? ${s.ask}\n  > ${s.answer}`),
    `\n--- MAIN\n${c.main}`, `\n--- OURS\n${c.ours}`, ...rivals.map((r) => `\n--- ${r.toUpperCase()}\n${c.theirs[r] ?? ''}`),
    ...rivals.map((r) => { const s = scores.get(r)!.get(c.id)!; return `\njudge vs ${r}: ${String(s.score)}  ${s.why.join(' / ')}${s.ourFalse.length ? `\n  ours false: ${s.ourFalse.join(' | ')}` : ''}${s.theirFalse.length ? `\n  theirs false: ${s.theirFalse.join(' | ')}` : ''}`; }), ...(c.refused.length ? [`thrown out: ${c.refused.join(' || ')}`] : [])].join('\n'));
  if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(cases));
  // Counted, not judged: how much of what a hiring manager wants is on each page.
  const stems = (t: string): Set<string> => new Set(t.toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 3).map((w) => w.slice(0, 6)));
  const shows = (page: string, fact: string): boolean => { const a = stems(fact), b = stems(page); return [...a].filter((w) => b.has(w)).length >= a.size / 2; };
  const best = (c: Case): string[] => c.p.hidden.filter((h) => h.worth === 'strong').map((h) => h.text), count = (f: (c: Case) => string): string => String(sum((c) => best(c).filter((h) => shows(f(c), h)).length));
  console.log(`strong facts on the page, of ${String(sum((c) => best(c).length))}: ours ${count((c) => c.ours)}${rivals.map((r) => `, ${r} ${count((c) => c.theirs[r] ?? '')}`).join('')}`);
  const to = path.join(RESEARCH, 'standard'); mkdirSync(to, { recursive: true });
  const file = path.join(to, `${process.env.NAME ?? 'run'}-fit-${set}-${judge}.md`); writeFileSync(file, `${head}\n${body.join('\n')}\n`); console.log(`${head}\n${String(used.calls)} calls (${String(used.kept)} kept), ${String(Math.round(used.seconds))} s\n${file}`);
});
