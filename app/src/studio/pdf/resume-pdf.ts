/** Opens a resume PDF, tells what can be edited, and writes a new copy with some lines changed. */
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import { addWholeFont, alikeSigns, layOut, readPage, titleOf, writeEdits, type Bullet, type EditProblem, type PageText, type PdfFont, type Placement } from './pdf-text';
import { plan } from './plan';
import { bulletsOf, partsOf } from '../split';
import { arrange, type Order } from './arrange';
import { wholeFont } from './fonts';
import { readStructure, room, type Resume } from '../reader';

export const MAX_RESUME_BYTES = 4 * 1024 * 1024;

export type OpenProblem = 'not-pdf' | 'too-big' | 'locked' | 'damaged' | 'scan' | 'nested' | 'unreadable' | 'long';
export const OPEN_PROBLEMS: Record<OpenProblem, string> = {
  'not-pdf': 'That isn’t a PDF. Export your resume as a PDF and pick that.',
  'too-big': 'That file is over 4 MB. A resume is usually well under 1.',
  locked: 'That PDF is locked with a password. Save a copy without one.',
  damaged: 'That PDF couldn’t be opened. Export it again and pick the new one.',
  nested: 'That PDF stores its words inside a picture frame that can’t be edited yet. Export it again from the program you wrote it in.',
  scan: 'That PDF is a picture, so there are no words to edit. Export it from the program you wrote it in.',
  unreadable: 'The letters in that PDF can’t be read back. Export it again, or print it to PDF from another program.',
  long: 'That PDF is over 6 pages, so it doesn’t look like a resume.',
};
export class ResumeOpenError extends Error { constructor(readonly problem: OpenProblem) { super(OPEN_PROBLEMS[problem]); } }

async function load(bytes: Uint8Array): Promise<{ doc: PDFDocument; pages: PageText[] }> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); } catch (error) {
    throw new ResumeOpenError(/encrypt/i.test(String(error)) ? 'locked' : 'damaged');
  }
  if (doc.getPageCount() > 6) throw new ResumeOpenError('long');
  try { return { doc, pages: doc.getPageIndices().map((i) => readPage(doc, i)) }; } catch { throw new ResumeOpenError('damaged'); }
}

export async function openResume(bytes: Uint8Array): Promise<Resume> {
  if (bytes.length > MAX_RESUME_BYTES) throw new ResumeOpenError('too-big');
  if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new ResumeOpenError('not-pdf');
  const { doc, pages } = await load(bytes);
  const letters = pages.reduce((n, p) => n + p.glyphs.length, 0);
  if (letters - pages.reduce((n, p) => n + p.hidden, 0) < 80) throw new ResumeOpenError(pages.some((p) => p.nested) ? 'nested' : 'scan');
  if (pages.reduce((n, p) => n + p.unreadable, 0) > letters * 0.05) throw new ResumeOpenError('unreadable');
  const resume = readStructure(pages);
  for (const l of resume.lines) {
    // What the page itself allows: one row more, or fewer than now.
    const b = resume.blocks.get(l.id)!, page = pages[b.page]!, n = b.lines.length, height = doc.getPage(b.page).getHeight();
    const can = (rows: number): boolean => !('short' in plan(page, height, [{ bullet: b, lines: Array.from({ length: rows }, () => []) }]));
    if (can(n + 1)) l.room.most = room(b, n + 1).max;
    if (n > 1 && can(n - 1)) l.room.min = 1;
  }
  return resume;
}

export type Problem = EditProblem | { kind: 'gone' } | { kind: 'page' };
/** Where a row of the original page stands now, and the editable line it belongs to. */
export interface Row { y: number; size: number; line?: string }
export interface Written { bytes: Uint8Array; problems: Map<string, Problem>; rows: Row[][] }
type Laid = Omit<Placement, 'ys'> & { loose: boolean };

