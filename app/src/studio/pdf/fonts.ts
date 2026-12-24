/**
 * A resume PDF usually carries only the letters it uses. When new words need
 * another one, it comes from a complete copy of the same font: the ones Nightjar
 * ships for LaTeX, or the one installed on this computer.
 */
import { isTauri } from '@/lib/platform';

const LATEX = {
  Regular: () => import('../fonts/ComputerModern-Regular.ttf?url'),
  Bold: () => import('../fonts/ComputerModern-Bold.ttf?url'),
  Italic: () => import('../fonts/ComputerModern-Italic.ttf?url'),
  BoldItalic: () => import('../fonts/ComputerModern-BoldItalic.ttf?url'),
};

/** The LaTeX default family under its many names. Small caps, sans and typewriter cuts are other designs. */
export function latexCut(name: string): keyof typeof LATEX | null {
  if (/^(CMR|SFRM|LMRoman\d+-Regular|LMRoman\d+-Reg)/i.test(name)) return 'Regular';
  if (/^(CMBX(?!TI)|SFBX|LMRoman\d+-Bold$)/i.test(name)) return 'Bold';
  if (/^(CMTI|SFTI|LMRoman\d+-Italic)/i.test(name)) return 'Italic';
  if (/^(CMBXTI|SFBI|LMRoman\d+-BoldItalic)/i.test(name)) return 'BoldItalic';
  return null;
}

/** File names a font could have on this computer, most exact first: lower case letters and digits only. */
export function fontFileNames(name: string): string[] {
  const tidy = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const style = `${/bold|demi/i.test(name) ? 'bold' : ''}${/ital|obli/i.test(name) ? 'italic' : ''}`;
  const family = tidy(name.replace(/[-,].*$/, '').replace(/(PS)?MT$/, '').replace(/PS$/, ''));
  if (!family) return [];
  const short = { bold: ['bd', 'b'], italic: ['i'], bolditalic: ['bi', 'z'], '': ['', 'regular', 'reg'] }[style] ?? [];
  return [...new Set([tidy(name), family + style, ...short.map((s) => family + s)])];
}

const cache = new Map<string, Promise<Uint8Array | null>>();

async function load(name: string): Promise<Uint8Array | null> {
  const cut = latexCut(name);
  if (cut) {
    const reply = await fetch((await LATEX[cut]()).default);
    return reply.ok ? new Uint8Array(await reply.arrayBuffer()) : null;
  }
  if (!isTauri()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    // Plain numbers when the window can't use the faster channel.
    const bytes = new Uint8Array(await invoke<ArrayBuffer | number[]>('studio_font', { names: fontFileNames(name) }));
    return bytes.length ? bytes : null;
  } catch { return null; }
}

/** The complete font, or null when this computer has none that matches. */
export function wholeFont(name: string): Promise<Uint8Array | null> {
  if (!cache.has(name)) cache.set(name, load(name).catch(() => null));
  return cache.get(name)!;
}
