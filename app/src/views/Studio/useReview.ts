import { useCallback, useEffect, useRef, useState } from 'react';
import { ENGINE_ERRORS, EngineError, type Engine } from '@/studio/engine';
import { fixLine, type Suggestion } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import type { ResumeDocument } from '@/studio/document';
import { findSkills } from '@/studio/skills';
import type { Edit } from '@/studio/store';
import { tidy, uses, type Fact } from '@/studio/verify';
import type { Stage } from './stage';

/** What a change does, in a few words. */
export function headline(s: Suggestion, facts: readonly Fact[]): string {
  const added = findSkills(s.after).filter((k) => !findSkills(s.before).some((o) => o.name === k.name)).map((k) => k.name);
  if (s.by === 'you') return 'Your words';
  if (s.reason === 'added') return `Adds ${s.for ?? 'the skill'}`;
  if (s.reason === 'order') return `Puts ${s.for ?? 'their skills'} first`;
  if (s.reason === 'wish') return 'Changed the way you asked';
  if (s.reason === 'trim') return 'Shorter, with the same facts';
  if (s.reason === 'surface') return added.length ? `Names ${added.slice(0, 2).join(' and ')}, which they ask for` : 'Shows what they ask for sooner';
  const used = facts.filter((f) => f.source === 'answer' && s.facts.includes(f.id) && uses(s.after, f));
  if (used.some((f) => /\d/.test(f.text)) && /\d/.test(s.after) && !/\d/.test(s.before)) return 'Adds the number you gave';
  if (used.some((f) => f.topic === 'own')) return 'Says what you did yourself';
  if (used.length) return 'Adds what you told me';
  return s.after.length < s.before.length * 0.9 ? 'Shorter and more direct' : 'Clearer and more direct';
}

export type Phase = 'idle' | 'playing' | 'choose' | 'edit' | 'busy' | 'done';
interface Options {
  doc: ResumeDocument; engine: Engine; facts: readonly Fact[];
  /** Wordings already in place before this review, such as the main resume's. */
  base: ReadonlyMap<string, string>;
  onChange: (edits: Edit[]) => void;
  say: (text: string) => void;
}

