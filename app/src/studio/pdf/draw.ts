/** Draws PDF pages on screen with pdf.js, loaded only when the Studio is opened. */
import type { PDFDocumentLoadingTask, PDFWorker } from 'pdfjs-dist';

export interface Drawn { canvas: HTMLCanvasElement; width: number; height: number }
interface Loaded { pdf: typeof import('pdfjs-dist'); worker: PDFWorker | null }
let lib: Promise<Loaded> | null = null;
function load(): Promise<Loaded> {
  // The legacy build also runs on the older WebKit that ships with earlier macOS versions.
  lib ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(async ([legacy, source]) => {
    const pdf = legacy as unknown as typeof import('pdfjs-dist');
    pdf.GlobalWorkerOptions.workerSrc = source.default;
    return { pdf, worker: await startWorker(pdf, source.default) };
  });
  lib.catch(() => { lib = null; });
  return lib;
}

/**
 * Inside the app, pages come from `tauri://`, which pdf.js takes for another site. It would then
 * wrap its worker in a blob the app's security policy blocks, and draw on the main thread instead,
 * which stutters every animation. Starting the worker here avoids that.
 */
async function startWorker(pdf: typeof import('pdfjs-dist'), source: string): Promise<PDFWorker | null> {
  if (typeof Worker === 'undefined') return null;
  try {
    const port = new Worker(source, { type: 'module' });
    const up = await new Promise<boolean>((done) => {
      // It says it is ready once its script has run. Without that, pdf.js finds its own way.
      port.addEventListener('message', () => done(true), { once: true });
      port.addEventListener('error', () => done(false), { once: true });
      setTimeout(() => done(false), 5000);
    });
    // Its published types only allow null here.
    if (up) return new pdf.PDFWorker({ port: port as unknown as null });
    port.terminate();
  } catch { /* pdf.js finds its own way */ }
  return null;
}

/** The words of a PDF, page by page, for files someone adds about their work. Empty pages come back empty. */
export async function pdfText(bytes: Uint8Array, most = 40): Promise<string[]> {
  const { pdf, worker } = await load();
  const task = pdf.getDocument({ data: bytes.slice(), ...(worker ? { worker } : {}) }), doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let i = 1; i <= Math.min(doc.numPages, most); i++) {
      const page = await doc.getPage(i), content = await page.getTextContent();
      let text = '';
      for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ');
      pages.push(text);
    }
  } finally { void task.destroy(); }
  return pages;
}

/** A smaller copy, resized properly. Letting the screen shrink the big one makes small print look broken. */
export function shrink(from: HTMLCanvasElement, width: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.min(from.width, Math.round(width)));
  out.height = Math.max(1, Math.round(from.height * out.width / from.width));
  const ctx = out.getContext('2d');
  if (ctx) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(from, 0, 0, out.width, out.height); }
  return out;
}

export async function drawPdf(bytes: Uint8Array, scale: number): Promise<Drawn[]> {
  const { pdf, worker } = await load();
  // pdf.js takes the buffer over, so it gets its own copy.
  const task: PDFDocumentLoadingTask = pdf.getDocument({ data: bytes.slice(), verbosity: 0, ...(worker ? { worker } : {}) });
  const doc = await task.promise;
  try {
    const out: Drawn[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), view = page.getViewport({ scale: 1 }), big = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(big.width); canvas.height = Math.round(big.height);
      await page.render({ canvas, viewport: big }).promise;
      out.push({ canvas, width: view.width, height: view.height });
    }
    return out;
  } finally { void task.destroy(); }
}
