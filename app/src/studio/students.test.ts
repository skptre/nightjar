import { beforeAll, describe, expect, it } from 'vitest';
import { STUDENTS } from './testing/students';
import { makePdf } from './testing/make-pdf';
import { openResume, writeResume } from './pdf/resume-pdf';
import { judgeResume, type Judged } from './judge';
import { sortByRule } from './flow';
import { findSkills } from './skills';
import { check } from './verify';

const read = new Map<string, { bytes: Uint8Array; lines: Judged[]; text: string }>();
beforeAll(async () => {
  for (const [i, s] of STUDENTS.entries()) { const bytes = await makePdf(s.resume, i % 2 ? 'helvetica' : 'times'), r = await openResume(bytes); read.set(s.id, { bytes, lines: judgeResume(r.lines), text: r.text }); }
});
const bullets = (id: string): Judged[] => read.get(id)!.lines.filter((l) => l.kind === 'bullet');

describe.each(STUDENTS)('$id', (s) => {
  const written = s.resume.sections.flatMap((x) => x.entries ?? []).flatMap((e) => e.bullets);
  it('is read line for line', () => {
    expect(bullets(s.id).map((l) => l.text)).toEqual(written);
    expect(read.get(s.id)!.lines.filter((l) => l.kind === 'list')).toHaveLength(s.resume.sections.at(-1)!.lists!.length);
  });
  it('gets about as many questions as it needs', () => {
    const n = sortByRule(read.get(s.id)!.lines).questions.length;
    if (s.level === 'strong') expect(n).toBeLessThanOrEqual(1);
    else if (s.level === 'decent') expect(n).toBeLessThanOrEqual(4);
    else expect(n).toBeGreaterThanOrEqual(Math.ceil(written.length * 0.7));
  });
  it('is never told it has what it lacks', () => {
    for (const j of s.jobs) for (const trap of j.trap) {
      if (!findSkills(trap).length) continue;
      expect(findSkills(read.get(s.id)!.text).map((k) => k.name)).not.toContain(findSkills(trap)[0]!.name);
      for (const l of bullets(s.id)) expect(check(l.text.replace(/\.$/, ` with ${trap}.`), l.text, []).length).toBeGreaterThan(0);
    }
  });
  it('comes back unchanged when nothing changes', async () => {
    const { bytes, lines, text } = read.get(s.id)!, out = await writeResume(bytes, new Map(lines.map((l) => [l.id, l.text])));
    expect((await openResume(out.bytes)).text).toBe(text);
  });
});
it('rewords padding instead of asking about it', () => {
  expect(bullets('sw-padded').map((l) => l.verdict.call)).toEqual(['reword', 'reword', 'reword', 'reword']);
});