/** Plays suggestions one at a time on the page and records what is decided about each. */
export function useReview({ doc, engine, facts, base, onChange, say }: Options): {
  edits: Edit[]; at: number; phase: Phase; error: string; canUndo: boolean;
  start: (stage: Stage, edits: Edit[]) => void; keep: () => void; revert: () => void; undo: () => void;
  edit: (line?: string) => void; cancel: () => void; write: (words: string) => void; wish: (text: string) => void;
} {
  const [edits, setEdits] = useState<Edit[]>([]);
  const [at, setAt] = useState(-1);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [past, setPast] = useState<{ edits: Edit[]; at: number }[]>([]);
  const live = useRef({ edits, at, phase, past }); live.current = { edits, at, phase, past };
  const stage = useRef<Stage | null>(null);
  const options = useRef({ doc, engine, facts, base, onChange, say }); options.current = { doc, engine, facts, base, onChange, say };
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);

  const words = useCallback((list: readonly Edit[], but = -1): Map<string, string> => {
    const out = new Map(options.current.base);
    list.forEach((e, i) => { if (e.state === 'kept' && i !== but) out.set(e.line, e.after); });
    return out;
  }, []);
  const save = useCallback((next: Edit[]): void => { live.current.edits = next; setEdits(next); options.current.onChange(next); }, []);

  const finish = useCallback(async (list: Edit[]): Promise<void> => {
    const s = stage.current!;
    s.stop(); s.clearMarks(); s.birdOff();
    s.show(await options.current.doc.bake(words(list))); s.look(null);
    live.current.at = list.length; setAt(list.length); setPhase('done');
  }, [words]);

  const play = useCallback(async (i: number, list: Edit[], quick = false): Promise<void> => {
    const s = stage.current!, e = list[i], o = options.current;
    if (!e) { await finish(list); return; }
    live.current.at = i; setAt(i); setPhase('playing'); setError('');
    const from = words(list, i), to = new Map(from).set(e.line, e.after);
    const before = o.doc.bake(from), after = o.doc.bake(to);
    // The next page is made ready while this one is being read.
    const next = list.findIndex((x, k) => k > i && x.state === 'open');
    void after.then(() => { if (next > 0) void o.doc.bake(new Map(to).set(list[next]!.line, list[next]!.after)).catch(() => undefined); }).catch(() => undefined);
    const on = await s.scene(async (gone) => {
      const [a, b] = await Promise.all([before, after]);
      if (gone()) return;
      if (quick) s.fast = true;
      s.clearMarks(); s.show(a); s.look(e.line); s.perch(e.line); o.say(headline(e, o.facts));
      await s.beat(1250);
      if (gone()) return;
      await s.rewrite(e.line, a, b, gone);
    });
    if (on) setPhase('choose');
  }, [finish, words]);

  const go = useCallback((list: Edit[]): void => {
    const next = list.findIndex((e) => e.state === 'open');
    void (next < 0 ? finish(list) : play(next, list));
  }, [finish, play]);

  const start = useCallback((s: Stage, list: Edit[]): void => { stage.current = s; live.current.past = []; setPast([]); live.current.edits = list; setEdits(list); go(list); }, [go]);
  const remember = (): void => { const p = [...live.current.past, { edits: live.current.edits, at: live.current.at }]; live.current.past = p; setPast(p); };
  const settle = (state: 'kept' | 'reverted'): void => {
    const { edits: list, at: i, phase: p } = live.current, e = list[i];
    if (p !== 'choose' || !e) return;
    remember();
    const next = list.map((x, k) => (k === i ? { ...x, state } : x));
    save(next); setPhase('playing'); live.current.phase = 'playing';
    const s = stage.current!;
    s.clearMarks();
    const book = options.current.doc;
    void Promise.all([book.bake(words(next)), book.bake(words(list, i).set(e.line, e.after))]).then(async ([b, was]) => {
      if (state === 'kept') { s.show(b); s.dry(e.line); await new Promise((r) => setTimeout(r, 620)); }
      else if (!await s.scene((gone) => s.rewrite(e.line, was, b, gone, true))) return;
      if (live.current.edits === next && stage.current === s) go(next);
    }).catch(() => undefined);
  };
  const undo = (): void => {
    const last = live.current.past.at(-1);
    if (!last || live.current.phase === 'busy') return;
    const p = live.current.past.slice(0, -1); live.current.past = p; setPast(p);
    save(last.edits);
    if (last.edits[last.at]) void play(last.at, last.edits, true); else void finish(last.edits);
  };
  const edit = (line?: string): void => {
    const { edits: list, at: i, phase: p } = live.current;
    if (p !== 'choose' && p !== 'done') return;
    setError('');
    if (line && list[i]?.line !== line) {
      // A line picked on the page becomes a change of its own.
      const now = words(list).get(line) ?? options.current.doc.resume.blocks.get(line)?.text;
      if (now === undefined) return;
      remember();
      const own: Edit = { line, before: now, after: now, facts: [line], reason: 'wish', by: 'you', state: 'open' };
      const at2 = p === 'done' ? list.length : i, next = [...list.slice(0, at2), own, ...list.slice(at2)];
      live.current.edits = next; live.current.at = at2; setEdits(next); setAt(at2);
      const s = stage.current!;
      s.clearMarks();
      void options.current.doc.bake(words(next)).then((b) => { s.show(b); s.look(line); s.perch(line); });
    }
    options.current.say('Change this line');
    setPhase('edit');
  };
  const cancel = (): void => {
    asking.current?.abort();
    const { edits: list, at: i } = live.current, e = list[i];
    if (e && e.by === 'you' && e.after === e.before) { const last = live.current.past.at(-1); undoTo(last); return; }
    setError(''); setPhase('choose');
    if (e) options.current.say(headline(e, options.current.facts));
  };
  const undoTo = (last: { edits: Edit[]; at: number } | undefined): void => {
    if (!last) return;
    const p = live.current.past.slice(0, -1); live.current.past = p; setPast(p);
    live.current.edits = last.edits; setEdits(last.edits);
    if (last.edits[last.at]) void play(last.at, last.edits, true); else void finish(last.edits);
  };
  const replace = async (change: Partial<Edit>): Promise<void> => {
    const { edits: list, at: i } = live.current, old = list[i]!;
    const next = list.map((x, k) => (k === i ? { ...x, ...change } : x));
    save(next);
    const s = stage.current!, o = options.current, others = words(list, i);
    setPhase('playing');
    const on = await s.scene(async (gone) => {
      const [a, b] = await Promise.all([o.doc.bake(new Map(others).set(old.line, old.after)), o.doc.bake(new Map(others).set(old.line, next[i]!.after))]);
      if (gone()) return;
      s.clearMarks(); s.show(a); o.say(headline(next[i]!, o.facts));
      await s.rewrite(old.line, a, b, gone);
    });
    if (on) setPhase('choose');
  };
  /** Wordings that are on the page, or may be once decided. Together they have to fit whatever is picked. */
  const besides = (list: readonly Edit[], i: number): Map<string, string> => {
    const out = new Map(options.current.base);
    list.forEach((e, k) => { if (k !== i && e.state !== 'reverted') out.set(e.line, e.after); });
    return out;
  };
  /** Their own words go in as typed. The only thing that can stop them is the space on the page. */
  const write = (typed: string): void => {
    const { edits: list, at: i } = live.current, e = list[i];
    if (!e) return;
    const original = options.current.doc.resume.blocks.get(e.line)!.text, after = tidy(typed, original);
    if (after === e.after) { cancel(); return; }
    void options.current.doc.fits(e.line, after, besides(list, i)).then((fit) => {
      // A last row of only a word or two is theirs to choose.
      if (fit !== true && fit !== 'loose') {
        const { min, max, most } = options.current.doc.resume.lines.find((l) => l.id === e.line)!.room, long = after.length > max;
        const aim = fit === 'page' ? max : most ?? max;
        setError(fit === 'letters' ? 'Your resume’s font is missing a letter in that. Try other words.' : long || min === 1 ? `${fit === 'page' ? 'The page has no space for another row' : 'Too long for this spot'}. Aim for about ${String(aim)} characters; this is ${String(after.length)}.` : `Too short for this spot, which would leave a gap. Aim for at least ${String(min)} characters; this is ${String(after.length)}.`);
        return;
      }
      setError('');
      void replace({ after, by: 'you' });
    });
  };
  /** Asks Claude for the change they describe. */
  const wish = (text: string): void => {
    const { edits: list, at: i } = live.current, e = list[i], o = options.current;
    if (!e) return;
    const line = judgeResume(o.doc.resume.lines).find((l) => l.id === e.line)!;
    setPhase('busy'); setError(''); o.say('Rewriting this line'); stage.current!.think(e.line, true);
    const control = new AbortController(); asking.current = control;
    const other = (kind: string): void => { stage.current!.think(e.line, false); if (control.signal.aborted) return; o.say('Change this line'); setError(kind); setPhase('edit'); };
    fixLine({ engine: o.engine, signal: control.signal }, line, e.after, text, o.facts, (id, said) => o.doc.fits(id, said, besides(list, i))).then((out) => {
      const found = out.suggestions[0];
      if (!found) { other('Couldn’t do that with what your resume and answers say. Type it yourself above.'); return; }
      stage.current!.think(e.line, false);
      if (!control.signal.aborted) void replace({ after: found.after, by: 'claude', reason: 'wish', facts: found.facts });
    }).catch((err: unknown) => other(err instanceof EngineError ? ENGINE_ERRORS[err.kind] : ENGINE_ERRORS.unknown));
  };
  return { edits, at, phase, error, canUndo: past.length > 0 && phase !== 'busy' && phase !== 'edit', start, keep: () => settle('kept'), revert: () => settle('reverted'), undo, edit, cancel, write, wish };
}
