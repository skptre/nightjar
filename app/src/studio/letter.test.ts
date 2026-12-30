import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { AskOptions, Engine } from './engine';
import { judgeResume } from './judge';
import { letterQuestions, storyLine, writeLetter } from './letter';
import { letterHead, letterPdf } from './pdf/letter-pdf';
import { openResume } from './pdf/resume-pdf';
import { LETTER_SYSTEM, type LetterReply } from './prompts';
import { makePdf } from './testing/make-pdf';
import { STUDENTS } from './testing/students';

const job = { title: 'Software Intern', company: 'Kestrel', text: '- Experience with Go' };
const resume = await openResume(await makePdf(STUDENTS.find((s) => s.id === 'sw-decent')!.resume)), lines = judgeResume(resume.lines);
const swaps = lines.find((l) => /shift swaps/.test(l.text))!;
/** Hands back these letters in turn, and calls every sentence true unless it is listed. */
function fake(letters: LetterReply['paragraphs'][], untrue: RegExp = /$^/): { engine: Engine; inputs: Record<string, unknown>[] } {
  const inputs: Record<string, unknown>[] = [];
  return { inputs, engine: { id: 't', state: async () => 'ready', ask: async <T,>({ system, input }: AskOptions): Promise<T> => {
    const data = JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(input)![1]!) as Record<string, unknown> & { sentences?: { id: string; text: string }[] };
    if (system === LETTER_SYSTEM) { inputs.push(data); return { paragraphs: letters[Math.min(inputs.length, letters.length) - 1] } as T; }
    return { items: data.sentences!.map((s) => ({ id: s.id, ok: !untrue.test(s.text), claim: untrue.test(s.text) ? 'made up' : '' })) } as T;
  } } };
}
const write = (f: ReturnType<typeof fake>, reason = '', hard = ''): ReturnType<typeof writeLetter> => writeLetter({ engine: f.engine }, { name: resume.name, lines }, new Map(), [], job, reason, hard);
const good: LetterReply['paragraphs'] = [{ part: 'open', text: 'I built an app for shift swaps, and I want to do that work as a Software Intern.' }, { part: 'story', text: 'The old way was messy. The app fixed it.' }];

describe('a cover letter', () => {
  it('asks for a reason and one story, and leaves the story out when nothing fits', () => {
    expect(letterQuestions('Kestrel', swaps).map((q) => q.ask)).toEqual(['Why Kestrel?', 'What was the hardest part of this?']);
    expect(letterQuestions('Kestrel', undefined)).toHaveLength(1);
    expect(storyLine(lines, new Map(), [{ met: true, lines: [swaps.id] }])?.id).toBe(swaps.id);
  });
  it('never gives a reason the person didn’t', async () => {
    const out = await write(fake([[...good, { part: 'why', text: 'I admire how Kestrel builds things.' }]]));
    expect(out.paragraphs.map((p) => p.part)).toEqual(['open', 'story']);
    const why = await write(fake([[...good, { part: 'why', text: 'I use Kestrel every week at the dining hall.' }]]), 'i use kestrel every week at the dining hall');
    expect(why.paragraphs.map((p) => p.part)).toEqual(['open', 'story', 'why']);
    expect((await write(fake([[...good, { part: 'why', text: 'I like it.' }]]), 'idk')).paragraphs).toHaveLength(2);
  });
  it('sends faults back once, then takes out what still isn’t true', async () => {
    const lie: LetterReply['paragraphs'] = [good[0]!, { part: 'story', text: 'The app fixed it. It taught me the value of patience.' }], f = fake([lie, lie], /patience/), out = await write(f);
    expect(f.inputs).toHaveLength(2);
    expect(f.inputs[1]!.problems).toMatchObject([{ sentence: 'It taught me the value of patience.' }]);
    expect(out.paragraphs[1]!.text).toBe('The app fixed it.'); expect(out.removed).toEqual(['It taught me the value of patience.']);
  });
  it.each([['a number nobody gave', 'It handled 900 swaps.'], ['a stock phrase', 'I am excited to apply for this role.'], ['a tool that isn’t theirs', 'I wrote it in Rust.']])('catches %s without Claude’s help', async (_, bad) => {
    const f = fake([[good[0]!, { part: 'story', text: `The app fixed it. ${bad}` }], good]), out = await write(f);
    expect(f.inputs).toHaveLength(2); expect(out.removed).toEqual([]); expect(out.paragraphs[1]!.text).not.toContain(bad);
  });
  it('doesn’t take "I’m" or "I’d" for a name', async () => {
    const f = fake([[good[0]!, { part: 'story', text: 'The app fixed it, and I’m glad I’d kept it small.' }]]);
    expect((await write(f)).removed).toEqual([]); expect(f.inputs).toHaveLength(1);
  });
  it('leaves nothing standing when nothing is true', async () => expect((await write(fake([good], /./))).paragraphs).toEqual([]));
});

describe('the letter as a PDF', () => {
  it('takes the name, contact line and lettering from the resume', () => {
    const head = letterHead(resume);
    expect(head).toMatchObject({ name: resume.name, look: 'serif' }); expect(head.contact).toContain('someone@example.com');
  });
  it('holds every word, in order, on one page', async () => {
    const body = `${'I built an app for shift swaps and about 40 people used it. '.repeat(12)}\n\nThe second part says “R&D costs $5”.`;
    const bytes = await letterPdf({ ...letterHead(resume), name: 'Ana Reyes' }, 'December 24, 2026', 'Dear Kestrel team,', body);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    const read = (await openResume(bytes)).text.replace(/\s+/g, ' ');
    expect(read).toContain('Dear Kestrel team, I built an app'); expect(read).toContain('“R&D costs $5”.'); expect(read.trim().endsWith('Ana Reyes')).toBe(true);
  });
  it('goes on to a second page rather than off the first, and never fails on a letter the font lacks', async () => {
    const bytes = await letterPdf(letterHead(resume), 'd', 'Dear 株式会社 team,', 'Łukasz wrote a longer line → here. '.repeat(160));
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
  });
});
