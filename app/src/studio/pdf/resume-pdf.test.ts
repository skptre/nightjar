import { describe, expect, it } from 'vitest';
import { makePdf, type MadeResume } from '../testing/make-pdf';
import { fitsResume, openResume, writeResume } from './resume-pdf';

const MAYA: MadeResume = {
  name: 'Maya Torres', school: 'Lakeview State University, B.S. Computer Engineering',
  sections: [
    { heading: 'Experience', entries: [
      { title: 'Research Assistant, Robotics Lab', dates: 'Jan 2026 – Present', bullets: ['Worked on Python scripts for the robot’s sensor data.', 'Helped other students in the lab with the codebase, including setting up their machines, answering questions and reviewing their first changes before they were merged.'] },
      { title: 'Student Developer, Campus Dining', dates: 'May 2025 – Dec 2025', bullets: ['Made an app for shift swaps.'] }] },
    { heading: 'Projects', entries: [{ title: 'Maze Solver', bullets: ['Small robot that finds its way out of a maze.'] }] },
    { heading: 'Technical Skills', lists: ['Languages: JavaScript, SQL, Python, C++', 'Tools: Git, Linux, SolidWorks'] },
  ],
};
const LONG = 'Wrote Python scripts that clean the robot’s sensor data before every field test, which let the whole team rerun an old test at home instead of booking the pool again.';
const texts = async (b: Uint8Array): Promise<string[]> => (await openResume(b)).lines.map((l) => l.text);

describe.each(['times', 'helvetica'] as const)('a resume in %s', (face) => {
  it('is read into its parts', async () => {
    const r = await openResume(await makePdf(MAYA, face));
    expect(r.name).toBe('Maya Torres');
    expect(r.lines.map((l) => [l.section, l.kind, l.rows])).toEqual([['experience', 'bullet', 1], ['experience', 'bullet', 2], ['experience', 'bullet', 1], ['projects', 'bullet', 1], ['skills', 'list', 1], ['skills', 'list', 1]]);
    expect(r.lines[0]).toMatchObject({ current: true, entry: 'Research Assistant, Robotics Lab · Jan 2026 – Present', text: 'Worked on Python scripts for the robot’s sensor data.' });
    expect(r.lines[2]!.current).toBe(false);
    expect(new Set(r.lines.slice(0, 4).map((l) => l.entryIndex)).size).toBe(3);
  });
  it('changes only the lines asked for', async () => {
    const before = await makePdf(MAYA, face), r = await openResume(before);
    const { bytes, problems } = await writeResume(before, new Map([[r.lines[2]!.id, 'Built a shift-swap app that about 40 people used.'], [r.lines[4]!.id, 'Languages: Python, C++, JavaScript, SQL']]));
    expect(problems.size).toBe(0);
    const was = r.lines.map((l) => l.text), now = await texts(bytes);
    expect(now[2]).toBe('Built a shift-swap app that about 40 people used.');
    expect(now[4]).toBe('Languages: Python, C++, JavaScript, SQL');
    expect(now.filter((_, i) => i !== 2 && i !== 4)).toEqual(was.filter((_, i) => i !== 2 && i !== 4));
    expect((await openResume(bytes)).text.replace(now[2]!, was[2]!).replace(now[4]!, was[4]!)).toBe(r.text);
  });
  it('can go back to the original wording', async () => {
    const before = await makePdf(MAYA, face), r = await openResume(before), same = await writeResume(before, new Map(r.lines.map((l) => [l.id, l.text])));
    expect((await openResume(same.bytes)).text).toBe(r.text);
  });
  it('says no rather than break the layout', async () => {
    const before = await makePdf(MAYA, face), r = await openResume(before);
    const { bytes, problems } = await writeResume(before, new Map([[r.lines[0]!.id, 'Wrote Python scripts '.repeat(12)], ['p9b9', 'Nothing here']]));
    expect([...problems].map(([k, v]) => [k, v.kind])).toEqual([['p9b9', 'gone'], [r.lines[0]!.id, 'length']]);
    expect(await texts(bytes)).toEqual(r.lines.map((l) => l.text));
  });
  it('makes room for one more row, and closes up after one less', async () => {
    const before = await makePdf(MAYA, face), r = await openResume(before), [first, second] = r.lines, step = r.blocks.get(second!.id)!.lines;
    const rows = async (b: Uint8Array): Promise<number[]> => { const o = await openResume(b); return o.lines.map((l) => o.blocks.get(l.id)!.lines[0]!.y); };
    const was = await rows(before), by = step[0]!.y - step[1]!.y;
    const grown = await writeResume(before, new Map([[first!.id, LONG]])), now = await openResume(grown.bytes);
    expect(grown.problems.size).toBe(0);
    expect(now.lines[0]).toMatchObject({ text: LONG, rows: 2 });
    expect(now.lines.slice(1).map((l) => l.text)).toEqual(r.lines.slice(1).map((l) => l.text));
    (await rows(grown.bytes)).forEach((y, k) => expect(y).toBeCloseTo(was[k]! - (k ? by : 0), 2));
    const shrunk = await writeResume(before, new Map([[second!.id, 'Reviewed first changes.']]));
    (await rows(shrunk.bytes)).forEach((y, k) => expect(y).toBeCloseTo(was[k]! + (k > 1 ? by : 0), 2));
    expect(shrunk.rows[0]!.filter((x) => x.line === r.lines[2]!.id)[0]!.y).toBeCloseTo(was[2]! + by, 2);
  });
  it('stops when the page is full, counting what is already on it', async () => {
    const full: MadeResume = { ...MAYA, sections: [{ heading: 'Experience', entries: Array.from({ length: 60 }, (_, i) => ({ title: `Role ${String(i)}`, dates: 'May 2025 – Dec 2025', bullets: ['Made an app for shift swaps.', 'Fixed the online menu for the dining hall.'] })) }] };
    let before = await makePdf(MAYA, face);
    // As many jobs as the page holds.
    for (let n = 1; n < 60; n++) { const next = await makePdf({ ...full, sections: [{ heading: 'Experience', entries: full.sections[0]!.entries!.slice(0, n) }] }, face); const o = await openResume(next); if (o.pages > 1 || Math.min(...[...o.blocks.values()].flatMap((b) => b.lines.map((l) => l.y))) < 40) break; before = next; }
    const { lines } = await openResume(before), taken = new Map<string, string>();
    let fit: unknown = true;
    for (const l of lines) { fit = await fitsResume(before, l.id, LONG, taken); if (fit !== true) break; taken.set(l.id, LONG); }
    expect(fit).toBe('page');
    expect((await writeResume(before, taken)).problems.size).toBe(0);
    // Any of them can be taken back and the rest still go in.
    taken.delete([...taken.keys()][0]!);
    expect((await writeResume(before, taken)).problems.size).toBe(0);
  });
});

