/** Moves whole sections and projects up or down a page. Every letter, font and space stays as it was; only the height it stands at changes. */
import type { Resume, Part } from '../reader';
import type { Ask } from '../job';
import { findSkills, withMeant } from '../skills';
import type { PageText, Shift } from './pdf-text';

/** Parts of one kind that share a parent, in their new order. Each list names all of them that move among themselves. */
export type Order = readonly (readonly string[])[];
interface Span { id: string; page: number; from: number; to: number }

/** The rows a part takes up, or null when it runs over a page or its end can't be told. */
function span(part: Part, resume: Resume, pages: readonly PageText[]): Span | null {
  const at = resume.parts.indexOf(part), next = resume.parts.slice(at + 1).find((p) => p.kind === 'section' || part.kind === 'entry');
  const rows = pages[part.page]!.lines.length;
  if (next && next.page !== part.page && (next.page > part.page + 1 || next.row > 0)) return null;
  if (!next && part.page < pages.length - 1) return null;
  return { id: part.id, page: part.page, from: part.row, to: (next?.page === part.page ? next.row : rows) - 1 };
}

/** How far each height on each page moves. Null when the page can't be taken apart cleanly. */
export function arrange(resume: Resume, pages: readonly PageText[], heights: readonly number[], order: Order): Shift[] | null {
  const bands = pages.map((): { hi: number; lo: number; by: number }[] => []);
  for (const list of order) {
    const spans = list.map((id) => { const p = resume.parts.find((x) => x.id === id); return p ? span(p, resume, pages) : null; });
    if (list.length < 2 || spans.some((s) => !s) || new Set(list).size !== list.length) return null;
    const wanted = spans as Span[], now = [...wanted].sort((a, b) => a.from - b.from), page = pages[now[0]!.page]!;
    // Neighbours only: anything standing between them would be left behind.
    if (page.columns > 1 || now.some((s, i) => s.page !== page.index || (i > 0 && now[i - 1]!.to + 1 !== s.from))) return null;
    const y = (row: number): number => page.lines[row]!.y, size = (row: number): number => page.lines[row]!.words[0]!.size;
    const foot = page.lines.at(-1)!, last = now.at(-1)!;
    // A page number at the very bottom isn't part of the last section.
    if (last.to === page.lines.length - 1 && last.to > last.from && y(last.to - 1) - foot.y > size(last.to) * 3 && foot.y < 60) last.to--;
    const gaps = now.slice(1).map((s, i) => y(now[i]!.to) - y(s.from));
    let top = y(now[0]!.from);
    wanted.forEach((s, i) => {
      const under = now[now.indexOf(s) + 1];
      bands[page.index]!.push({ hi: y(s.from) + size(s.from) * 0.95, lo: under ? y(under.from) + size(under.from) * 0.95 : y(s.to) - size(s.to) * 0.6, by: top - y(s.from) });
      top -= y(s.from) - y(s.to) + (gaps[i] ?? 0);
    });
  }
  const shifts = bands.map((b): Shift => (y) => b.reduce((t, x) => (y < x.hi && y >= x.lo ? t + x.by : t), 0));
  // A frame or a tall line around several parts can't come along with only one of them.
  const torn = pages.some((p, i) => p.shapes.some((s) => s.y1 - s.y0 > 3 && s.y1 - s.y0 < heights[i]! * 0.8 && p.lines.some((l) => l.y > s.y0 && l.y < s.y1 && Math.abs(shifts[i]!(l.y) - shifts[i]!(s.y0)) > 0.05)));
  return torn ? null : shifts;
}

/** The section to lead with, above whichever of jobs and projects comes first now, and the projects by how much they matter. */
export function orderFor(resume: Pick<Resume, 'parts'>, lead: 'projects' | 'experience' | null, projects: readonly string[] = []): string[][] {
  const out: string[][] = [], sections = resume.parts.filter((p) => p.kind === 'section');
  if (lead) {
    const to = sections.find((p) => p.section === lead), first = sections.findIndex((p) => p.section === 'projects' || p.section === 'experience');
    const at = to ? sections.indexOf(to) : -1;
    if (at > first && first >= 0) out.push([to!, ...sections.slice(first, at)].map((p) => p.id));
  }
  // Jobs stay newest first, as every reader expects. Projects have no such order.
  for (const s of sections.filter((p) => p.section === 'projects')) {
    const from = resume.parts.indexOf(s), end = resume.parts.findIndex((p, i) => i > from && p.kind === 'section');
    const mine = resume.parts.slice(from + 1, end < 0 ? undefined : end).map((p) => p.id), wanted = [...projects.filter((id) => mine.includes(id)), ...mine.filter((id) => !projects.includes(id))];
    if (mine.length > 1 && wanted.join() !== mine.join()) out.push(wanted);
  }
  return out;
}

/** Job titles that carry weight with a recruiter by themselves. */
const WEIGHTY = /\b(intern|internship|co-?op|engineer|developer|research|analyst|scientist|designer|consultant|(?:sub)?team)\b/i;
const PLAIN = new Set(['intern', 'internship', 'summer', 'fall', 'spring', 'winter', 'new', 'graduate', 'grad', 'associate', 'junior', 'student', 'assistant', 'engineer', 'engineering', 'and', 'for', 'the', 'program', 'team', 'co-op']);
const telling = (title: string): string[] => title.toLowerCase().split(/[^a-z+#-]+/).filter((w) => w.length > 2 && !PLAIN.has(w));
/**
 * What should stand higher for one job, from what each part shows of what it asks for. `says` is what a line says now
 * with anything its owner told us about it. An empty list means the page is already in the right order.
 */
export function orderForJob(resume: Pick<Resume, 'parts' | 'lines'>, title: string, asks: readonly Ask[], says: (line: string) => string): string[][] {
  const worth = { required: 3, work: 2, preferred: 1 };
  const score = (ids: readonly string[]): number => {
    const shown = withMeant(findSkills(ids.map(says).join('\n')).map((k) => k.name));
    return asks.reduce((t, a) => t + (a.names.some((n) => shown.has(n)) ? worth[a.need] : 0), 0);
  };
  const bullets = resume.lines.filter((l) => l.kind === 'bullet'), of = (section: string): typeof bullets => bullets.filter((l) => l.section === section);
  const jobs = of('experience'), projects = of('projects'), e = score(jobs.map((l) => l.id)), p = score(projects.map((l) => l.id));
  const weighty = jobs.some((l) => WEIGHTY.test(l.entry));
  // A job by nearly the same name is what they look for first, whatever it says about tools.
  const wanted = telling(title), same = jobs.some((l) => WEIGHTY.test(l.entry) && wanted.some((w) => telling(l.entry.split(/[,·]/)[0]!).includes(w)));
  const lead = !same && p >= 3 && (weighty ? p > e * 2 : p >= e) ? 'projects' : same || (weighty && e >= 3 && e > p) ? 'experience' : null;
  const entries = resume.parts.filter((x) => x.kind === 'entry' && x.section === 'projects').map((x) => ({ id: x.id, n: score(projects.filter((l) => `e${String(l.entryIndex)}` === x.id).map((l) => l.id)) }));
  return orderFor(resume, lead, [...entries].sort((a, b) => b.n - a.n).map((x) => x.id));
}
