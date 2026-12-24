/** Draws made-up resumes for tests, in the plain layout most students use. */
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';

export interface MadeEntry { title: string; dates?: string; bullets: string[] }
export interface MadeResume { name: string; school?: string; sections: { heading: string; entries?: MadeEntry[]; lists?: string[] }[] }

export async function makePdf(r: MadeResume, face: 'times' | 'helvetica' = 'times'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(face === 'times' ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
  const bold = await doc.embedFont(face === 'times' ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold);
  let page = doc.addPage([612, 792]), y = 740;
  const size = 10.5, left = 48, right = 564;
  const down = (by: number): void => { y -= by; if (y < 48) { page = doc.addPage([612, 792]); y = 740; } };
  const put = (text: string, x: number, font: PDFFont, s = size): void => page.drawText(text, { x, y, size: s, font });
  const rows = (text: string, width: number): string[] => {
    const out = [''];
    for (const w of text.split(' ')) { const next = `${out.at(-1)!}${out.at(-1) ? ' ' : ''}${w}`; if (regular.widthOfTextAtSize(next, size) > width) out.push(w); else out[out.length - 1] = next; }
    return out;
  };
  put(r.name, left, bold, 18); down(16);
  put('someone@example.com  |  555 0100', left, regular); down(18);
  if (r.school) { put('Education', left, bold, 12); down(14); put(r.school, left, regular); put('May 2028', right - 50, regular); down(18); }
  for (const s of r.sections) {
    put(s.heading, left, bold, 12); down(15);
    for (const e of s.entries ?? []) {
      put(e.title, left, bold);
      if (e.dates) put(e.dates, right - regular.widthOfTextAtSize(e.dates, size), regular);
      down(13);
      for (const b of e.bullets) {
        put('•', left + 8, regular);
        for (const row of rows(b, right - left - 20)) { put(row, left + 20, regular); down(12.6); }
      }
      down(4);
    }
    for (const l of s.lists ?? []) { put(l, left, regular); down(13); }
    down(5);
  }
  return doc.save();
}
