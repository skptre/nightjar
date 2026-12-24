import { MODE_LABEL } from '@/details/highlights';
import { postingLocations } from '@/lib/location';
import { calendarDay, cityLabel, workMode, type PostingRowData } from './PostingRow';

/** The employer's own number for an opening, from its link: "JR113335", "306243". */
export function requisition(url: string): string | null {
  const path = url.split(/[?#]/)[0]!;
  const coded = /(?:^|[/_-])((?:JR|REQ|R|WD)[-_]?\d{3,}(?:-\d+)?)(?:[/_]|$)/i.exec(path)?.[1];
  if (coded) return coded.toUpperCase();
  const query = /[?&](?:gh_jid|jobid|job_id|jobReqId|req)=(\d{4,})/i.exec(url)?.[1];
  return query ?? [...path.matchAll(/(?:^|[/_-])(\d{4,})(?=[/_-]|$)/g)].at(-1)?.[1] ?? null;
}

const day = (iso: string | null | undefined): string | null => {
  const at = Date.parse(iso ?? '');
  return Number.isFinite(at) ? `Posted ${calendarDay(new Date(at), false)}` : null;
};

// The most telling difference first. A number says the least, so it comes last.
const FACETS: ((p: PostingRowData) => string | null)[] = [
  (p) => p.terms?.join(', ') || null,
  (p) => (p.highlights?.degrees ?? p.listed?.degrees)?.join('/') ?? null,
  (p) => p.highlights?.grad ?? null,
  (p) => { const mode = workMode(p); return mode && MODE_LABEL[mode]; },
  (p) => { const places = postingLocations(p.locations, p.location); return places.length > 1 ? places.slice(1).join(', ') : null; },
  (p) => { const id = requisition(p.url); return id && `Job ${id}`; },
  (p) => day(p.posted_at),
];

/**
 * For separate openings that would read the same in the list, what sets each one
 * apart. Only real differences are named; nothing is said when none is known.
 */
export function lookalikeNotes(rows: readonly PostingRowData[]): ReadonlyMap<string, string> {
  const groups = new Map<string, PostingRowData[]>();
  for (const row of rows) {
    const key = `${row.company}|${row.title}`;
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  const notes = new Map<string, string>();
  for (const sameTitle of groups.values()) {
    if (sameTitle.length < 2) continue;
    const byPlace = new Map<string, PostingRowData[]>();
    for (const row of sameTitle) { const place = cityLabel(row); byPlace.set(place, [...byPlace.get(place) ?? [], row]); }
    for (const group of byPlace.values()) {
      if (group.length < 2) continue;
      const said = group.map((): string[] => []);
      let used = 0;
      for (const facet of FACETS) {
        const values = group.map(facet);
        // Worth saying only if it splits rows that still read the same.
        const before = new Set(said.map((parts) => parts.join())).size;
        const after = new Set(said.map((parts, i) => [...parts, values[i]].join())).size;
        if (after <= before) continue;
        values.forEach((value, i) => { if (value) said[i]!.push(value); });
        if (++used === 2 || after === group.length) break;
      }
      group.forEach((row, i) => { if (said[i]!.length) notes.set(row.id, said[i]!.join(' · ')); });
    }
  }
  return notes;
}
