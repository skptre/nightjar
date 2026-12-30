/** The resume while it is being worked on: any set of wordings, as a finished PDF and as pictures of its pages. */
import { drawPdf, type Drawn } from './pdf/draw';
import { arrangeResume, fitsResume, openResume, writeResume, type Row } from './pdf/resume-pdf';
import type { Order } from './pdf/arrange';
import type { Resume } from './reader';
import { bulletsOf } from './split';
import type { Fits } from './flow';

/** `rows` tells where each row of the original stands, so the page can be seen making room. */
export interface Baked { bytes: Uint8Array; resume: Resume; pages: Drawn[]; rows: Row[][] }
const KEEP = 6;

export class ResumeDocument {
  private readonly baked = new Map<string, Promise<Baked>>();
  /** A line of the file by the name everyone else knows it by, and back. Only a rearranged file has other names. */
  private readonly files: ReadonlyMap<string, string>;
  private constructor(readonly original: Uint8Array, readonly resume: Resume, private readonly names: ReadonlyMap<string, string> = new Map(), /** For each page, where each row of the file it came from went. */ readonly moved: readonly (readonly number[])[] | null = null) {
    this.files = new Map([...names].map(([file, name]) => [name, file]));
  }
  static async open(bytes: Uint8Array): Promise<ResumeDocument> { return new ResumeDocument(bytes, await openResume(bytes)); }

  /** The same resume with parts in another order, its lines still under the same ids. Null when it can't be done cleanly. */
  async arranged(order: Order): Promise<ResumeDocument | null> {
    const made = await arrangeResume(this.original, order).catch(() => null);
    return made && new ResumeDocument(made.bytes, renamed(await openResume(made.bytes), made.ids), made.ids, made.rows);
  }
  private inFile(words: ReadonlyMap<string, string>): Map<string, string> { return new Map([...words].map(([id, w]) => [this.files.get(id) ?? id, w])); }

  readonly fits: Fits = (line, words, others) => fitsResume(this.original, this.files.get(line) ?? line, words, others && this.inFile(others));

  /** Always made from the original file, so edits never pile up on edits. */
  bake(words: ReadonlyMap<string, string>): Promise<Baked> {
    const key = JSON.stringify([...words].filter(([id, w]) => this.resume.blocks.get(id)?.text !== w).sort(([a], [b]) => (a < b ? -1 : 1)));
    let made = this.baked.get(key);
    if (made) this.baked.delete(key);
    made ??= (async () => {
      const { bytes, rows, problems } = await writeResume(this.original, this.inFile(words));
      const scale = Math.min(3.2, 1.55 * Math.max(1.5, window.devicePixelRatio || 1));
      const [resume, pages] = await Promise.all([openResume(bytes), drawPdf(bytes, scale)]);
      return { bytes, resume: regrouped(resume, this.resume.lines.map((l) => ({ id: l.id, parts: problems.has(this.files.get(l.id) ?? l.id) ? 1 : Math.max(1, bulletsOf(words.get(l.id) ?? '').length) }))) ?? renamed(resume, this.names), pages, rows: this.names.size ? rows.map((p) => p.map((x) => x.line ? { ...x, line: this.names.get(x.line) ?? x.line } : x)) : rows };
    })();
    this.baked.set(key, made);
    made.catch(() => this.baked.delete(key));
    for (const old of this.baked.keys()) { if (this.baked.size <= KEEP) break; this.baked.delete(old); }
    return made;
  }
}

function renamed(resume: Resume, names: ReadonlyMap<string, string>): Resume {
  if (!names.size) return resume;
  const name = (id: string): string => names.get(id) ?? id;
  return { ...resume, lines: resume.lines.map((l) => ({ ...l, id: name(l.id) })), blocks: new Map([...resume.blocks].map(([id, b]) => [name(id), { ...b, id: name(id) }])) };
}

/** Two bullets made from one line are still that line, so it can be found, lit and put back as a whole. */
function regrouped(resume: Resume, was: readonly { id: string; parts: number }[]): Resume | null {
  if (was.every((l) => l.parts < 2) || was.reduce((n, l) => n + l.parts, 0) !== resume.lines.length) return null;
  const lines: Resume['lines'] = [], blocks: Resume['blocks'] = new Map();
  let at = 0;
  for (const { id, parts } of was) {
    const mine = resume.lines.slice(at, at += parts), all = mine.map((l) => resume.blocks.get(l.id)!), text = mine.map((l) => l.text).join('\n');
    lines.push({ ...mine[0]!, id, text, rows: mine.reduce((n, l) => n + l.rows, 0) });
    blocks.set(id, { ...all[0]!, id, text, lines: all.flatMap((b) => b.lines) });
  }
  return { ...resume, lines, blocks };
}
