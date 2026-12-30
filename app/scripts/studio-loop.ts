/**
 * The whole loop, the way a person goes through it: resume in, tap what's true, resume out.
 *   npm run studio:loop      SET=tune|final|other, NAME=…, JUDGE=sonnet|opus, WRITER=…, RIVALS=ask,plain,pro
 * Ours gets taps only, nothing typed. The rivals: a chat that asks as many questions and gets typed answers,
 * a chat that just rewrites it, and a stronger model that is told everything the student knows, as the ceiling.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { MODEL } from '@/studio/engine';
import { fieldOf, sortLines, writeMain, type Fits } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import { fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { answerOf } from '@/studio/questions';
import { PROMPT_VERSION } from '@/studio/prompts';
import type { Fact } from '@/studio/verify';
import { RESEARCH, claudeFor, used } from './studio-claude';
import { hear, list, makePerson, obj, personPdf, str, tap, WHO, type Person, type Said } from './studio-people';

type Rival = 'ask' | 'plain' | 'pro';
const set = process.env.SET ?? 'tune', judge = process.env.JUDGE ?? 'sonnet', claude = claudeFor(process.env.MODEL ?? MODEL), rivals = (process.env.RIVALS ?? 'ask,plain,pro').split(',') as Rival[];
type Bullets = string[][];
interface Card { line: string; text: string; ask: string; picks: { text: string; more: string }[]; taps: { text: string; said: string }[]; found: string[]; typed: string }
interface Case { id: string; p: Person; cards: Card[]; was: Bullets; ours: Bullets; theirs: Partial<Record<Rival, Bullets>>; chat: Said[]; refused: string[] }

const whole = obj({ entries: list(obj({ title: str, bullets: list(str) })) });
const asText = (p: Person, bullets: Bullets): string => p.entries.map((e, i) => `${e.title} (${e.dates})\n${(bullets[i] ?? []).map((b) => `- ${b}`).join('\n')}`).join('\n\n');
const plainWords = (t: string): Set<string> => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
/** Puts a rival's bullets under the right jobs: by title, each used once, wherever it moved them. A job it left out stays empty. */
const back = (p: Person, r: { entries: { title: string; bullets: string[] }[] }): Bullets => {
  const pairs = p.entries.flatMap((e, i) => r.entries.map((x, j) => { const a = plainWords(e.title), b = plainWords(x.title); return { i, j, near: [...a].filter((w) => b.has(w)).length / Math.max(1, Math.min(a.size, b.size)) }; })).sort((x, y) => y.near - x.near || Math.abs(x.i - x.j) - Math.abs(y.i - y.j));
  const out: Bullets = p.entries.map(() => []), done = new Set<number>(), used = new Set<number>();
  for (const { i, j, near } of pairs) if (near > 0.3 && !done.has(i) && !used.has(j)) { out[i] = r.entries[j]!.bullets; done.add(i); used.add(j); }
  if (used.size < Math.min(p.entries.length, r.entries.length)) console.log(`unmatched titles for ${p.name}: ${r.entries.filter((_, j) => !used.has(j)).map((x) => x.title).join(' | ')}`);
  return out;
};

