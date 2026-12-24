/** Decides where every row of a page goes once some lines take more rows, or fewer. */
import type { Bullet, PageText, Placement, Shift } from './pdf-text';

const middle = (v: number[]): number | undefined => v.sort((a, b) => a - b)[v.length >> 1];
/** The distance between two rows of the same bullet, taken from this file where it shows one. */
export function leading(page: PageText, b: Bullet): number {
  const own = (x: Bullet): number[] => x.lines.slice(1).map((l, k) => x.lines[k]!.y - l.y);
  const like = page.bullets.filter((x) => Math.abs(x.size - b.size) < 0.3);
  const between = middle(like.slice(1).map((x, i) => like[i]!.lines.at(-1)!.y - x.lines[0]!.y).filter((g) => g > 0 && g < b.size * 2));
  // With no two-row bullet to learn from, rows sit no further apart than bullets do.
  return middle(own(b)) ?? middle(like.flatMap(own)) ?? Math.min(b.size * 1.35, Math.max(b.size * 1.15, between ?? b.size * 1.2));
}

/** On a full page, the space between parts may give up this much of itself, as it does when TeX fills a page. */
const GIVE = 0.14, MOST = 2.4;
/** `short` is how much height is missing. */
export type Plan = { edits: Placement[]; shift: Shift } | { short: number };

/** `height` is the page's own. Nothing is ever pushed off the page, and nothing is squeezed inside a bullet. */
export function plan(page: PageText, height: number, edits: readonly Omit<Placement, 'ys'>[]): Plan {
  const resized = edits.filter((e) => e.lines.length !== e.bullet.lines.length);
  const still = (): Plan => ({ shift: () => 0, edits: edits.map((e) => ({ ...e, ys: e.bullet.lines.map((l) => l.y) })) });
  if (!resized.length) return still();
  const rows = [...page.lines].sort((a, b) => b.y - a.y);
  // A page number stays at the foot of the page.
  const foot = rows.at(-1)!, lead = rows.length > 1 ? rows.at(-2)!.y - foot.y : 0;
  const pinned = lead > foot.words[0]!.size * 3 && foot.y < 60 ? foot : null;
  const body = pinned ? rows.slice(0, -1) : rows;
  // Everything below a line that grew moves down by what it grew.
  const bands = resized.map(({ bullet: b, lines }) => ({ hi: b.lines.at(-1)!.y - b.size * 0.32, by: (b.lines.length - lines.length) * leading(page, b) }));
  const grow = -bands.reduce((t, b) => t + b.by, 0);
  const bottom = body.at(-1)!.y, side = Math.min(...body.map((l) => l.x));
  const floor = Math.max(pinned ? pinned.y + 18 : 0, Math.min(bottom, Math.max(28, Math.min(36, height - body[0]!.y - 8, side))));
  const short = grow - (bottom - floor), no = { short: Math.max(1, short) };
  // Beside a sidebar, or inside a table or a frame, moving one row would leave its neighbours behind.
  if (page.columns > 1) return no;
  const walls = page.shapes.filter((s) => !s.clip && s.y1 - s.y0 > 14 && s.y1 - s.y0 < height * 0.8 && (s.x1 - s.x0 < 2.5 || s.x1 - s.x0 > 40));
  if (resized.some(({ bullet: b }) => b.lines.some((l) => walls.some((s) => s.y0 < l.y + b.size * 0.3 && s.y1 > l.y + b.size * 0.3)))) return no;
  if (short > 0.05) {
    const inside = new Set(page.bullets.flatMap((b) => b.lines.slice(1).map((l) => l.y)));
    const framed = (above: number, y: number, size: number): boolean => page.shapes.some((s) => s.x1 - s.x0 > 40 && s.y1 - s.y0 < height * 0.8
      && (s.y1 - s.y0 > 3 ? s.y0 < above && s.y1 > y + size * 0.7 : !s.clip && s.y1 < above - 1 && s.y0 > y + size * 0.7));
    const spaces = body.slice(1).map((l, k) => ({ y: l.y, size: l.words[0]!.size, above: body[k]!.y, gap: body[k]!.y - l.y }))
      .filter((g) => g.gap > g.size * 1.25 && !inside.has(g.y) && !framed(g.above, g.y, g.size));
    const give = spaces.map((g) => Math.min(MOST, (g.gap - g.size) * GIVE * 2, g.gap * GIVE)), all = give.reduce((a, b) => a + b, 0);
    if (all < short) return { short: short - all };
    spaces.forEach((g, i) => bands.push({ hi: g.y + g.size * 0.9, by: give[i]! * (short / all) }));
  }
  const limit = pinned ? pinned.y + pinned.words[0]!.size : 0;
  const shift: Shift = (y) => (y < limit ? 0 : bands.reduce((t, b) => (y < b.hi ? t + b.by : t), 0));
  if (page.shapes.some((s) => s.x1 - s.x0 > 40 && s.y1 - s.y0 > 40 && s.y1 - s.y0 < height * 0.8 && Math.abs(shift(s.y1) - shift(s.y0)) > 0.05)) return no;
  const placed: Placement[] = edits.map((e) => {
    const l = e.bullet.lines, step = leading(page, e.bullet), by = shift(l[0]!.y);
    return { ...e, ys: e.lines.map((_, k) => by + (l[k]?.y ?? l.at(-1)!.y - step * (k - l.length + 1))) };
  });
  // Whatever else the page holds, no two rows may end up closer than its closest two were.
  const edited = new Set(edits.flatMap((e) => e.bullet.lines.map((l) => l.y)));
  const nearest = (ys: number[]): number => ys.sort((a, b) => b - a).reduce((m, y, i, all) => (i ? Math.min(m, all[i - 1]! - y) : m), Infinity);
  if (nearest([...rows.filter((l) => !edited.has(l.y)).map((l) => l.y + shift(l.y)), ...placed.flatMap((e) => e.ys)]) < nearest(rows.map((l) => l.y)) * (1 - GIVE) - 0.1) return no;
  return { shift, edits: placed };
}
