/** Stands in for Claude while working on the screens in a browser. Never part of a build. */
import type { AskOptions, Engine } from '../engine';
import { CHECK_SYSTEM, SETUP_SYSTEM, TAILOR_SYSTEM } from '../prompts';

const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((done, stop) => { const t = setTimeout(done, ms); signal?.addEventListener('abort', () => { clearTimeout(t); stop(new Error('stopped')); }); });
interface Row { line: string; text: string; work?: boolean; first_look?: string; facts: { id: string; said: string }[] }
export const demoEngine: Engine = {
  id: 'demo',
  state: () => Promise.resolve('ready'),
  async ask<T>({ system, input, signal }: AskOptions): Promise<T> {
    await wait(system === CHECK_SYSTEM ? 900 : 4200, signal);
    const found = JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(input)![1]!) as { lines?: Row[]; line?: string; wish?: string; items?: { id: string }[] } & Partial<Row>;
    if (system === CHECK_SYSTEM) return { items: found.items!.map((i) => ({ id: i.id, ok: true, claim: '' })) } as T;
    if (system === SETUP_SYSTEM) return { lines: found.lines!.map((l) => ({ line: l.line, call: l.first_look, topic: 'none', question: '', options: [] })) } as T;
    const say = (l: Row): string => {
      const said = l.facts.map((f) => f.said).join(' ');
      if (/shift swaps/.test(l.text)) return /\d/.test(said) ? `Built a shift-swap app that ${said.replace(/^(yes|yeah),?\s*/i, '').replace(/ used it.*/, '')} used.` : 'Built an app for shift swaps.';
      if (/sensor data/.test(l.text) && system !== TAILOR_SYSTEM) return said ? 'Wrote Python scripts that clean the robot’s sensor data.' : l.text;
      if (/robot that finds/.test(l.text) && system === TAILOR_SYSTEM) return 'Built a C++ and ROS 2 robot that finds its way out of a maze in under 2 minutes.';
      if (/23 bugs/.test(l.text) && system === TAILOR_SYSTEM) return 'Fixed 23 bugs in the online menu, most found by reading user emails.';
      if (system !== TAILOR_SYSTEM && /nightly build/.test(l.text)) return said ? `Cut the nightly build with caching, ${said.replace(/\.$/, '')}.` : 'Sped up the nightly build for the whole team with caching.';
      if (system !== TAILOR_SYSTEM && /sensor data/.test(l.text)) return 'Wrote Python scripts that clean the robot’s sensor data.';
      if (system !== TAILOR_SYSTEM && /design of various screens/.test(l.text)) return 'Designed screens and ran user tests with hikers.';
      if (system === TAILOR_SYSTEM && /retry queue/.test(l.text)) return 'Wrote a Go retry queue that recovered 1,200 failed label prints in its first month.';
      return l.text;
    };
    const rows = found.lines ?? [found as Row];
    return { lines: rows.map((l) => ({ line: l.line, action: 'rewrite', words: say(l), safer: say(l), facts: [l.line, ...l.facts.map((f) => f.id), 'wish'], reason: /robot that/.test(l.text) ? 'surface' : 'trim', for: 'C++ or ROS 2' })) } as T;
  },
};
