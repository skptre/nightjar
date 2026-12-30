/*
 * What someone adds about their work beyond the resume: old resumes, reports, papers,
 * slides, a GitHub project. Read on this computer and kept with their other Studio files
 * (so backups carry them). Nothing here goes anywhere: when a question is asked about a
 * line, code looks through the files about that job for a sentence with a result, and
 * offers it; only a sentence they choose to use is ever sent on, with their answer.
 */
import type { Database } from '@/db/types';
import { getFile, putFile, removeFile, workChanged } from './store';

export type MaterialKind = 'pdf' | 'word' | 'slides' | 'text' | 'github' | 'page';
export interface Material {
  id: string; name: string; kind: MaterialKind;
  /** Where a link came from. */
  url?: string;
  /** The resume entry (job or project) it is about, as the resume names it; empty for "not sure". */
  entry: string;
  text: string;
  added: string;
}
/** Why a file gave no text, in words the person can act on. */
export type Unread = 'scan' | 'empty' | 'unsupported' | 'damaged' | 'too-big' | 'link' | 'linkedin' | 'private' | 'offline' | 'script';
export const UNREAD: Record<Unread, string> = {
  scan: 'This looks like a scan or a photo, so there is no text to read. Paste the text instead.',
  empty: 'There’s no text in this file.',
  unsupported: 'Nightjar reads PDF, Word, PowerPoint and text files. Save it as a PDF and add that.',
  damaged: 'This file couldn’t be opened. Try saving it again, as a PDF.',
  'too-big': 'This file is too big. Add the part about your work, or paste it.',
  link: 'That link can’t be opened here. Save the page as a PDF from your browser and add that.',
  linkedin: 'LinkedIn can’t be read from a link. On your profile, choose More, then Save to PDF, and add that file.',
  script: 'That page builds itself with code Nightjar doesn’t run, so there’s little text to read. Save it as a PDF from your browser and add that.',
  private: 'That GitHub project couldn’t be found. It may be private. Check the link, or add its README as a file.',
  offline: 'Couldn’t reach GitHub. Check your connection and try again.',
};
const MAX_BYTES = 30 * 1024 * 1024, MAX_TEXT = 300_000;
const PREFIX = 'mat-';

