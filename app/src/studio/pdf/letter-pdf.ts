/** Draws a cover letter as a PDF in the same kind of letters as the resume it goes with. */
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { Resume } from '../reader';
import { latexCut, wholeFont } from './fonts';

export type Look = 'latex' | 'serif' | 'sans';
export interface LetterHead { name: string; contact: string; look: Look; width: number; height: number }

/** The name, contact line and lettering at the top of the resume. */
export function letterHead(resume: Resume, size?: { width: number; height: number }): LetterHead {
  const font = [...resume.blocks.values()][0]?.lines[0]?.words[0]?.font.name.replace(/^[A-Z]{6}\+/, '') ?? '';
  const look: Look = latexCut(font) ? 'latex' : /times|roman|serif(?!.*sans)|garamond|georgia|cambria|palatino|charter|libertin|baskerville|book ?antiqua|minion|nimbusrom|tinos/i.test(font) && !/sans/i.test(font) ? 'serif' : 'sans';
  const top = resume.text.split('\n').slice(0, 7).map((r) => r.replace(/\s+/g, ' ').trim());
  const contact = top.filter((r) => r !== resume.name && r.length < 160 && /@|\(?\d{3}\)?[\s.-]?\d{3,4}|\b[\w-]+\.(com|edu|dev|io|me|net|org|ca)\b/i.test(r)).map((r) => r.replace(resume.name, '').trim()).slice(0, 2).join(' | ');
  return { name: resume.name, contact, look, width: size?.width ?? 612, height: size?.height ?? 792 };
}

/** Sizes in points, shared with the page on screen so both break lines at about the same place. */
export const LETTER = { margin: 72, size: 11, lead: 15.5, gap: 10, name: 18, contact: 10 };

/** A letter the font can't draw becomes the closest one it can. */
function drawable(text: string, has: (char: string) => boolean): string {
  return [...text].map((c) => (has(c) ? c : [...c.normalize('NFKD')].filter(has).join('') || ({ '→': '->', '≈': '~', '×': 'x', '≥': '>=', '≤': '<=' } as Record<string, string>)[c] || '')).join('');
}

export async function letterPdf(head: LetterHead, date: string, greeting: string, body: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), all = [head.name, head.contact, date, greeting, body].join('');
  let regular: PDFFont, bold: PDFFont, has: (c: string) => boolean;
  const standard = async (): Promise<boolean> => {
    const sans = head.look === 'sans';
    regular = await doc.embedFont(sans ? StandardFonts.Helvetica : StandardFonts.TimesRoman); bold = await doc.embedFont(sans ? StandardFonts.HelveticaBold : StandardFonts.TimesRomanBold);
    const set = new Set(regular.getCharacterSet()); has = (c) => set.has(c.codePointAt(0)!);
    return [...all.replace(/\s/g, '')].every(has);
  };
  // The usual fonts only know western European letters. The shipped LaTeX font knows more, so names stay right.
  if (head.look === 'latex' || !await standard()) {
    const [r, b] = await Promise.all([wholeFont('CMR10'), wholeFont('CMBX10')]);
    if (r && b) {
      doc.registerFontkit(fontkit);
      regular = await doc.embedFont(r, { subset: true }); bold = await doc.embedFont(b, { subset: true });
      const set = new Set(regular.getCharacterSet()); has = (c) => set.has(c.codePointAt(0)!);
    } else if (head.look === 'latex') await standard();
  }
  const say = (t: string): string => drawable(t.replace(/\s+/g, ' ').trim(), (c) => c === ' ' || has(c));
  const width = head.width - 2 * LETTER.margin;
  const wrap = (text: string, size: number): string[] => {
    const rows: string[] = [''];
    for (const word of say(text).split(' ')) {
      const next = rows.at(-1) ? `${rows.at(-1)!} ${word}` : word;
      if (rows.at(-1) && regular.widthOfTextAtSize(next, size) > width) rows.push(word); else rows[rows.length - 1] = next;
    }
    return rows;
  };
  const paragraphs = [date, greeting, ...body.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean), head.name].filter(Boolean);
  const tall = (k: number): number => LETTER.name + LETTER.contact + 40 + paragraphs.reduce((h, p) => h + wrap(p, LETTER.size * k).length * LETTER.lead * k + LETTER.gap * k, 0);
  // A little smaller when that keeps it on one page.
  const room = head.height - 2 * LETTER.margin, k = [1, 0.96, 0.92].find((x) => tall(x) <= room) ?? 1, size = LETTER.size * k, lead = LETTER.lead * k;
  let page = doc.addPage([head.width, head.height]), y = head.height - LETTER.margin - LETTER.name * 0.8;
  page.drawText(say(head.name), { x: LETTER.margin, y, size: LETTER.name, font: bold! });
  if (head.contact) { y -= 17; let s = LETTER.contact; const c = say(head.contact); while (s > 7 && regular!.widthOfTextAtSize(c, s) > width) s -= 0.25; page.drawText(c, { x: LETTER.margin, y, size: s, font: regular! }); }
  y -= 34;
  for (const p of paragraphs) {
    for (const row of wrap(p, size)) {
      if (y < LETTER.margin * 0.8) { page = doc.addPage([head.width, head.height]); y = head.height - LETTER.margin; }
      page.drawText(row, { x: LETTER.margin, y, size, font: regular! }); y -= lead;
    }
    y -= LETTER.gap * k;
  }
  doc.setTitle(say(`${head.name} Cover Letter`)); if (head.name) doc.setAuthor(say(head.name));
  return doc.save();
}