describe('untidy files', () => {
  const page = async (content: string): Promise<Uint8Array> => {
    const { PDFDocument, PDFName, StandardFonts } = await import('pdf-lib');
    const doc = await PDFDocument.create(), at = doc.addPage([612, 792]), font = await doc.embedFont(StandardFonts.Helvetica);
    at.node.setFontDictionary(PDFName.of('F1'), font.ref);
    at.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
    return doc.save({ useObjectStreams: false });
  };
  const row = (y: number, text: string, end = ''): string => `BT/F1 10 Tf 1 0 0 1 60 ${y} Tm 0 Tc<95>Tj ET BT/F1 10 Tf 1 0 0 1 72 ${y} Tm 0 Tc[(${text})]TJ${end} ET\n`;
  const text = 'BT/F1 12 Tf 1 0 0 1 60 740 Tm(Maya Torres)Tj ET BT/F1 12 Tf 1 0 0 1 60 720 Tm(EXPERIENCE)Tj ET BT/F1 10 Tf 1 0 0 1 60 700 Tm(Research Assistant, Lab)Tj ET\n'
    // Word can leave spaces after the last word of a row.
    + row(680, 'Made an app for the robotics lab.', '(   )Tj') + row(666, 'Wrote tests for navigation code that runs on every change we make to it.') + row(652, 'Fixed the arm so that it stops before it reaches the edge of the table.');
  it('leaves no stray space inside the new words', async () => {
    const before = await page(text), r = await openResume(before), said = 'Made an app that the whole robotics lab and two others use.';
    expect((await openResume((await writeResume(before, new Map([[r.lines[0]!.id, said]]))).bytes)).lines[0]!.text).toBe(said);
  });
  it('keeps a sidebar apart, and never moves one side without the other', async () => {
    const side = ['Python', 'React Native', 'SolidWorks', 'Git', 'Figma', 'Linux and Bash', 'SQL', 'MATLAB', 'Excel', 'Onshape'].map((t, i) => `BT/F1 10 Tf 1 0 0 1 40 ${String(700 - i * 20)} Tm(${t})Tj ET\n`).join('');
    const main = Array.from({ length: 10 }, (_, i) => row(700 - i * 20, `Built part ${String(i)} of the arm${' and tested it'.repeat(i % 3)}.`).replace(' 60 ', ' 200 ').replace(' 72 ', ' 212 ')).join('');
    const before = await page(`BT/F1 12 Tf 1 0 0 1 200 740 Tm(PROJECTS)Tj ET BT/F1 10 Tf 1 0 0 1 200 722 Tm(Robot arm for the club)Tj ET\n${side}${main}`), r = await openResume(before), l = r.lines.find((x) => x.text === 'Built part 3 of the arm.')!;
    expect(l.room.most).toBeUndefined();
    expect(await fitsResume(before, l.id, 'Built part 3 of the arm and the grip.')).toBe(true);
    expect(await fitsResume(before, l.id, 'Built part 3 of the arm and tested it with the whole club watching.')).toBe('page');
  });
  /** LaTeX sets the bullet's dot a little higher than the words, and a degree sign as a small raised letter. */
  const latex = (y: number, body: string): string => `BT/F1 8 Tf 1 0 0 1 60 ${String(y + 1.4)} Tm 0 Tc<95>Tj ET ${body}\n`;
  const words = (x: number, y: number, t: string, size = 10): string => `BT/F1 ${String(size)} Tf 1 0 0 1 ${String(x)} ${String(y)} Tm 0 Tc(${t})Tj ET `;
  const raised = 'BT/F1 12 Tf 1 0 0 1 60 740 Tm(Maya Torres)Tj ET BT/F1 12 Tf 1 0 0 1 60 720 Tm(EXPERIENCE)Tj ET BT/F1 10 Tf 1 0 0 1 60 700 Tm(Research Assistant, Lab)Tj ET\n'
    + latex(680, words(72, 680, 'Held the arm within ~7') + words(171.6, 683.6, '\\260', 7) + words(177.5, 680, 'of level while it moved across the') + words(72, 666, 'whole table and back.')) + latex(652, words(72, 652, 'Fixed the online menu.'));
  it('reads a raised dot and a small raised sign as part of their line', async () => {
    const r = await openResume(await page(raised));
    expect(r.lines.map((l) => [l.text, l.rows])).toEqual([['Held the arm within ~7° of level while it moved across the whole table and back.', 2], ['Fixed the online menu.', 1]]);
  });
  it('leaves none of the old letters behind under a raised dot', async () => {
    const before = await page(raised), r = await openResume(before), said = 'Kept the arm within ~7° of level while it crossed the table.';
    const { bytes, problems } = await writeResume(before, new Map([[r.lines[0]!.id, said]])), now = await openResume(bytes);
    expect(problems.size).toBe(0);
    expect(now.lines.map((l) => l.text)).toEqual([said, 'Fixed the online menu.']);
    expect(now.text).not.toContain('Held'); expect(now.text).not.toContain('whole');
  });
  it('moves rows whose instructions have no space between them', async () => {
    const said = 'Made an app that the whole robotics lab and two other labs on the floor use to book the arm.';
    const before = await page(text), r = await openResume(before), { bytes, problems } = await writeResume(before, new Map([[r.lines[0]!.id, said]])), now = await openResume(bytes);
    expect(problems.size).toBe(0);
    expect(now.lines.map((l) => l.text)).toEqual([said, r.lines[1]!.text, r.lines[2]!.text]);
    expect(now.blocks.get(now.lines[2]!.id)!.lines[0]!.x).toBeCloseTo(72, 2);
  });
});

describe('files that can’t be edited', () => {
  it.each([['not-pdf', new TextEncoder().encode('hello')], ['damaged', new TextEncoder().encode('%PDF-1.7 nothing else')]] as const)('explains %s', async (problem, bytes) => {
    await expect(openResume(bytes)).rejects.toMatchObject({ problem });
  });
  it('explains a page with no words', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create(); doc.addPage();
    await expect(openResume(await doc.save())).rejects.toMatchObject({ problem: 'scan' });
  });
});