/** Breaks the new words of one page into rows. */
async function layOutPage(doc: PDFDocument, page: PageText, blocks: ReadonlyMap<string, Bullet>, words: ReadonlyMap<string, string>, problems: Map<string, Problem>, whole = new Map<PdfFont, PdfFont>()): Promise<Laid[]> {
  const edits: Laid[] = [];
  for (const bullet of blocks.values()) {
    if (bullet.page !== page.index) continue;
    const text = words.get(bullet.id);
    if (text === undefined || text === bullet.text) continue;
    let laid = layOut(page, bullet, text, (f) => whole.get(f));
    if (!('lines' in laid) && laid.kind === 'letters') {
      // Only now is the complete font worth adding to the file.
      const title = partsOf(text).some((p) => p.title) ? titleOf(page, bullet)?.glyph.font : undefined;
      for (const font of new Set([...bullet.lines.flatMap((l) => l.words.flatMap((w) => w.glyphs.map((g) => g.font))), ...(title ? [title] : [])])) {
        if (whole.has(font)) continue;
        const bytes = await wholeFont(font.name);
        const added = bytes && await addWholeFont(doc, page, font, bytes);
        if (added && !whole.has(font)) whole.set(font, added);
      }
      laid = layOut(page, bullet, text, (f) => whole.get(f));
    }
    if ('lines' in laid) edits.push({ bullet, ...laid });
    else problems.set(bullet.id, laid);
  }
  return edits;
}

/** `words` holds the new text for each line, by its id. Lines that can't be drawn cleanly are left as they were and reported. */
export async function writeResume(original: Uint8Array, words: ReadonlyMap<string, string>): Promise<Written> {
  const { doc, pages } = await load(original);
  doc.registerFontkit(fontkit);
  const problems = new Map<string, Problem>(), rows: Row[][] = [];
  const blocks = readStructure(pages).blocks;
  for (const id of words.keys()) if (!blocks.has(id)) problems.set(id, { kind: 'gone' });
  for (const page of pages) {
    const edits = await layOutPage(doc, page, blocks, words, problems), height = doc.getPage(page.index).getHeight();
    let made = plan(page, height, edits);
    if ('short' in made) {
      // The page can't take them all, so only those that keep their height go in.
      for (const e of edits) if (resized(e)) problems.set(e.bullet.id, { kind: 'page' });
      made = plan(page, height, edits.filter((e) => !resized(e)));
    }
    if ('short' in made) continue;
    const { shift } = made;
    if (made.edits.length) writeEdits(doc, page, made.edits, shift);
    const owner = new Map([...blocks.values()].filter((b) => b.page === page.index).flatMap((b) => b.lines.map((l) => [l.y, b.id] as const)));
    rows.push(page.lines.map((l) => { const line = owner.get(l.y); return { y: l.y + shift(l.y), size: l.words[0]!.size, ...(line ? { line } : {}) }; }));
  }
  return { bytes: await doc.save({ updateFieldAppearances: false }), problems, rows };
}
const resized = (e: Laid): boolean => e.lines.length !== e.bullet.lines.length || Boolean(e.starts?.length);

export type Fit = true | 'length' | 'letters' | 'page' | 'loose';
interface Reading { doc: PDFDocument; pages: PageText[]; structure: Resume; whole: Map<PdfFont, PdfFont> }
/** Trying one wording after another reads the file once. Nothing is ever written into this copy. */
const readings = new WeakMap<Uint8Array, Promise<Reading>>();
function reading(original: Uint8Array): Promise<Reading> {
  let r = readings.get(original);
  if (!r) {
    r = load(original).then(({ doc, pages }) => { doc.registerFontkit(fontkit); return { doc, pages, structure: readStructure(pages), whole: new Map<PdfFont, PdfFont>() }; });
    r.catch(() => readings.delete(original));
    readings.set(original, r);
  }
  return r;
}
/**
 * Whether one line can say this. `others` are wordings already on the page. Only the ones that grew
 * count against the space, so taking any of them back later can never push this one out.
 */
