/** The resume while it is being worked on: any set of wordings, as a finished PDF and as pictures of its pages. */
import { drawPdf, type Drawn } from './pdf/draw';
import { fitsResume, openResume, writeResume, type Row } from './pdf/resume-pdf';
import type { Resume } from './reader';
import type { Fits } from './flow';

/** `rows` tells where each row of the original stands, so the page can be seen making room. */
export interface Baked { bytes: Uint8Array; resume: Resume; pages: Drawn[]; rows: Row[][] }
const KEEP = 6;

export class ResumeDocument {
  private readonly baked = new Map<string, Promise<Baked>>();
  private constructor(readonly original: Uint8Array, readonly resume: Resume) {}
  static async open(bytes: Uint8Array): Promise<ResumeDocument> { return new ResumeDocument(bytes, await openResume(bytes)); }

  readonly fits: Fits = (line, words, others) => fitsResume(this.original, line, words, others);

  /** Always made from the original file, so edits never pile up on edits. */
  bake(words: ReadonlyMap<string, string>): Promise<Baked> {
    const key = JSON.stringify([...words].filter(([id, w]) => this.resume.blocks.get(id)?.text !== w).sort(([a], [b]) => (a < b ? -1 : 1)));
    let made = this.baked.get(key);
    if (made) this.baked.delete(key);
    made ??= (async () => {
      const { bytes, rows } = await writeResume(this.original, words);
      const scale = Math.min(3.2, 1.55 * Math.max(1.5, window.devicePixelRatio || 1));
      const [resume, pages] = await Promise.all([openResume(bytes), drawPdf(bytes, scale)]);
      return { bytes, resume, pages, rows };
    })();
    this.baked.set(key, made);
    made.catch(() => this.baked.delete(key));
    for (const old of this.baked.keys()) { if (this.baked.size <= KEEP) break; this.baked.delete(old); }
    return made;
  }
}
