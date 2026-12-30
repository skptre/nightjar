import { describe, expect, it } from 'vitest';
import { makePdf, type MadeResume } from '../testing/make-pdf';
import { arrangeResume, openResume } from './resume-pdf';
import { orderFor, orderForJob } from './arrange';
import { readPage } from './pdf-text';
import type { Ask } from '../job';

const MADE: MadeResume = { name: 'Maya Torres', school: 'Lakeview State University', sections: [
  { heading: 'Experience', entries: [{ title: 'Cashier, Corner Store', dates: 'Jun 2025 – Aug 2025', bullets: ['Closed the store alone on weeknights.', 'Trained two new cashiers on the register and showed both of them how to count the drawer at the end of every shift without a manager.'] }] },
  { heading: 'Projects', entries: [{ title: 'Maze Solver', dates: 'Fall 2025', bullets: ['Built a small robot that finds its way out of a maze.'] }, { title: 'Trail Finder', dates: 'Spring 2026', bullets: ['Built an offline trail map app.', 'Tested it with hikers on two trails.'] }] },
  { heading: 'Skills', lists: ['Languages: Python, C++, SQL'] }] };
const ys = (r: Awaited<ReturnType<typeof openResume>>): number[] => [...r.blocks.values()].flatMap((b) => b.lines.map((l) => l.y));

describe.each(['times', 'helvetica'] as const)('moving parts of a resume in %s', (face) => {
  it('puts projects above jobs, and the best project first, with every word intact', async () => {
    const before = await makePdf(MADE, face), r = await openResume(before), trail = r.parts.find((p) => p.name.startsWith('Trail'))!.id;
    const made = (await arrangeResume(before, orderFor(r, 'projects', [trail])))!, now = await openResume(made.bytes);
    expect(now.lines.map((l) => l.entry.split(' ·')[0])).toEqual(['Trail Finder', 'Trail Finder', 'Maze Solver', 'Cashier, Corner Store', 'Cashier, Corner Store', '']);
    expect([...now.text.split('\n')].sort()).toEqual([...r.text.split('\n')].sort());
    expect(now.lines.map((l) => r.lines.find((x) => x.id === made.ids.get(l.id))!.text)).toEqual(now.lines.map((l) => l.text));
    // Same height overall, and what stands below doesn't move.
    expect(Math.min(...ys(now))).toBeCloseTo(Math.min(...ys(r)), 1);
  });
  it('gives the original back when put back', async () => {
    const before = await makePdf(MADE, face), r = await openResume(before), once = await openResume((await arrangeResume(before, orderFor(r, 'projects')))!.bytes);
    const twice = await openResume((await arrangeResume((await arrangeResume(before, orderFor(r, 'projects')))!.bytes, orderFor(once, 'experience')))!.bytes);
    expect(twice.text).toBe(r.text);
  });
});
it('leaves the order alone when it is already right, or there is nothing to swap', async () => {
  const r = await openResume(await makePdf(MADE));
  expect(orderFor(r, 'experience')).toEqual([]);
  expect(orderFor(await openResume(await makePdf({ ...MADE, sections: [MADE.sections[0]!, MADE.sections[2]!] })), 'projects')).toEqual([]);
});
it('won’t move a section that runs over the page', async () => {
  const long = await makePdf({ ...MADE, sections: [{ heading: 'Experience', entries: Array.from({ length: 16 }, (_, i) => ({ title: `Role ${String(i)}`, dates: 'Jun 2025 – Aug 2025', bullets: ['Closed the store alone.', 'Trained two new cashiers.'] })) }, MADE.sections[1]!] }), r = await openResume(long);
  expect(r.pages).toBe(2);
  expect(await arrangeResume(long, orderFor(r, 'projects'))).toBeNull();
});

