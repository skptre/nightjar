/**
 * Counts instead of judging: for every true thing worth telling, does each page tell it? Pages are unnamed and in mixed order.
 *   npm run studio:count      RUNS=a.json,b.json (made by studio:fit with DUMP=), JUDGE=sonnet
 * The first run's rival pages are counted too. Prints totals, and wins per student.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { claudeFor, used } from './studio-claude';
import { list, obj, str, type Person } from './studio-people';

interface Case { id: string; p: Person; job: { title: string; required: string[]; work: string[]; preferred: string[] }; ours: string; theirs: Partial<Record<'same' | 'own', string>>; truth: string[] }
const AUDIT = `You check resume pages against lists. You never say which page is better.
For every page and every numbered fact give a mark: 2 when the page tells it with the part that makes it worth telling (what they did and what came of it, or the specific thing), 1 when the page only hints at it or leaves that part out, 0 when it is not there. Wording does not matter, only whether a reader would learn it.
For every page and every numbered need give a mark: 2 when a bullet about real work shows it, 1 when it is only named, as in a skills list, 0 when it is not there.
"false": every claim on that page an interviewer could catch the student out on because "truth" does not support it: a tool, number, result, purpose, scale or duty that is nowhere in it. Quote it. Usually there are none.
Marks are given in the order of the numbers, one for each.`;
it('counts', async () => {
  const runs = process.env.RUNS!.split(',').map((f) => ({ name: f.split('/').pop()!.replace('.json', ''), cases: JSON.parse(readFileSync(f, 'utf8')) as Case[] })), first = runs[0]!.cases;
  const pages = (c: Case): [string, string][] => { const all: [string, string][] = [...runs.map((r): [string, string] => [r.name, r.cases.find((x) => x.p.name === c.p.name && x.id === c.id)!.ours]), ...Object.entries(c.theirs)];
    const at = (n: string): string => createHash('sha256').update(c.p.name + c.id + n).digest('hex'); return all.sort((a, b) => (at(a[0]) < at(b[0]) ? -1 : 1)); };
  const groups = Array.from({ length: Math.ceil(first.length / 4) }, (_, i) => first.slice(i * 4, i * 4 + 4));
  const mark = { type: 'array', items: { type: 'integer', enum: [0, 1, 2] } }, strong = (c: Case): string[] => c.p.hidden.filter((h) => h.worth === 'strong').map((h) => h.text), needs = (c: Case): string[] => [...c.job.required, ...c.job.work];
  const got = (await Promise.all(groups.map((g) => claudeFor(process.env.JUDGE ?? 'sonnet').ask<{ students: { id: string; pages: { page: string; facts: number[]; needs: number[]; false: string[] }[] }[] }>({ system: AUDIT, effort: 'medium',
    schema: obj({ students: list(obj({ id: str, pages: list(obj({ page: str, facts: mark, needs: mark, false: list(str) })) })) }),
    input: JSON.stringify(g.map((c) => ({ id: c.id, truth: { resume: c.p.entries, skills: c.p.skills, more: c.truth }, facts: strong(c).map((x, i) => `${String(i + 1)}. ${x}`), needs: needs(c).map((x, i) => `${String(i + 1)}. ${x}`), pages: pages(c).map(([, t], i) => ({ page: `P${String(i + 1)}`, text: t })) }))) })))).flatMap((x) => x.students);
  const names = pages(first[0]!).map(([n]) => n).sort(), total = new Map(names.map((n) => [n, { facts: 0, needs: 0, false: 0, words: 0 }])), won: Record<string, number[]> = {}, say: string[] = [];
  for (const c of first) {
    const s = got.find((x) => x.id === c.id), mine = new Map<string, number>();
    if (!s) { say.push(`${c.id} not counted`); continue; }
    pages(c).forEach(([n, t], i) => {
      const p = s.pages.find((x) => x.page === `P${String(i + 1)}`), T = total.get(n)!, sum = (a: number[], most: number): number => a.slice(0, most).reduce((x, y) => x + y, 0);
      if (!p || p.facts.length !== strong(c).length || p.needs.length !== needs(c).length) say.push(`${c.id} ${n}: marks missing`);
      const f = sum(p?.facts ?? [], strong(c).length), d = sum(p?.needs ?? [], needs(c).length);
      T.facts += f; T.needs += d; T.false += p?.false.length ?? 0; T.words += t.split(/\s+/).length; mine.set(n, f + d);
      say.push(`${c.id} ${n.padEnd(6)} facts ${(p?.facts ?? []).join('')}  needs ${(p?.needs ?? []).join('')}${p?.false.length ? `  FALSE ${p.false.join(' | ')}` : ''}`);
    });
    for (const n of names) for (const r of Object.keys(first[0]!.theirs)) if (mine.has(r) && n !== r && runs.some((x) => x.name === n)) { const k = `${n} vs ${r}`; won[k] ??= [0, 0, 0]; const d = mine.get(n)! - mine.get(r)!; won[k][d > 0 ? 0 : d === 0 ? 1 : 2]!++; }
  }
  // How often luck alone, a fair coin, would do this well.
  const luck = (w: number, l: number): number => { const n = w + l; let p = 0, c = 1; for (let k = 0; k <= n; k++) { if (k >= w) p += c; c = (c * (n - k)) / (k + 1); } return p / 2 ** n; };
  const top = first.reduce((t, c) => t + strong(c).length * 2, 0), most = first.reduce((t, c) => t + needs(c).length * 2, 0);
  console.log([...say, ...[...total].map(([n, t]) => `${n.padEnd(6)} facts ${String(t.facts)}/${String(top)}  needs ${String(t.needs)}/${String(most)}  false ${String(t.false)}  words ${String(t.words)}`), ...Object.entries(won).map(([k, v]) => `${k}: more on ${String(v[0])}, same ${String(v[1])}, less ${String(v[2])}, by luck alone ${(luck(v[0]!, v[2]!) * 100).toFixed(1)}%`), `${String(used.calls)} calls`].join('\n'));
});