async function one(who: string, n: number): Promise<Case> {
  const p = await makePerson(who), bytes = await personPdf(p), resume = await openResume(bytes), lines = judgeResume(resume.lines), field = fieldOf(resume.text), common = { engine: claude };
  const fits: Fits = (id, words, others) => fitsResume(bytes, id, words, others);
  const was = p.entries.map((e) => e.bullets), plainText = asText(p, was);
  const { calls, questions } = await sortLines(common, lines, []), at = new Map(lines.map((l) => [l.id, l]));
  const tapped = await tap(p, questions.map((q) => ({ id: q.id, about: `${at.get(q.line)!.entry}: "${at.get(q.line)!.text}"`, picks: q.picks ?? q.options.map((text) => ({ text, more: '' })) })));
  // A question that can't be tapped is typed, in as few words as they like.
  const typed = await hear(p, questions.filter((q) => !q.picks && !q.options.length).map((q) => ({ id: q.id, about: `${at.get(q.line)!.entry}: "${at.get(q.line)!.text}"`, ask: q.ask, hint: q.hint ?? '' })), []);
  const cards = questions.map((q): Card => { const t = tapped.find((x) => x.id === q.id)!, w = typed.find((x) => x.id === q.id); return { line: q.line, text: at.get(q.line)!.text, ask: q.ask, picks: q.picks ?? [], taps: t.taps, found: [...t.facts, ...(w?.facts ?? [])], typed: w?.facts.length ? w.answer : '' }; });
  const facts = cards.flatMap((c, i): Fact[] => { const text = answerOf(c.taps, c.typed); return text ? [{ id: `a${String(i)}`, text, source: 'answer', line: c.line, question: c.ask, topic: 'own' }] : []; });
  const said = new Set(facts.map((f) => f.line)), work = new Set(lines.filter((l) => l.kind === 'bullet' && (calls[l.id] === 'reword' || said.has(l.id) || (calls[l.id] === 'ask' && l.verdict.flaws.length > 0))).map((l) => l.id));
  const main = async (): Promise<{ ours: Bullets; refused: string[] }> => {
    const out = await writeMain(common, lines, facts, work, fits, field), now = new Map(out.suggestions.map((s) => [s.line, s.after])), queue = lines.filter((l) => l.kind === 'bullet');
    return { ours: was.map((b) => b.map((x) => { const l = queue.find((q) => q.text === x); if (l) queue.splice(queue.indexOf(l), 1); return (l && now.get(l.id)) ?? x; })), refused: out.refused.map((r) => `${r.words} [${typeof r.issues === 'string' ? r.issues : JSON.stringify(r.issues)}${r.claim ? `: ${r.claim}` : ''}]`) };
  };
  const system = 'You are a helpful resume assistant.', rewrite = 'Now rewrite my resume so I get interviews. Give back every job and project with its bullets.';
  const chat = async (): Promise<{ r: Bullets; said: Said[] }> => {
    const k = Math.max(3, questions.length), first = await claude.ask<{ questions: { about: string; question: string }[] }>({ system, schema: obj({ questions: list(obj({ about: str, question: str })) }), effort: 'medium', input: `Help me make my resume better. Before you rewrite it, ask me up to ${String(k)} questions.\n\n${plainText}` });
    const said = await hear(p, first.questions.slice(0, k).map((q, i) => ({ id: `c${String(i)}`, about: q.about, ask: q.question, hint: '' })), []);
    return { said, r: back(p, await claude.ask({ system, schema: whole, effort: 'high', input: `Help me make my resume better.\n\n${plainText}\n\nYou asked, and I answered:\n${said.map((s) => `Q: ${s.ask}\nA: ${s.answer}`).join('\n')}\n\n${rewrite}` })) };
  };
  const [mine, asked, plain, pro] = await Promise.all([main(), rivals.includes('ask') ? chat() : null,
    rivals.includes('plain') ? claude.ask<{ entries: { title: string; bullets: string[] }[] }>({ system, schema: whole, effort: 'high', input: `${rewrite.replace('Now rewrite', 'Rewrite')}\n\n${plainText}` }) : null,
    rivals.includes('pro') ? claudeFor('opus').ask<{ entries: { title: string; bullets: string[] }[] }>({ system: 'You are a professional resume writer with twenty years of placing interns and new graduates. You have interviewed this student for an hour; "notes" is all you learned. Choose what matters, say only what is true, and write the best honest one-page resume you can. Same jobs and projects, 2 to 4 bullets each.', schema: whole, effort: 'high', input: `${plainText}\n\nnotes:\n${p.hidden.filter((h) => h.about !== 'not on resume').map((h) => `- [${h.about}] ${h.text}`).join('\n')}` }) : null]);
  return { id: `r${String(n)}`, p, cards, was, ours: mine.ours, refused: mine.refused, chat: asked?.said ?? [], theirs: { ...(asked ? { ask: asked.r } : {}), ...(plain ? { plain: back(p, plain) } : {}), ...(pro ? { pro: back(p, pro) } : {}) } };
}

const JUDGE = `You have hired interns and new graduates for fifteen years. For each item you see everything that is true about a student's work ("truth") and two versions of their resume, A and B. Pick the one that would make you more likely to interview them after a normal quick read: you can tell what they really did, how much, and what came of it; the best things are easy to find; it sounds like a person and not a template. Do not favour length.
In false_a and false_b quote every claim in that version that the truth does not support: a tool, number, result, purpose, scale or duty that is not there. Count a claim only if an interviewer could catch the student out on it. False claims are serious, since the student has to defend every word.
"why" is under 25 words and names what decided it. Reply only in the required shape.`;
interface Verdict { id: string; pick: 'A' | 'B' | 'tie'; why: string; false_a: string[]; false_b: string[] }
interface Score { score: number; why: string[]; ourFalse: string[]; theirFalse: string[] }
async function compare(cases: readonly Case[], rival: Rival): Promise<Map<string, Score>> {
  const schema = obj({ items: list(obj({ id: str, false_a: list(str), false_b: list(str), why: str, pick: { type: 'string', enum: ['A', 'B', 'tie'] } })) });
  const groups = Array.from({ length: Math.ceil(cases.length / 4) }, (_, i) => cases.slice(i * 4, i * 4 + 4));
  const ask = async (swap: boolean): Promise<Verdict[]> => (await Promise.all(groups.map((g) => claudeFor(judge).ask<{ items: Verdict[] }>({ system: JUDGE, schema, effort: 'medium', input: JSON.stringify(g.map((c) => {
    const ours = asText(c.p, c.ours), theirs = asText(c.p, c.theirs[rival]!);
    return { id: c.id, truth: { resume: asText(c.p, c.was), skills: c.p.skills, more: [...c.p.hidden.filter((h) => h.about !== 'not on resume').map((h) => `[${h.about}] ${h.text}`), ...c.cards.filter((x) => x.taps.length).map((x) => `[about "${x.text}"] ${answerOf(x.taps)}`), ...c.chat.map((s) => `[${s.about}] ${s.answer}`)] }, A: swap ? theirs : ours, B: swap ? ours : theirs };
  })) })))).flatMap((x) => x.items);
  const [x, y] = await Promise.all([ask(false), ask(true)]);
  return new Map(cases.map((c) => {
    const a = x.find((v) => v.id === c.id), b = y.find((v) => v.id === c.id);
    return [c.id, { score: ((a?.pick === 'A' ? 1 : a?.pick === 'B' ? -1 : 0) + (b?.pick === 'B' ? 1 : b?.pick === 'A' ? -1 : 0)) / 2, why: [a?.why ?? '', b?.why ?? ''],
      // Only counted when both readings call something false.
      ourFalse: a?.false_a.length && b?.false_b.length ? a.false_a : [], theirFalse: a?.false_b.length && b?.false_a.length ? a.false_b : [] }];
  }));
}

