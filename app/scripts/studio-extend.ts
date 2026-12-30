/**
 * Rewrite first, then add one answer: the second, smaller call (`extendBank`) on an invented student.
 * Two calls at most (the first replays free when kept).   CALLS=2 npm run studio:extend
 */
import { it } from 'vitest';
import { buildBank, extendBank, mainPage } from '@/studio/bank';
import { MODEL } from '@/studio/engine';
import { judgeResume } from '@/studio/judge';
import { fitsResume, openResume } from '@/studio/pdf/resume-pdf';
import { MORE } from '@/studio/remember';
import { makePdf } from '@/studio/testing/make-pdf';
import { STUDENTS } from '@/studio/testing/students';
import type { Fact } from '@/studio/verify';
import { claudeFor, used } from './studio-claude';

it('adds an answer after the rewrite, in one smaller call', async () => {
  const student = STUDENTS.find((s) => s.id === 'sw-decent')!, bytes = await makePdf(student.resume, 'times'), resume = await openResume(bytes), lines = judgeResume(resume.lines);
  const common = { engine: claudeFor(process.env.MODEL ?? MODEL) }, fits = (id: string, words: string, others?: ReadonlyMap<string, string>) => fitsResume(bytes, id, words, others);
  const first = (await buildBank(common, lines, [])).bank;
  const swap = lines.find((l) => /shift swaps/.test(l.text))!;
  const facts: Fact[] = [{ id: 'a1', text: 'About 40 people on the dining hall crew used it every week, and it cut no-shows', source: 'answer', line: swap.id, topic: 'result', question: MORE }];
  const { bank, refused } = await extendBank(common, first, lines, facts);
  const before = await mainPage(first, lines, fits), after = await mainPage(bank, lines, fits);
  const show = (s: { line: string; after: string }[]) => s.map((x) => `  ${lines.find((l) => l.id === x.line)!.text.slice(0, 60)}\n    -> ${x.after}`).join('\n');
  console.log(`first rewrite (${String(first.bullets.length)} bullets):\n${show(before)}\n\nafter the answer (${String(bank.bullets.length)} bullets):\n${show(after)}`);
  console.log(`refused: ${JSON.stringify(refused)}`);
  const untouched = first.bullets.filter((b) => lines.find((l) => l.id === b.line)?.entry !== swap.entry);
  console.log(`other jobs kept as they were: ${String(untouched.every((b) => bank.bullets.some((x) => x.text === b.text)))}; the answer used: ${String(after.some((s) => s.line === swap.id && /40/.test(s.after)))}`);
  console.log(`${String(used.calls)} calls, ${String(used.kept)} replayed free, ${String(used.read)} tokens read, ${String(used.out)} written`);
});
