/** Stands in for Claude while working on the screens in a browser. Never part of a build. */
import type { AskOptions, Engine } from '../engine';
import { CHECK_SYSTEM, FIT_SYSTEM, FITTING_SYSTEM, REWRITE_SYSTEM, LETTER_CHECK_SYSTEM, LETTER_SYSTEM, MORE_SYSTEM, NEW_SYSTEM, SETUP_SYSTEM, TAILOR_SYSTEM, WEIGH_SYSTEM } from '../prompts';

const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((done, stop) => { const t = setTimeout(done, ms); signal?.addEventListener('abort', () => { clearTimeout(t); stop(new Error('stopped')); }); });
interface Row { line: string; text: string; work?: boolean; first_look?: string; facts: { id: string; said: string }[] }
export const demoEngine: Engine = {
  id: 'demo',
  state: () => Promise.resolve('ready'),
  async ask<T>({ system, input, signal }: AskOptions): Promise<T> {
    await wait(system === CHECK_SYSTEM ? 900 : 4200, signal);
    const found = JSON.parse(/<data>\n([\s\S]*)\n<\/data>/.exec(input)![1]!) as { lines?: Row[]; line?: string; wish?: string; items?: { id: string }[] } & Partial<Row>;
    if (system === LETTER_CHECK_SYSTEM) return { items: (found as { sentences?: { id: string }[] }).sentences!.map((x) => ({ id: x.id, claim: '', ok: true })) } as T;
    if (system === LETTER_SYSTEM) {
      const l = found as unknown as { job: { title: string }; reason: string; hardest_part: string };
      return { paragraphs: [{ part: 'open', text: `At Harborline Logistics I wrote the Go queue that retries failed label prints, and I would like to do that kind of work as your ${l.job.title}.` }, { part: 'story', text: `The warehouse printers dropped labels and nobody knew until a box went out without one. I wrote a retry queue in Go that recovered 1,200 failed prints in its first month. ${l.hardest_part}` }, { part: 'why', text: l.reason }] } as T;
    }
    if (system === CHECK_SYSTEM) return { items: found.items!.map((i) => ({ id: i.id, ok: true, claim: '', better: true })) } as T;
    if (system === WEIGH_SYSTEM) { const w = found as unknown as { needs: { id: string }[]; jobs: { true: { id: string; text: string }[]; bullets: { id: string; text: string }[] }[] }; return { needs: w.needs.map((x) => ({ id: x.id, worth: 2 })), true: w.jobs.flatMap((j) => j.true.map((t) => ({ id: t.id, worth: 2 }))), bullets: w.jobs.flatMap((j) => j.bullets.map((b) => ({ id: b.id, ok: true, claim: '', tells: j.true.filter((t) => b.text.replace(/\W/g, '').includes(t.text.replace(/\W/g, ''))).map((t) => t.id), hints: [], shows: [] }))) } as T; }
    type Jobs = { jobs: { id: string; at_most: number; true: { id: string; text: string; strong?: boolean }[]; bullets: { id: string; text: string }[]; new?: { id: string; text: string }[] }[]; stories?: { id: string; said: string }[] };
    // Rewrites saved from a real run, by what the line said before, to go through one again without Claude.
    const replay = JSON.parse(localStorage.getItem('nightjar_studio_replay') ?? 'null') as Record<string, string[]> | null;
    if (system === REWRITE_SYSTEM) { const r = found as unknown as { jobs: { bullets: { id: string; text: string; told?: string[] }[] }[] }; return { more: [], lines: r.jobs.flatMap((j) => j.bullets.map((b) => ({ id: b.id, used: [], text: replay ? replay[b.text]?.[0] ?? b.text : `${b.text.replace(/^Made an app/, 'Built an app').replace(/\.$/, '')}${b.told ? `, ${b.told.join(', ').replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())}` : ''}` }))) } as T; }
    if (system === FITTING_SYSTEM) { const w = found as unknown as Jobs; return { fit: w.jobs.flatMap((j) => j.bullets.map((b) => ({ id: b.id, worth: /C\+\+|ROS|Python/.test(b.text) ? 3 : 1 }))), reword: [], stories: [], add: w.jobs.flatMap((j) => (j.new ?? []).map((t) => ({ job: j.id, words: t.text.replace(/^Used (.+?) here: (.+)$/, (_, k: string, x: string) => `${x[0]!.toUpperCase()}${x.slice(1)} with ${k}`), safer: '', from: [t.id] }))) } as T; }
    // Every true thing in its own words, which is enough to see the page change.
    if (system.startsWith('You are a helpful resume assistant')) return { jobs: (found as unknown as { jobs: { id: string; at_most: number; true: { id: string; text: string }[] }[] }).jobs.map((j) => ({ job: j.id, bullets: j.true.filter((t) => t.text.split(' ').length > 4).slice(0, j.at_most).map((t) => ({ words: t.text.replace(/:\s+/, ', '), from: [t.id] })) })) } as T;
    if (system === NEW_SYSTEM) return { entries: [] } as T;
    if (system === MORE_SYSTEM) return { bullets: (found as { resume?: { bullets: { id: string }[]; said: { id: string; text: string }[]; left: string[] }[] }).resume!.flatMap((e) => { const from = e.said.find((f) => f.text.includes(e.left[0]!)); return from ? [{ line: e.bullets.at(-1)!.id, worth: 3, words: e.left[0]!.replace(/:\s+/, ', '), safer: '', facts: [from.id] }] : []; }) } as T;
    if (system === FIT_SYSTEM) return { cards: found.lines!.filter((l) => /maze|sensor data/.test(l.text)).map((l) => ({ line: l.line, need: 'testing', hint: 'how you checked it, what went wrong', picks: ['Ran the same test after every change', 'Found a fault before a demo', 'Wrote down each test and its result', 'Chose a sensor after comparing a few'].map((text) => ({ text, more: /fault/.test(text) ? 'what was wrong?' : '' })) })) } as T;
    if (system === SETUP_SYSTEM) return { lines: found.lines!.map((l) => ({ line: l.line, call: l.first_look, topic: 'own', question: '', hint: 'who used it, what changed', picks: ['Fixed something that kept breaking', 'Wrote the steps down for others', 'Had people use it', 'Tested it before handing it over', 'Did it without being checked'].map((text) => ({ text, more: /people/.test(text) ? 'about how many?' : /Fixed/.test(text) ? 'what was wrong?' : '' })) })) } as T;
    const say = (l: Row): string => {
      const said = l.facts.map((f) => f.said).join(' ');
      if (/shift swaps/.test(l.text)) return /\d/.test(said) ? `Built a shift-swap app that ${/(about |over |around )?\d[\d,]*/i.exec(said)![0]} people used.` : 'Built an app for shift swaps.';
      if (/sensor data/.test(l.text) && system !== TAILOR_SYSTEM) return said ? 'Wrote Python scripts that clean the robot’s sensor data.' : l.text;
      if (/robot that finds/.test(l.text) && system === TAILOR_SYSTEM) return 'Built a C++ and ROS 2 robot that finds its way out of a maze in under 2 minutes.';
      if (/23 bugs/.test(l.text) && system === TAILOR_SYSTEM) return 'Fixed 23 bugs in the online menu, most found by reading user emails.';
      if (system !== TAILOR_SYSTEM && /nightly build/.test(l.text)) return said ? `Cut the nightly build with caching, ${said.replace(/\.$/, '')}.` : 'Sped up the nightly build for the whole team with caching.';
      if (system !== TAILOR_SYSTEM && /sensor data/.test(l.text)) return 'Wrote Python scripts that clean the robot’s sensor data.';
      if (system !== TAILOR_SYSTEM && /design of various screens/.test(l.text)) return 'Designed screens and ran user tests with hikers.';
      if (system === TAILOR_SYSTEM && /retry queue/.test(l.text)) return 'Wrote a Go retry queue that recovered 1,200 failed label prints in its first month.';
      return l.text;
    };
    const jobs = (found as { jobs?: { lines: Row[]; facts: { id: string; about: string; said: string }[] }[] }).jobs;
    const rows = found.lines ?? jobs?.flatMap((j) => j.lines.map((l) => ({ ...l, facts: j.facts.filter((f) => f.about === l.line) }))) ?? [found as Row];
    return { lines: rows.map((l) => ({ line: l.line, action: 'rewrite', words: say(l), safer: say(l), gap: /shift swaps/.test(l.text) && l.facts.length < 3 ? 'how many work there, whether they still use it' : '', facts: [l.line, ...l.facts.map((f) => f.id), 'wish'], reason: /robot that/.test(l.text) ? 'surface' : 'trim', for: 'C++ or ROS 2' })) } as T;
  },
};
