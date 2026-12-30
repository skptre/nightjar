/**
 * The page on the desk and everything that moves on it. Words are cut out of the
 * real page, so what glides, fades or gets struck is the resume itself in its
 * own font. Nothing here renders React.
 */
import { WINGS } from '@/components/Icon';
import { prefersReducedMotion } from '@/motion/motion';
import { shrink } from '@/studio/pdf/draw';
import type { Baked } from '@/studio/document';
import type { Word } from '@/studio/pdf/pdf-text';
import { findSkills } from '@/studio/skills';

const EASE = 'cubic-bezier(.45,.05,.15,1)', GAP = 28, UNDER = 4, PASS = 1750, BEAM = 210;
const norm = (w: string): string => w.toLowerCase().replace(/[^\p{L}\d+’'-]/gu, '');
/** Where the card stands: under the line it is about, beside the whole page, or low over a page being read. */
export type Place = 'under' | 'beside' | 'low';
/** What is known about a line, coloured on the page itself. */
export type Mark = 'words' | 'detail' | 'work' | 'wait' | 'kept';
interface Box { x: number; y: number; w: number; h: number }
type Move = { kind: 'same'; from: Word; to: Word } | { kind: 'del'; from: Word } | { kind: 'add'; to: Word };

/** Longest run of shared words. In a list, a word that only changed place counts as moved, not as cut and rewritten. */
export function compareWords(a: readonly Word[], b: readonly Word[], list: boolean): Move[] {
  const n = a.length, m = b.length, d = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const same = (i: number, j: number): boolean => norm(a[i]!.text) === norm(b[j]!.text) && norm(a[i]!.text) !== '';
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) d[i]![j] = same(i, j) ? d[i + 1]![j + 1]! + 1 : Math.max(d[i + 1]![j]!, d[i]![j + 1]!);
  const out: Move[] = [];
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && same(i, j)) out.push({ kind: 'same', from: a[i++]!, to: b[j++]! });
    else if (i < n && (j >= m || d[i + 1]![j]! >= d[i]![j + 1]!)) out.push({ kind: 'del', from: a[i++]! });
    else out.push({ kind: 'add', to: b[j++]! });
  }
  if (list) for (const cut of out.filter((o) => o.kind === 'del')) {
    const at = out.findIndex((o) => o.kind === 'add' && norm(o.to.text) === norm(cut.from.text));
    if (at < 0) continue;
    out[at] = { kind: 'same', from: cut.from, to: (out[at] as { to: Word }).to };
    out.splice(out.indexOf(cut), 1);
  }
  return out;
}

const make = (className: string, parent?: HTMLElement): HTMLDivElement => { const el = document.createElement('div'); el.className = className; parent?.append(el); return el; };
const set = (el: HTMLElement, b: Box): void => { el.style.left = `${b.x}px`; el.style.top = `${b.y}px`; el.style.width = `${b.w}px`; el.style.height = `${b.h}px`; };

export interface ScanOptions { says: string[]; say: (text: string) => void; min: number; until: () => boolean; onLine?: ((id: string) => void) | undefined; onMark?: ((id: string) => void) | undefined }

export class Stage {
  private readonly cam: HTMLDivElement;
  private readonly paper: HTMLDivElement;
  private readonly sheets: HTMLDivElement;
  private readonly fx: HTMLDivElement;
  private readonly above: HTMLDivElement;
  private readonly below: HTMLDivElement;
  private readonly glow: HTMLDivElement;
  /** The letters of the lit line, drawn again above every colour. Blend modes would do this, but the Mac app's window ignores them. */
  private readonly ink: HTMLDivElement;
  private readonly hits: HTMLDivElement;
  private readonly bird: HTMLDivElement;
  /** While a line changes: blank paper where things were, and the parts of the page on their way. */
  private readonly moving: HTMLDivElement;
  private birdTimer: ReturnType<typeof setTimeout> | null = null;
  private now: Baked | null = null;
  private focus: string | null = null;
  private at = { k: 1, y: 0 };
  private run = 0;
  /** Set by a click on the page: whatever is playing finishes at once. */
  fast = false;
  playing = false;
  private place: Place = 'beside';
  private card: { box: HTMLElement; inner: HTMLElement } | null = null;
  private marks: ReadonlyMap<string, Mark> = new Map();
  private picks = false;
  private readonly watch: ResizeObserver | null;

