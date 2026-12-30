import { touchUp } from '@/studio/rewrite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ENGINE_ERRORS, EngineError, type Engine } from '@/studio/engine';
import { fieldOf, fixLine, writeMain, type Suggestion } from '@/studio/flow';
import { judgeResume } from '@/studio/judge';
import type { ResumeDocument } from '@/studio/document';
import { saysNothing } from '@/studio/questions';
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
  if (s.reason === 'tense') return 'Matches the tense of the rest';
  if (s.reason === 'trim') return 'Shorter, with the same facts';
  if (touchUp(s.before) === s.after && s.after !== s.before) return 'Fixes a small slip';
  if (s.reason === 'surface') return added.length ? `Names ${added.slice(0, 2).join(' and ')}, which they ask for` : 'Shows what they ask for sooner';
  const used = facts.filter((f) => f.source === 'answer' && s.facts.includes(f.id) && uses(s.after, f));
  if (used.some((f) => /\d/.test(f.text)) && /\d/.test(s.after) && !/\d/.test(s.before)) return 'Adds the number you gave';
  if (used.some((f) => f.topic === 'own')) return 'Says what you did yourself';
  if (used.length) return 'Adds what you told me';
  return s.after.length < s.before.length * 0.9 ? 'Shorter and more direct' : 'Clearer and more direct';
}

/** Each change goes onto the page ("playing") and waits for a yes or no ("decide"). After that any line can be looked at, put back or changed. */
export type Phase = 'idle' | 'playing' | 'decide' | 'look' | 'edit' | 'busy' | 'done';
interface Options {
  doc: ResumeDocument; engine: Engine; facts: readonly Fact[];
  /** Wordings already in place before this review, such as the main resume's. */
  base: ReadonlyMap<string, string>;
  onChange: (edits: Edit[]) => void;
  say: (text: string) => void;
  /** Saves one more detail about a line and gives back everything known. */
  onDetail?: (line: string, question: string, answer: string) => Promise<Fact[]>;
}

