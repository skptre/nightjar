/** The resume as the match reads it: each line, and the part of the page it sits in. */
import type { Resume } from '@/studio/reader';
import type { Evidence, Where } from './fit-score';

/**
 * From the Studio's reading of the PDF. `words` are the person's kept rewrites, by line,
 * so the match reads the resume they send, not the one they started with.
 */
export function evidenceFromResume(resume: Pick<Resume, 'lines' | 'parts'>, words: ReadonlyMap<string, string> = new Map()): Evidence[] {
  const out: Evidence[] = [];
  const seen = new Set<string>();
  const add = (text: string, where: Where): void => { const t = text.replace(/\s+/g, ' ').trim(); if (t.length < 3 || seen.has(t)) return; seen.add(t); out.push({ text: t, where }); };
  // Jobs, projects and schools by name: "Software Engineering Intern, Acme" says something too.
  for (const part of resume.parts) {
    if (part.kind !== 'entry') continue;
    add(part.name, part.section === 'experience' || part.section === 'projects' ? 'head' : 'other');
  }
  for (const line of resume.lines) {
    const text = words.get(line.id) ?? line.text;
    const course = /^(?:relevant )?course(?:work|s)\b/i.test(text) || /course/i.test(line.sectionName);
    const where: Where = course ? 'course'
      : line.section === 'skills' || line.kind === 'list' ? 'list'
      : line.section === 'experience' || line.section === 'projects' ? 'work'
      : line.section === 'education' ? 'other' : 'work';
    add(text, where);
  }
  return out;
}

/** A short, stable name for a resume's evidence, so results for an older version are never shown for a newer one. */
export function evidenceKey(lines: readonly Evidence[]): string {
  let h = 0x811c9dc5;
  for (const l of lines) for (const s of [l.where, l.text]) for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