  constructor(private readonly host: HTMLElement, private readonly onLine: (id: string) => void) {
    this.cam = make('st-cam', host);
    this.paper = make('st-paper', this.cam);
    this.sheets = make('st-sheets', this.paper);
    this.moving = make('st-moving', this.paper);
    const veil = make('st-veils', this.paper);
    this.above = make('st-veil', veil); this.below = make('st-veil', veil);
    this.glow = make('st-glow', this.paper);
    this.fx = make('st-fx', this.paper);
    this.ink = make('st-ink', this.paper);
    this.hits = make('st-hits', this.paper);
    this.bird = make('st-bird', this.paper);
    this.bird.innerHTML = `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="${WINGS}" fill="currentColor"/></svg>`;
    host.addEventListener('click', this.hurry);
    this.watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.look(this.focus));
    this.watch?.observe(host);
  }
  /** Plays what is playing at speed, as a click on the page does. */
  readonly hurry = (): void => { if (this.playing) this.fast = true; };
  destroy(): void { this.stop(); this.watch?.disconnect(); this.host.removeEventListener('click', this.hurry); if (this.birdTimer) clearTimeout(this.birdTimer); this.cam.remove(); }
  /** Ends whatever is playing. Each scene checks whether it is still the current one. */
  stop(): void { this.run++; this.playing = false; this.fast = false; this.fx.replaceChildren(); this.moving.replaceChildren(); this.ink.hidden = false; this.hits.classList.remove('away'); this.paper.classList.remove('scanning', 'ending'); this.paper.style.transform = ''; }

  /** One scene at a time. Resolves false when something else took over. */
  async scene(fn: (gone: () => boolean) => Promise<void>): Promise<boolean> {
    this.stop();
    const my = this.run, gone = (): boolean => my !== this.run;
    this.playing = true;
    try { await fn(gone); } finally { if (!gone()) { this.playing = false; this.fast = false; } }
    return !gone();
  }
  async beat(ms: number): Promise<void> {
    const end = performance.now() + ms;
    while (!this.fast && !prefersReducedMotion() && performance.now() < end) await new Promise((r) => setTimeout(r, Math.min(30, Math.max(1, end - performance.now()))));
  }

  private top(page: number): number { return this.now!.pages.slice(0, page).reduce((n, p) => n + p.height + GAP, 0); }
  private get width(): number { return Math.max(...(this.now?.pages.map((p) => p.width) ?? [612])); }
  private get height(): number { return this.now ? this.top(this.now.pages.length) - GAP : 792; }
  private word(w: Word, page: number): Box { const h = this.now!.pages[page]!.height; return { x: w.x, y: this.top(page) + h - w.y - w.size * 0.95, w: w.end - w.x, h: w.size * 1.25 }; }
  private box(id: string, from = this.now!): Box | null {
    const b = from.resume.blocks.get(id);
    if (!b) return null;
    const all = b.lines.flatMap((l) => l.words).map((w) => this.word(w, b.page));
    const x = Math.min(...all.map((r) => r.x)), y = Math.min(...all.map((r) => r.y));
    return { x, y, w: Math.max(...all.map((r) => r.x + r.w)) - x, h: Math.max(...all.map((r) => r.y + r.h)) - y };
  }

  show(baked: Baked): void {
    const first = !this.now;
    this.now = baked;
    this.paper.style.width = `${this.width}px`; this.paper.style.height = `${this.height}px`;
    this.cam.style.width = `${this.width}px`; this.cam.style.marginLeft = `${-this.width / 2}px`;
    this.sheets.replaceChildren(...baked.pages.map((p, i) => {
      const sheet = make('st-sheet');
      set(sheet, { x: 0, y: this.top(i), w: p.width, h: p.height });
      const far = shrink(p.canvas, p.width * this.far() * Math.max(1, window.devicePixelRatio || 1));
      far.className = 'st-far';
      sheet.append(p.canvas, far);
      return sheet;
    }));
    for (const v of [this.above, this.below]) v.style.height = `${this.height}px`;
    this.hits.replaceChildren(...baked.resume.lines.flatMap((l) => {
      const b = this.box(l.id);
      if (!b) return [];
      const hit = document.createElement('button');
      hit.type = 'button'; hit.dataset['id'] = l.id; hit.title = 'Edit this line'; hit.setAttribute('aria-label', `Edit: ${l.text}`);
      set(hit, { x: b.x - 5, y: b.y - 2, w: b.w + 10, h: b.h + 3 });
      hit.onclick = (e) => { if (this.playing) return; e.stopPropagation(); this.onLine(l.id); };
      return [hit];
    }));
    this.dress();
    const lit = this.focus ? this.box(this.focus) : null;
    if (lit) this.write(lit);
    if (first) { this.cam.style.transition = 'none'; this.look(null); void this.cam.offsetWidth; this.cam.style.transition = ''; }
  }

  /** The card moves with the page: one piece of paper, one thing to read or decide. */
  hold(box: HTMLElement, inner: HTMLElement): void { this.card = { box, inner }; this.watch?.observe(inner); }
  stand(place: Place): void { this.place = place; this.look(this.focus); }
  private put(x: number, y: number): void {
    const { box, inner } = this.card!, first = !box.dataset['in'];
    if (first) box.style.transition = 'none';
    box.style.height = `${inner.offsetHeight}px`;
    box.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    if (first) { void box.offsetWidth; box.style.transition = ''; box.dataset['in'] = 'yes'; }
  }
  /** Right below the line, starting where its words start. */
  private under(b: Box, k: number, y: number): void {
    if (!this.card || this.place !== 'under') return;
    const w = this.host.clientWidth, h = this.host.clientHeight, { offsetWidth: cw } = this.card.box, ch = this.card.inner.offsetHeight;
    this.put(Math.max(12, Math.min(w - cw - 12, w / 2 + (b.x - 7 - this.width / 2) * k)), Math.max(12, Math.min(h - ch - 12, y + (b.y + b.h) * k + UNDER)));
  }

  /** How far out the whole page is shown. */
  private far(): number { return Math.max(0.2, Math.min((this.host.clientHeight - 52) / this.now!.pages[0]!.height, (this.host.clientWidth - 48) / this.width)); }
  private close(): number { return Math.max(this.far(), Math.min(1.5, (this.host.clientWidth - 24) / this.width)); }
  /** The whole page, or close on one line with the rest dimmed. */
  look(id: string | null): void {
    if (!this.now) return;
    const b = id ? this.box(id) : null, w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.focus = b ? id : null;
    // The next line is on its way. Everything stays put until it is known.
    if (!b && this.place === 'under') return;
    const page = this.now.pages[0]!, cw = this.card?.box.offsetWidth ?? 0, ch = this.card?.inner.offsetHeight ?? 0;
    let k = this.far(), x = 0, y = (h - page.height * k) / 2;
    if (b) {
      k = this.close();
      // High enough for the whole card to fit below, and never past the top of the page.
      const line = Math.max(66, Math.min(h * 0.3, h - ch - b.h * k - UNDER - 16));
      y = Math.min(26, line - b.y * k);
      this.light(b); this.under(b, k, y);
    } else if (this.place === 'low') {
      k = Math.max(k, Math.min(1.5, (w * 0.52) / this.width)); y = Math.max(26, y);
      if (this.card) this.put((w - cw) / 2, h - ch - 22);
    } else if (cw) {
      const gap = w > 1100 ? 56 : 32, wide = this.width * k, left = Math.max(20, (w - wide - gap - cw) / 2);
      x = left + wide / 2 - w / 2;
      this.put(left + wide + gap, (h - ch) / 2);
    }
    this.at = { k, y };
    this.cam.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    this.paper.classList.toggle('focus', Boolean(b));
    this.paper.classList.toggle('near', !b && this.place === 'low');
  }
  /** The highlight, and the dimming on either side of it. */
  private light(b: Box): void {
    this.above.style.transform = `translateY(${b.y - 1 - this.height}px)`;
    this.below.style.transform = `translateY(${b.y + b.h + 1}px)`;
    set(this.glow, { x: b.x - 7, y: b.y - 1, w: b.w + 14, h: b.h + 2 });
    this.write(b);
  }
  private write(b: Box): void {
    const page = this.now!.pages.findIndex((p, i) => b.y < this.top(i) + p.height);
    if (page >= 0) this.ink.replaceChildren(this.letters(this.now!, page, { x: b.x - 7, y: b.y - 1, w: b.w + 14, h: b.h + 2 }));
  }
  perch(id: string): void {
    const b = this.now && this.box(id);
    if (!b) return;
    this.bird.classList.add('on', 'fly'); this.bird.classList.remove('hover');
    this.bird.style.transform = `translate(${Math.max(3, b.x - 40)}px,${b.y - 3}px)`;
    if (this.birdTimer) clearTimeout(this.birdTimer);
    this.birdTimer = setTimeout(() => { this.bird.classList.remove('fly'); this.bird.classList.add('hover'); }, 750);
  }
  /** Colours lines by what is known about them. */
  paint(marks: ReadonlyMap<string, Mark>): void { this.marks = marks; this.dress(); }
  /** Whether a line can be picked now, with the pointer or the keyboard. */
  pickable(on: boolean): void { this.picks = on; this.dress(); }
  private dress(): void {
    this.hits.classList.toggle('open', this.picks);
    for (const b of this.hits.querySelectorAll<HTMLElement>('button')) { b.className = this.marks.get(b.dataset['id']!) ?? ''; b.tabIndex = this.picks ? 0 : -1; }
  }
  birdOff(): void { this.bird.classList.remove('on'); }

  think(id: string, on: boolean): void {
    this.fx.querySelector('.st-think')?.remove();
    const b = on && this.now ? this.box(id) : null;
    if (b) set(make('st-think', this.fx), { x: b.x - 6, y: b.y - 2, w: b.w + 12, h: b.h + 3 });
  }
  /** A brief green wash, like ink drying. */
  dry(id: string): void {
    const b = this.now && this.box(id);
    if (!b) return;
    const el = make('st-dry', this.fx);
    set(el, { x: b.x - 6, y: b.y - 2, w: b.w + 12, h: b.h + 3 });
    setTimeout(() => el.remove(), 1350);
  }

  /** Cuts a word out of a page and drops the paper behind it. */
  private cut(baked: Baked, page: number, w: Word): HTMLCanvasElement {
    const b = this.word(w, page), pad = 1.2;
    return this.letters(baked, page, { ...b, x: b.x - pad, w: b.w + pad * 2 });
  }
  private letters(baked: Baked, page: number, b: Box, paper = false): HTMLCanvasElement {
    const from = baked.pages[page]!, k = from.canvas.width / from.width;
    const el = document.createElement('canvas');
    el.className = 'st-word';
    el.width = Math.max(1, Math.ceil(b.w * k)); el.height = Math.max(1, Math.ceil(b.h * k));
    set(el, { x: b.x, y: b.y, w: el.width / k, h: el.height / k });
    const ctx = el.getContext('2d', { willReadFrequently: !paper });
    if (!ctx) return el;
    ctx.drawImage(from.canvas, b.x * k, (b.y - this.top(page)) * k, el.width, el.height, 0, 0, el.width, el.height);
    if (paper) return el;
    const img = ctx.getImageData(0, 0, el.width, el.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = 1 - Math.min(d[i]!, d[i + 1]!, d[i + 2]!) / 255;
      if (a > 0) for (let c = 0; c < 3; c++) d[i + c] = (d[i + c]! - (1 - a) * 255) / a;
      d[i + 3] = a * 255;
    }
    ctx.putImageData(img, 0, 0);
    return el;
  }

  /** Lifts the line off the page, and with it every part of the page that has to make room. Says how far each part goes. */
  private lift(id: string, before: Baked, after: Baked, page: number, was: Box): { el: HTMLElement; by: number }[] {
    const from = before.rows[page] ?? [], to = after.rows[page] ?? [], top = this.top(page), { width, height } = before.pages[page]!;
    const blank = (b: Box): void => set(make('st-cover', this.moving), b);
    blank({ x: was.x - 2, y: was.y - 1, w: was.w + 5, h: was.h + 2 });
    const rows = from.map((r, i) => ({ ...r, by: r.y - (to[i]?.y ?? r.y) }));
    if (rows.every((r) => Math.abs(r.by) < 0.05)) return [];
    const parts: { y: number; end: number; by: number }[] = [], low = was.y + was.h + 1;
    let last: (typeof rows)[number] | null = null;
    for (const r of rows) {
      if (r.line !== id && (!last || last.line === id || Math.abs(last.by - r.by) > 0.01)) {
        // The space between two parts goes with the upper one, except right after a line that may have grown.
        const y = !last ? top : last.line === id ? low : top + height - (last.line ? last.y - last.size * 0.32 : r.y + r.size * 0.9);
        const open = parts.at(-1);
        if (open && last?.line !== id) open.end = y;
        parts.push({ y, end: top + height, by: r.by });
      } else if (r.line === id && last && last.line !== id) parts.at(-1)!.end = was.y - 1;
      last = r;
    }
    const go = parts.filter((p) => Math.abs(p.by) >= 0.05 && p.end > p.y).map((p) => ({ box: { x: 0, y: p.y, w: width, h: p.end - p.y }, by: p.by }));
    const own = rows.find((r) => r.line === id)?.by ?? 0;
    // The bullet mark belongs to the line, though not to its words.
    if (Math.abs(own) >= 0.05) go.push({ box: { x: 0, y: was.y - 1, w: was.x - 2, h: was.h + 2 }, by: own });
    go.forEach((p) => blank(p.box));
    return go.map((p) => { const el = this.letters(before, page, p.box, go.length === 1); this.moving.append(el); return { el, by: p.by }; });
  }

  /** Whole parts of a page glide past each other to their new places. `went` tells where each row of the page before stands in the one after. */
  async move(before: Baked, after: Baked, went: readonly (readonly number[])[], gone: () => boolean): Promise<void> {
    this.clearMarks(); this.look(null);
    if (prefersReducedMotion() || this.fast) { this.show(after); return; }
    this.show(before);
    const anims: Animation[] = [];
    before.pages.forEach(({ width, height }, page) => {
      const top = this.top(page), from = before.rows[page] ?? [], to = after.rows[page] ?? [];
      const rows = from.map((r, i) => ({ ...r, by: r.y - (to[went[page]?.[i] ?? -1]?.y ?? r.y) })).sort((a, b) => b.y - a.y);
      const parts: { y: number; end: number; by: number }[] = [];
      for (const r of rows) {
        const last = parts.at(-1);
        if (last && Math.abs(last.by - r.by) < 0.05) continue;
        const y = last ? top + height - (r.y + r.size * 0.95) : top;
        if (last) last.end = y;
        parts.push({ y, end: top + height, by: r.by });
      }
      const go = parts.filter((p) => Math.abs(p.by) >= 0.05).map((p) => ({ box: { x: 0, y: p.y, w: width, h: p.end - p.y }, by: p.by }));
      go.forEach((p) => set(make('st-cover', this.moving), p.box));
      // What rises passes over what sinks, on its own piece of paper, so their letters never mix.
      for (const { box, by } of go.sort((a, b) => b.by - a.by)) {
        const el = this.letters(before, page, box, true);
        this.moving.append(el);
        anims.push(el.animate([{ transform: 'none' }, { transform: `translateY(${by}px)` }], { duration: 900, easing: EASE, fill: 'both' }));
      }
    });
    await Promise.all(anims.map((a) => a.finished.catch(() => undefined)));
    if (gone()) return;
    this.show(after); this.moving.replaceChildren();
  }

  /** One motion: weak words are struck together, then fade while the kept ones glide, the new ones come in and the page makes room. `back` is the way back, with nothing struck or marked. */
  async rewrite(id: string, before: Baked, after: Baked, gone: () => boolean, back = false): Promise<void> {
    const a = before.resume.blocks.get(id), b = after.resume.blocks.get(id);
    if (!a || !b || prefersReducedMotion() || this.fast) { this.show(after); this.look(this.focus); if (!back) this.mark(id, before, after); return; }
    const list = after.resume.lines.find((l) => l.id === id)?.kind === 'list';
    const moves = compareWords(a.lines.flatMap((l) => l.words), b.lines.flatMap((l) => l.words), list);
    const sprites = make('st-sprites', this.fx);
    const was = this.box(id, before)!, will = this.box(id, after)!;
    // The words live in the sprites from here on; the page under them is blank paper.
    const olds = moves.filter((m) => m.kind !== 'add').map((m) => ({ m, el: this.cut(before, a.page, m.from) }));
    sprites.append(...olds.map((o) => o.el));
    const parts = this.lift(id, before, after, a.page, was);
    this.ink.hidden = true;
    const strikes: HTMLElement[] = [];
    let last: Box | null = null, line: HTMLElement | null = null;
    if (!back) for (const { m } of olds) {
      if (m.kind !== 'del') { last = null; continue; }
      const w = this.word(m.from, a.page);
      if (last && line && Math.abs(last.y - w.y) < 2) line.style.width = `${w.x + w.w - parseFloat(line.style.left)}px`;
      else { line = make('st-strike', sprites); set(line, { x: w.x, y: w.y + w.h * 0.56, w: w.w, h: 1.1 }); strikes.push(line); }
      last = w;
    }
    if (strikes.length) {
      strikes.forEach((s) => s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: 'ease' }));
      await this.beat(640);
      if (gone()) return;
    }
    this.light(will); this.under(will, this.at.k, this.at.y);
    if (parts.length) this.hits.classList.add('away');
    const anims: Animation[] = [];
    const go = (el: HTMLElement, frames: Keyframe[], o: KeyframeAnimationOptions): void => { anims.push(el.animate(frames, { easing: EASE, fill: 'both', ...o })); };
    const out = { duration: 300, easing: 'ease-out' }, into = { duration: 480, delay: 260, easing: 'ease-out' };
    strikes.forEach((s) => go(s, [{ opacity: 1 }, { opacity: 0 }], out));
    for (const { el, by } of parts) go(el, [{ transform: 'none' }, { transform: `translateY(${by}px)` }], { duration: 640 });
    // A kept word glides along its row, and with it. One that changes row fades across instead.
    const rowOf = new Map([a, b].flatMap((k) => k.lines.flatMap((l, i) => l.words.map((w) => [w, i] as const))));
    const hops = (m: { from: Word; to: Word }): boolean => !list && rowOf.get(m.from) !== rowOf.get(m.to);
    for (const { m, el } of olds) {
      if (m.kind === 'same') {
        const p = this.word(m.from, a.page), q = this.word(m.to, b.page);
        if (hops(m)) { go(el, [{ opacity: 1 }, { opacity: 0 }], out); }
        else if (m.from.text !== m.to.text) {
          // The same word with other punctuation: the new one makes the trip.
          const now = this.cut(after, b.page, m.to);
          el.replaceWith(now);
          go(now, [{ transform: `translate(${p.x - q.x}px,${p.y - q.y}px)` }, { transform: 'none' }], { duration: 640 });
        } else go(el, [{ transform: 'none' }, { transform: `translate(${q.x - p.x}px,${q.y - p.y}px)` }], { duration: 640 });
      } else go(el, [{ opacity: 1 }, { opacity: 0 }], out);
    }
    for (const m of moves) {
      if (m.kind === 'del') continue;
      if (m.kind === 'same' && !hops(m)) continue;
      const el = this.cut(after, b.page, m.to);
      sprites.append(el);
      go(el, [{ opacity: 0 }, { opacity: 1 }], into);
    }
    if (!back) this.mark(id, before, after, true);
    await this.beat(760);
    if (gone()) return;
    anims.forEach((x) => x.finish());
    this.show(after);
    this.ink.hidden = false; this.moving.replaceChildren(); sprites.remove(); this.hits.classList.remove('away');
    if (Math.abs(was.y - will.y) > 0.5 && this.bird.classList.contains('on')) this.perch(id);
  }
  /** A light yellow under the new words until there is a decision. */
  private mark(id: string, before: Baked, after: Baked, fade = false): void {
    this.fx.querySelectorAll('.st-new').forEach((e) => e.remove());
    const a = before.resume.blocks.get(id), b = after.resume.blocks.get(id);
    if (!a || !b) return;
    const list = after.resume.lines.find((l) => l.id === id)?.kind === 'list';
    let last: Box | null = null, el: HTMLElement | null = null;
    for (const m of compareWords(a.lines.flatMap((l) => l.words), b.lines.flatMap((l) => l.words), list)) {
      if (m.kind !== 'add') { last = null; continue; }
      const w = this.word(m.to, b.page);
      if (last && el && Math.abs(last.y - w.y) < 2) el.style.width = `${w.x + w.w + 1.5 - parseFloat(el.style.left)}px`;
      else { el = make(`st-new ${fade ? 'in' : ''}`); this.fx.prepend(el); set(el, { x: w.x - 1.5, y: w.y + 0.5, w: w.w + 3, h: w.h - 0.5 }); }
      last = w;
    }
  }
  clearMarks(): void { this.fx.querySelectorAll('.st-new').forEach((e) => e.remove()); }

  /**
   * The analysis. The page tilts and a beam works over it: the first pass reads, the
   * second marks skills, later ones match. It goes on for as long as Claude needs.
   */
  async scan(o: ScanOptions, gone: () => boolean): Promise<void> {
    if (!this.now) return;
    this.birdOff(); this.look(null); this.clearMarks();
    const calm = prefersReducedMotion(), H = this.height;
    const layer = make('st-scan', this.fx), veil = make('st-unread', layer), trail = make('st-trail', layer), band = make('st-band', trail), edge = make('st-edge', this.fx);
    const seen = new Set<string>();
    const lines = this.now.resume.lines.map((l) => ({ id: l.id, y: this.box(l.id)?.y ?? 0 }));
    const marks = this.now.resume.lines.flatMap((l) => {
      const b = this.now!.resume.blocks.get(l.id)!, words = b.lines.flatMap((x) => x.words);
      const hit = new Set<Word>();
      const alone = words.map((w) => findSkills(l.kind === 'list' ? `, ${w.text},` : w.text).length > 0);
      words.forEach((w, i) => {
        const next = words[i + 1];
        if (alone[i]) hit.add(w); else if (next && !alone[i + 1] && findSkills(`${w.text} ${next.text}`).length) { hit.add(w); hit.add(next); }
      });
      return [...hit].map((w) => { const p = this.word(w, b.page), el = make('st-kw', layer); set(el, { x: p.x - 1, y: p.y + 0.5, w: p.w + 2, h: p.h - 0.5 }); return { el, id: l.id, y: p.y, on: false }; });
    });
    this.paper.classList.add('scanning');
    // Up close the page is taller than the desk, so it drifts along with the beam.
    const drift = calm ? 0 : Math.max(0, H - (this.host.clientHeight - 90) / this.at.k), time = PASS * (this.now.pages.length > 1 ? 1.6 : 1);
    let pan = 0, pass = -1, tilt = 0, last = performance.now(), clock = 0;
    const lean = (): void => { this.paper.style.transform = calm ? '' : `translateY(${-pan * drift * tilt}px) perspective(1500px) rotateX(${tilt * (7 + 1.6 * Math.sin(clock / 1500))}deg) rotateY(${tilt * -9 * Math.cos(clock / 2600)}deg) scale(${1 - 0.035 * tilt})`; };
    // A hidden window gets no frames, so a timer keeps it moving.
    const frame = (): Promise<void> => new Promise((done) => { let d = false; const f = (): void => { if (!d) { d = true; done(); } }; requestAnimationFrame(f); setTimeout(f, 80); });
    while (!gone()) {
      const at = performance.now(), dt = Math.min(120, at - last); last = at; clock += dt; tilt += (1 - tilt) * Math.min(1, dt / 380);
      const n = Math.floor(clock / time), f = (clock % time) / time, e = (1 - Math.cos(Math.PI * f)) / 2, down = n % 2 === 0, y = (down ? e : 1 - e) * H; pan = y / H;
      if (n !== pass) { pass = n; o.say(o.says[Math.min(n, o.says.length - 1)]!); }
      edge.style.transform = `translateY(${y}px)`;
      band.style.transform = down ? `translateY(${y - BEAM}px)` : `translateY(${y}px) scaleY(-1)`;
      veil.style.transform = `translateY(${n === 0 ? y : H + 4}px)`;
      for (const l of lines) if (!seen.has(l.id) && (n > 0 || l.y < y)) { seen.add(l.id); o.onLine?.(l.id); }
      if (n >= 1) for (const m of marks) if (!m.on && (n > 1 || m.y > y)) { m.on = true; m.el.classList.add('hit'); }
      if (n >= 2 && o.onMark) for (const l of lines) if (n > 2 || l.y < y) o.onMark(l.id);
      lean();
      if ((this.fast || n >= o.min || calm) && o.until()) break;
      await frame();
    }
    if (gone()) return;
    // The answer is in: let go of everything together.
    for (const l of lines) if (!seen.has(l.id)) o.onLine?.(l.id);
    this.paper.classList.add('ending');
    const from = tilt, start = performance.now(), length = this.fast || calm ? 1 : 650;
    for (;;) {
      const p = Math.min(1, (performance.now() - start) / length);
      tilt = from * (1 - p) * (1 - p) * (1 + 2 * p); lean();
      if (p === 1 || gone()) break;
      await frame();
    }
    if (gone()) return;
    this.paper.style.transform = ''; this.paper.classList.remove('scanning', 'ending');
    layer.remove(); edge.remove();
  }
}