/** Puts changes on the page one at a time for a yes or no, then lets any of them be put back or changed. */
export function useReview({ doc, engine, facts, base, onChange, say, onDetail }: Options): {
  edits: Edit[]; at: number; phase: Phase; error: string; canPick: boolean; canUndo: boolean;
  start: (stage: Stage, edits: Edit[]) => void; decide: (keep: boolean) => void; keepAll: () => void; swap: () => void; close: () => void; undo: () => void;
  pick: (line: string) => void; edit: () => void; cancel: () => void; write: (words: string) => void; wish: (text: string) => void; add: (answer: string) => void;
} {
  const [edits, setEdits] = useState<Edit[]>([]);
  const [at, setAt] = useState(-1);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [past, setPast] = useState<{ edits: Edit[]; at: number }[]>([]);
  const live = useRef({ edits, at, phase, past }); live.current = { edits, at, phase, past };
  const stage = useRef<Stage | null>(null);
  const options = useRef({ doc, engine, facts, base, onChange, say, onDetail }); options.current = { doc, engine, facts, base, onChange, say, onDetail };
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

  /** The next change nobody has decided on goes onto the page, and waits there. With none left, the review is done. */
  const next = useCallback(async (list: Edit[]): Promise<void> => {
    const s = stage.current!, o = options.current, order = new Map(o.doc.resume.lines.map((l, k) => [l.id, k]));
    // Down the page, so the eye never has to jump back up.
    const i = list.reduce((best, e, k) => (e.state === 'open' && e.after !== e.before && (best < 0 || (order.get(e.line) ?? 0) < (order.get(list[best]!.line) ?? 0)) ? k : best), -1);
    if (i < 0) { await finish(list); return; }
    const e = list[i]!, now = words(list), mine = (): boolean => live.current.edits === list && live.current.at === i && live.current.phase === 'playing';
    live.current.at = i; live.current.phase = 'playing'; setAt(i); setPhase('playing'); setError(''); o.say(headline(e, o.facts));
    try {
      const [a, b] = await Promise.all([o.doc.bake(now), o.doc.bake(new Map(now).set(e.line, e.after))]);
      if (!mine()) return;
      const on = await s.scene(async (gone) => {
        s.clearMarks(); s.show(a); s.look(e.line); s.perch(e.line);
        await s.beat(900);
        if (!gone()) await s.rewrite(e.line, a, b, gone);
      });
      // Whatever cut the motion short, the page ends up showing the change.
      if (!on && mine() && !s.playing) { s.show(b); s.look(e.line); }
    } catch { /* the words are on the card either way */ }
    if (mine()) { live.current.phase = 'decide'; setPhase('decide'); }
  }, [finish, words]);

  const start = useCallback((s: Stage, list: Edit[]): void => { stage.current = s; live.current.past = []; setPast([]); live.current.edits = list; setEdits(list); void next(list).catch(() => { live.current.phase = 'done'; setPhase('done'); }); }, [next]);
  const deciding = (): boolean => live.current.phase === 'decide' || (live.current.phase === 'playing' && live.current.edits[live.current.at]?.state === 'open');
  /** Yes or no to the change in hand, then on to the next. */
  const decide = (keep: boolean): void => {
    const { edits: list, at: i } = live.current, e = list[i], s = stage.current, o = options.current;
    if (!deciding() || !e || !s) return;
    remember();
    const after = list.map((x, k): Edit => (k === i ? { ...x, state: keep ? 'kept' : 'reverted' } : x));
    save(after); s.stop(); live.current.phase = 'playing'; setPhase('playing');
    if (keep) { void next(after); return; }
    o.say('Back to your words');
    void (async () => {
      const was = words(list);
      try { const [a, b] = await Promise.all([o.doc.bake(new Map(was).set(e.line, e.after)), o.doc.bake(was)]); if (live.current.edits === after) await s.scene(async (gone) => { s.clearMarks(); await s.rewrite(e.line, a, b, gone, true); }); } catch { /* on to the next */ }
      if (live.current.edits === after) await next(after);
    })();
  };
  const keepAll = (): void => {
    const { edits: list } = live.current;
    if (!deciding()) return;
    remember();
    const after = list.map((x): Edit => (x.state === 'open' ? { ...x, state: 'kept' } : x));
    save(after); void finish(after);
  };
  const remember = (): void => { const p = [...live.current.past, { edits: live.current.edits, at: live.current.at }]; live.current.past = p; setPast(p); };
  /** Puts the line in hand back to what it said, or the change back in. */
  const swap = (): void => {
    const { edits: list, at: i, phase: p } = live.current, e = list[i];
    if (p !== 'look' || !e) return;
    remember();
    const back = e.state !== 'reverted', then = list.map((x, k): Edit => (k === i ? { ...x, state: back ? 'reverted' : 'kept' } : x)), s = stage.current!, book = options.current.doc;
    save(then); live.current.phase = 'playing'; setPhase('playing'); s.clearMarks(); options.current.say(back ? 'Back to your words' : headline(e, options.current.facts));
    void Promise.all([book.bake(words(list)), book.bake(words(then))]).then(async ([was, is]) => {
      if (await s.scene((gone) => s.rewrite(e.line, was, is, gone, back)) && live.current.edits === then) await next(then);
    }).catch(() => next(then));
  };
  const undo = (): void => {
    const last = live.current.past.at(-1);
    if (!last || live.current.phase === 'busy') return;
    const p = live.current.past.slice(0, -1); live.current.past = p; setPast(p);
    save(last.edits); stage.current?.stop(); void next(last.edits);
  };
  const close = (): void => { if (live.current.phase === 'look') void next(live.current.edits); };
  /** A line picked on the page: a changed one shows what it said before, any other can be written over. */
  const pick = (line: string): void => {
    const { edits: list, phase: p } = live.current, s = stage.current;
    if ((p !== 'done' && p !== 'look') || !s) return;
    setError('');
    const i = list.findIndex((e) => e.line === line && e.after !== e.before);
    s.clearMarks(); s.look(line); s.perch(line);
    if (i >= 0) { live.current.at = i; setAt(i); options.current.say(list[i]!.state === 'reverted' ? 'Your words' : headline(list[i]!, options.current.facts)); live.current.phase = 'look'; setPhase('look'); return; }
    const now = words(list).get(line) ?? options.current.doc.resume.blocks.get(line)?.text;
    if (now === undefined) return;
    remember();
    // It becomes a change of its own once there is something new to say.
    const own: Edit = { line, before: now, after: now, facts: [line], reason: 'wish', by: 'you', state: 'open' }, all = [...list, own];
    live.current.edits = all; live.current.at = list.length; setEdits(all); setAt(list.length);
    options.current.say('Change this line'); setPhase('edit');
  };
  const edit = (): void => { if (live.current.phase !== 'look' && !deciding()) return; stage.current?.stop(); live.current.phase = 'edit'; setError(''); options.current.say('Change this line'); setPhase('edit'); };
  const cancel = (): void => {
    asking.current?.abort();
    const { edits: list, at: i } = live.current, e = list[i];
    if (e && e.by === 'you' && e.after === e.before) {
      const last = live.current.past.at(-1), p = live.current.past.slice(0, -1); live.current.past = p; setPast(p);
      if (last) { live.current.edits = last.edits; setEdits(last.edits); void finish(last.edits); }
      return;
    }
    if (e?.state === 'open') { void next(list); return; }
    setError(''); live.current.phase = 'look'; setPhase('look');
    if (e) options.current.say(headline(e, options.current.facts));
  };
  const replace = async (change: Partial<Edit>): Promise<void> => {
    const { edits: list, at: i } = live.current, old = list[i]!;
    if (!(old.by === 'you' && old.after === old.before)) remember();
    const then = list.map((x, k): Edit => (k === i ? { ...x, ...change, state: 'kept' } : x));
    save(then);
    const s = stage.current!, o = options.current, others = words(list, i);
    setPhase('playing');
    const on = await s.scene(async (gone) => {
      const [a, b] = await Promise.all([o.doc.bake(new Map(others).set(old.line, old.state === 'reverted' ? old.before : old.after)), o.doc.bake(new Map(others).set(old.line, then[i]!.after))]);
      if (gone()) return;
      s.clearMarks(); s.show(a); o.say(headline(then[i]!, o.facts));
      await s.rewrite(old.line, a, b, gone);
    });
    if (on || live.current.edits === then) { live.current.phase = 'look'; setPhase('look'); }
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
    const original = options.current.doc.resume.blocks.get(e.line)!.text, after = typed.split('\n').filter((t) => t.trim()).map((t) => tidy(t, original)).join('\n');
    if (after === e.after) { cancel(); return; }
    void options.current.doc.fits(e.line, after, besides(list, i)).then((fit) => {
      // A last row of only a word or two is theirs to choose.
      if (live.current.edits !== list) return;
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
  /** Works the answer to the card's question into the line. */
  const add = (answer: string): void => {
    const { edits: list, at: i, phase: p } = live.current, e = list[i], o = options.current;
    if (p !== 'look' || !e?.gap || !o.onDetail) return;
    const gap = e.gap, { gap: _, ...rest } = e, next = list.map((x, k) => (k === i ? rest : x));
    const keepAsIs = (text: string): void => { stage.current!.think(e.line, false); if (control.signal.aborted) return; o.say(text); live.current.phase = 'look'; setPhase('look'); };
    const control = new AbortController(); asking.current = control;
    if (saysNothing(answer)) { save(next); return; }
    setPhase('busy'); setError(''); o.say('Adding that'); stage.current!.think(e.line, true);
    void (async () => {
      const facts = await o.onDetail!(e.line, gap, answer);
      if (control.signal.aborted) return;
      save(next);
      const now = besides(list, i).set(e.line, e.after);
      const out = await writeMain({ engine: o.engine, signal: control.signal }, judgeResume(o.doc.resume.lines), facts, new Set([e.line]), (id, said, others) => o.doc.fits(id, said, others), fieldOf(o.doc.resume.text), now);
      const found = out.suggestions.find((s) => s.line === e.line);
      if (!found) { keepAsIs('That didn’t improve the line, so it stays'); return; }
      stage.current!.think(e.line, false);
      if (!control.signal.aborted) await replace({ after: found.after, by: 'claude', facts: found.facts });
    })().catch((err: unknown) => keepAsIs(err instanceof EngineError ? ENGINE_ERRORS[err.kind] : ENGINE_ERRORS.unknown));
  };
  return { edits, at, phase, error, canPick: phase === 'done' || (phase === 'look' && !edits.some((e) => e.state === 'open')), canUndo: past.length > 0 && phase !== 'busy' && phase !== 'edit' && phase !== 'playing', start, decide, keepAll, swap, close, undo, pick, edit, cancel, write, wish, add };
}