it('raises projects for a job only when they show clearly more of it than the jobs do', async () => {
  const ask = (name: string, need: Ask['need'] = 'required'): Ask => ({ names: [name], need, from: name, lines: [], met: true });
  const r = await openResume(await makePdf(MADE)), text = (id: string): string => r.lines.find((l) => l.id === id)!.text;
  const says = (id: string): string => (text(id).includes('trail map') ? `${text(id)} Wrote it in Swift with SQLite.` : text(id));
  const [first, second] = orderForJob(r, 'App Developer Intern', [ask('Swift'), ask('SQLite')], says);
  expect(first!.map((id) => r.parts.find((p) => p.id === id)!.name)).toEqual(['Projects', 'Experience']);
  expect(r.parts.find((p) => p.id === second![0])!.name).toContain('Trail Finder');
  expect(orderForJob(r, 'App Developer Intern', [ask('Rust')], says)).toEqual([]);
  // A real internship that shows as much stays on top.
  const intern = await openResume(await makePdf({ ...MADE, sections: [{ heading: 'Experience', entries: [{ title: 'Software Intern, Ridgeline', dates: 'Jun 2025 – Aug 2025', bullets: ['Built two screens in Swift with SQLite.'] }] }, MADE.sections[1]!] }));
  expect(orderForJob(intern, 'App Developer Intern', [ask('Swift'), ask('SQLite')], (id) => intern.lines.find((l) => l.id === id)!.text).filter((o) => o.some((id) => id.startsWith('s')))).toEqual([]);
  // So does a job by the same name, however little it says.
  const quiet = await openResume(await makePdf({ ...MADE, sections: [{ heading: 'Experience', entries: [{ title: 'Wealth Management Intern, Harrow', dates: 'Jun 2025 – Aug 2025', bullets: ['Helped the team get ready for client meetings.'] }] }, MADE.sections[1]!] }));
  expect(orderForJob(quiet, 'Wealth Management Summer Intern', [ask('Swift'), ask('SQLite')], (id) => `${quiet.lines.find((l) => l.id === id)!.text} ${quiet.lines.find((l) => l.id === id)!.section === 'projects' ? 'Swift SQLite' : ''}`).filter((o) => o.some((id) => id.startsWith('s')))).toEqual([]);
});

it('leaves the window the whole page is drawn through where it was', async () => {
  // Browsers start a page with one. Moving it would hide words that are still in the file.
  const { PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create(), at = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  at.node.setFontDictionary(PDFName.of('F1'), font.ref); at.node.setFontDictionary(PDFName.of('F2'), bold.ref);
  const put = (y: number, words: string, x = 60, f = 'F1', size = 10): string => `BT /${f} ${String(size)} Tf 1 0 0 1 ${String(x)} ${String(y)} Tm (${words}) Tj ET\n`, dot = (y: number, words: string): string => put(y, '\\225', 60) + put(y, words, 72);
  at.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(`q 0 0 612 792 re W n\n${put(740, 'Maya Torres', 60, 'F2', 16)}${put(560, 'EXPERIENCE', 60, 'F2', 12)}${put(540, 'Cashier, Corner Store', 60, 'F2')}${dot(520, 'Closed the store alone on most weeknights.')}${dot(506, 'Trained two new cashiers on the register.')}${put(400, 'PROJECTS', 60, 'F2', 12)}${put(380, 'Trail Finder', 60, 'F2')}${dot(360, 'Built an offline trail map app for hikers.')}${put(100, 'SKILLS', 60, 'F2', 12)}${put(80, 'Languages: Python, Swift, SQL')}Q`)));
  const before = await doc.save({ useObjectStreams: false }), r = await openResume(before), made = await arrangeResume(before, orderFor(r, 'projects'));
  expect((await openResume(made!.bytes)).lines[0]!.text).toBe('Built an offline trail map app for hikers.');
  const windows = async (b: Uint8Array): Promise<number[][]> => readPage(await PDFDocument.load(b), 0).shapes.filter((s) => s.clip).map((s) => [s.y0, s.y1]);
  expect(await windows(made!.bytes)).toEqual(await windows(before));
  expect(await windows(before)).toEqual([[0, 792]]);
});