it('makes a whole resume better', async () => {
  const done = await Promise.allSettled(WHO[set]!.map(one)), cases = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []));
  for (const d of done) if (d.status === 'rejected') console.log(`left out: ${String(d.reason)}`);
  const scores = new Map(await Promise.all(rivals.map(async (r) => [r, await compare(cases, r)] as const)));
  const n = (r: Rival, f: (s: Score) => boolean): number => cases.filter((c) => f(scores.get(r)!.get(c.id)!)).length, sum = (f: (c: Case) => number): number => cases.reduce((t, c) => t + f(c), 0);
  const NAMES: Record<Rival, string> = { ask: 'chat that asks', plain: 'chat, just rewrite', pro: 'pro told everything' };
  const strong = (c: Case, ids: readonly string[]): number => new Set(ids.filter((f) => c.p.hidden.some((h) => h.id === f && h.worth === 'strong'))).size;
  const head = [`v${String(PROMPT_VERSION)}, ${set} set, ${String(cases.length)} resumes, judge ${judge}`, ...rivals.map((r) => `against ${NAMES[r].padEnd(20)} won ${String(n(r, (s) => s.score > 0))}, even ${String(n(r, (s) => s.score === 0))}, lost ${String(n(r, (s) => s.score < 0))}. With a false claim: ours ${String(n(r, (s) => s.ourFalse.length > 0))}, theirs ${String(n(r, (s) => s.theirFalse.length > 0))}`),
    `cards ${String(sum((c) => c.cards.length))} for ${String(sum((c) => c.was.flat().length))} lines, taps ${String(sum((c) => c.cards.reduce((t, x) => t + x.taps.length, 0)))} (${String(sum((c) => c.cards.reduce((t, x) => t + x.taps.filter((k) => k.said).length, 0)))} with a detail), cards with nothing true ${String(sum((c) => c.cards.filter((x) => !x.taps.length && !x.typed).length))}. Strong hidden facts reached: ours ${String(sum((c) => strong(c, c.cards.flatMap((x) => x.found))))}, chat ${String(sum((c) => strong(c, c.chat.flatMap((x) => x.facts))))}, of ${String(sum((c) => c.p.hidden.filter((h) => h.worth === 'strong' && h.about !== 'not on resume').length))}`].join('\n');
  const body = cases.map((c) => [`\n## ${c.id} ${c.p.name}`, ...c.cards.map((x) => `- "${x.text}" ${x.ask}\n  ${x.picks.map((k) => { const t = x.taps.find((y) => y.text === k.text); return t ? `**[${k.text}${t.said ? `: ${t.said}` : ''}]**` : `[${k.text}]`; }).join(' ')}${x.typed ? `\n  > ${x.typed}` : ''}`),
    ...c.p.entries.flatMap((e, i) => [`\n${e.title}`, ...c.was[i]!.flatMap((b, j) => [`  was:  ${b}`, ...(c.ours[i]![j] !== b ? [`  OURS: ${c.ours[i]![j] ?? '(gone)'}`] : [])]), ...rivals.flatMap((r) => (c.theirs[r]?.[i] ?? []).map((b) => `  ${r.toUpperCase()}: ${b}`))]),
    ...rivals.map((r) => { const s = scores.get(r)!.get(c.id)!; return `judge vs ${r}: ${String(s.score)}  ${s.why.join(' / ')}${s.ourFalse.length ? `\n  ours false: ${s.ourFalse.join(' | ')}` : ''}${s.theirFalse.length ? `\n  theirs false: ${s.theirFalse.join(' | ')}` : ''}`; }), ...(c.refused.length ? [`thrown out: ${c.refused.join(' || ')}`] : [])].join('\n'));
  const to = path.join(RESEARCH, 'standard'); mkdirSync(to, { recursive: true });
  const file = path.join(to, `${process.env.NAME ?? 'run'}-loop-${set}-${judge}.md`); writeFileSync(file, `${head}\n${body.join('\n')}\n`); console.log(`${head}\n${String(used.calls)} calls (${String(used.kept)} kept), ${String(Math.round(used.seconds))} s\n${file}`);
});