export async function fitsResume(original: Uint8Array, line: string, text: string, others: ReadonlyMap<string, string> = new Map()): Promise<Fit> {
  const { doc, pages, structure, whole } = await reading(original), blocks = structure.blocks, b = blocks.get(line);
  if (!b) return 'length';
  const page = pages[b.page]!, problems = new Map<string, Problem>();
  const edits = await layOutPage(doc, page, blocks, new Map([...others, [line, text]]), problems, whole);
  const bad = problems.get(line);
  if (bad) return bad.kind === 'letters' ? 'letters' : 'length';
  const mine = edits.find((e) => e.bullet.id === line);
  if (!mine || !resized(mine)) return true;
  const more = (e: Laid): boolean => e.lines.length > e.bullet.lines.length || Boolean(e.starts?.length), grows = more(mine);
  if ('short' in plan(page, doc.getPage(b.page).getHeight(), grows ? edits.filter(more) : [mine])) return 'page';
  if (mine.starts?.length) {
    // Two bullets have to read back as two, just as anyone's software will see them.
    const was = structure.lines.map((l) => l.text), at = [...blocks.keys()].indexOf(line), parts = bulletsOf(text), names = partsOf(text).filter((p) => p.title);
    const again = await openResume((await writeResume(original, new Map([[line, text]]))).bytes), now = again.lines.map((l) => l.text);
    if (names.some((n) => !again.parts.some((p) => p.kind === 'entry' && p.name === n.text)) || again.pages !== doc.getPageCount()) return 'length';
    if (alikeSigns(now.join('\n')) !== alikeSigns([...was.slice(0, at), ...parts, ...was.slice(at + 1)].join('\n'))) return 'length';
  }
  return mine.loose ? 'loose' : true;
}

export interface Arranged { bytes: Uint8Array; /** The id a line had in the original, by the id it has here. */ ids: ReadonlyMap<string, string>; /** For each page, where each row of the original went. */ rows: number[][] }
/** The same resume with some parts in another order, or null when this file can't be rearranged without a trace. */
export async function arrangeResume(original: Uint8Array, order: Order): Promise<Arranged | null> {
  const { doc, pages } = await load(original), was = readStructure(pages);
  const shifts = arrange(was, pages, pages.map((p) => doc.getPage(p.index).getHeight()), order);
  if (!shifts) return null;
  for (const p of pages) if (p.lines.some((l) => shifts[p.index]!(l.y))) writeEdits(doc, p, [], shifts[p.index]!);
  const bytes = await doc.save({ updateFieldAppearances: false }), { pages: after } = await load(bytes), now = readStructure(after);
  // Read back like any other file: every line has to be there, whole, under the same job.
  const ids = new Map<string, string>();
  for (const l of was.lines) {
    const b = was.blocks.get(l.id)!, y = b.lines[0]!.y + shifts[b.page]!(b.lines[0]!.y);
    const twin = now.lines.find((x) => { const c = now.blocks.get(x.id)!; return !ids.has(x.id) && c.page === b.page && Math.abs(c.lines[0]!.y - y) < 0.7 && Math.abs(c.lines[0]!.x - b.lines[0]!.x) < 0.7; });
    if (!twin || twin.text !== l.text || twin.entry !== l.entry || twin.section !== l.section || twin.rows !== l.rows) return null;
    ids.set(twin.id, l.id);
  }
  if (now.lines.length !== was.lines.length) return null;
  const rows = pages.map((p) => p.lines.map((l) => after[p.index]!.lines.findIndex((x) => Math.abs(x.y - l.y - shifts[p.index]!(l.y)) < 0.7 && Math.abs(x.x - l.x) < 0.7)));
  return rows.some((p) => p.includes(-1)) ? null : { bytes, ids, rows };
}