const decode = (b: Uint8Array): string => new TextDecoder().decode(b);
const tags = (xml: string, tag: string): string => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]!).join(' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const clean = (t: string): string => t.replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim().slice(0, MAX_TEXT);

/** The words of a file, or why there are none. */
export async function readMaterial(name: string, bytes: Uint8Array): Promise<{ kind: MaterialKind; text: string } | { unread: Unread }> {
  if (bytes.length > MAX_BYTES) return { unread: 'too-big' };
  const lower = name.toLowerCase();
  try {
    if (lower.endsWith('.pdf') || decode(bytes.subarray(0, 5)) === '%PDF-') {
      const { pdfText } = await import('./pdf/draw');
      const pages = await pdfText(bytes);
      const text = clean(pages.join('\n\n'));
      // Pages with almost no letters are images of text.
      if (text.replace(/[^\p{L}]/gu, '').length < 40 * Math.max(1, Math.min(pages.length, 3))) return { unread: pages.length ? 'scan' : 'empty' };
      return { kind: 'pdf', text };
    }
    if (lower.endsWith('.docx')) {
      const { readEntry } = await import('./source/zip');
      const xml = await readEntry(bytes, 'word/document.xml');
      if (!xml) return { unread: 'damaged' };
      const text = clean(decode(xml).split(/<\/w:p>/).map((p) => tags(p, 'w:t')).join('\n'));
      return text ? { kind: 'word', text } : { unread: 'empty' };
    }
    if (lower.endsWith('.pptx')) {
      const { entryNames, readEntry } = await import('./source/zip');
      const slides = entryNames(bytes).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
      const parts: string[] = [];
      for (const s of slides) { const xml = await readEntry(bytes, s); if (xml) parts.push(decode(xml).split(/<\/a:p>/).map((p) => tags(p, 'a:t')).filter(Boolean).join('\n')); }
      const text = clean(parts.join('\n\n'));
      return text ? { kind: 'slides', text } : { unread: 'empty' };
    }
    if (/\.(txt|md|markdown|text|csv)$/.test(lower)) {
      const text = clean(decode(bytes));
      return text ? { kind: 'text', text } : { unread: 'empty' };
    }
  } catch {
    return { unread: 'damaged' };
  }
  return { unread: 'unsupported' };
}

/** The words of a web page: headings, paragraphs and lists, without scripts, styles or menus. */
export function pageText(html: string): string {
  const body = html.replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  const text = body.replace(/<(br|\/p|\/h[1-6]|\/li|\/div|\/section|\/article|\/tr)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));
  return clean(text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n'));
}

/**
 * Any link: a GitHub project or profile through GitHub's public API, any other public page
 * (a portfolio) opened once by the desktop app, that page only. LinkedIn and pages that build
 * themselves with code are turned down with what to do instead.
 */
export async function readLink(link: string): Promise<{ name: string; text: string; url: string } | { unread: Unread }> {
  const url = /^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`;
  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(url)) return readGithub(url);
  if (/linkedin\.com/i.test(url)) return { unread: 'linkedin' };
  const { isTauri } = await import('@/lib/platform');
  if (!isTauri()) return { unread: 'link' };
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const text = pageText(await invoke<string>('studio_fetch_page', { url }));
    if (text.replace(/[^\p{L}]/gu, '').length < 300) return { unread: 'script' };
    return { name: new URL(url).hostname.replace(/^www\./, '') + new URL(url).pathname.replace(/\/$/, ''), text, url };
  } catch (e) {
    return { unread: String(e).includes('link') ? 'link' : 'offline' };
  }
}

/** "github.com/owner/repo" or "github.com/owner": the project's description and README, or the person's own top projects. */
export async function readGithub(link: string, get: typeof fetch = fetch): Promise<{ name: string; text: string; url: string } | { unread: Unread }> {
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)(?:\/([\w.-]+))?\/?(?:[#?].*)?$/i.exec(link.trim());
  if (!m) return { unread: /linkedin\.com/i.test(link) ? 'linkedin' : 'link' };
  const [, owner, repo] = m;
  const api = (path: string, raw = false): Promise<Response> => get(`https://api.github.com/${path}`, { headers: { Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json' } });
  try {
    const one = async (full: string): Promise<string | null> => {
      const info = await api(`repos/${full}`); if (!info.ok) return null;
      const j = await info.json() as { name: string; description: string | null; language: string | null; topics?: string[] };
      const readme = await api(`repos/${full}/readme`, true);
      const body = readme.ok ? pageText((await readme.text()).replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')) : '';
      return clean([`${j.name}${j.description ? `: ${j.description}` : ''}`, j.language ? `Language: ${j.language}` : '', j.topics?.length ? `Topics: ${j.topics.join(', ')}` : '', body].filter(Boolean).join('\n'));
    };
    if (repo) {
      const text = await one(`${owner!}/${repo}`);
      return text ? { name: `${owner!}/${repo}`, text, url: `https://github.com/${owner!}/${repo}` } : { unread: 'private' };
    }
    const list = await api(`users/${owner!}/repos?sort=updated&per_page=30`);
    if (!list.ok) return { unread: 'private' };
    const repos = (await list.json() as { full_name: string; fork: boolean; stargazers_count: number }[]).filter((r) => !r.fork).slice(0, 6);
    const texts = (await Promise.all(repos.map((r) => one(r.full_name)))).filter((x): x is string => !!x);
    return texts.length ? { name: owner!, text: clean(texts.join('\n\n')), url: `https://github.com/${owner!}` } : { unread: 'private' };
  } catch {
    return { unread: 'offline' };
  }
}

export async function addMaterial(db: Database, m: Omit<Material, 'id' | 'added'>): Promise<Material> {
  const full: Material = { ...m, id: '', added: new Date().toISOString() };
  const fileId = await putFile(db, new TextEncoder().encode(JSON.stringify(full)), PREFIX);
  workChanged();
  return { ...full, id: fileId };
}
export async function listMaterials(db: Database): Promise<Material[]> {
  const ids = await db.query<{ file_id: string }>('SELECT DISTINCT file_id FROM studio_files WHERE file_id LIKE ? ORDER BY file_id', [`${PREFIX}%`]);
  const out: Material[] = [];
  for (const { file_id } of ids) {
    const bytes = await getFile(db, file_id);
    if (!bytes) continue;
    try { out.push({ ...(JSON.parse(decode(bytes)) as Material), id: file_id }); } catch { /* unreadable: skipped */ }
  }
  return out.sort((a, b) => a.added.localeCompare(b.added));
}
export const removeMaterial = async (db: Database, id: string): Promise<void> => { await removeFile(db, id); workChanged(); };
/** Says which job or project it is about. */
export async function placeMaterial(db: Database, m: Material, entry: string): Promise<Material> {
  await removeFile(db, m.id);
  return addMaterial(db, { name: m.name, kind: m.kind, entry, text: m.text, ...(m.url ? { url: m.url } : {}) });
}
