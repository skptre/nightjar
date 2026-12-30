import { expect, it } from 'vitest';
import type { ResumeDocument } from '@/studio/document';
import type { Ask } from '@/studio/job';
import type { ResumeLine } from '@/studio/reader';
import type { Answer } from '@/studio/store';
import { examsPassed, listEdits } from '@/studio/lists';

const line = { id: 't', kind: 'list', section: 'skills', text: 'Tools: Git, Linux, React', words: [], room: { min: 1, max: 90 } } as unknown as ResumeLine;
const asks = ['Docker', 'Linux'].map((name) => ({ names: [name], need: 'required', from: '', met: name === 'Linux', lines: [] })) as Ask[];
const said = (stance: Answer['stance']): Answer => ({ id: 'a1', about: 'Docker', topic: 'skill', question: '', answer: '', stance }) as Answer;
const doc = (room: number): Pick<ResumeDocument, 'resume' | 'fits'> => ({ resume: { lines: [line] }, fits: async (_: string, w: string) => w.length <= room ? true : 'length' }) as unknown as Pick<ResumeDocument, 'resume' | 'fits'>;

it('adds a skill only when they said yes to it', async () => {
  expect((await listEdits(doc(90), new Map(), asks, [said('have')]))[0]).toMatchObject({ after: 'Tools: Docker, Linux, Git, React', reason: 'added', for: 'Docker', facts: ['a1'] });
  for (const no of ['not', 'skip'] as const) expect((await listEdits(doc(90), new Map(), asks, [said(no)]))[0]).toMatchObject({ after: 'Tools: Linux, Git, React', reason: 'order' });
});
it('still puts the right skills first when there is no room for another', async () => {
  expect((await listEdits(doc(24), new Map(), asks, [said('have')]))[0]).toMatchObject({ after: 'Tools: Linux, Git, React', reason: 'order' });
});

it('lists a skill the job names and a bullet already shows, with that bullet as the source', async () => {
  const bullet = (text: string): ResumeLine => ({ id: 'b', kind: 'bullet', section: 'experience', text }) as unknown as ResumeLine;
  const want = [{ names: ['FEA'], need: 'required', from: '', met: true, lines: ['b'] }] as Ask[];
  const made = async (text: string, list = 'CAD: SolidWorks, Ansys', now = new Map<string, string>()): Promise<Awaited<ReturnType<typeof listEdits>>> => {
    const lines = [bullet(text), { ...line, text: list }];
    return listEdits({ resume: { lines }, fits: async () => true } as unknown as Pick<ResumeDocument, 'resume' | 'fits'>, now, want, []);
  };
  expect((await made('Ran FEA in Ansys on suspension arms.'))[0]).toMatchObject({ after: 'CAD: Ansys (FEA), SolidWorks', reason: 'added', for: 'FEA', facts: ['b'] });
  expect((await made('Ran FEA on suspension arms.'))[0]?.after).toBe('CAD: FEA, SolidWorks, Ansys');
  // Watching isn't having, a listed one isn't added twice, and a line reworded without it no longer shows it.
  expect(await made('Helped a student run FEA.')).toEqual([]);
  expect(await made('Ran FEA on suspension arms.', 'Analysis: FEA, Ansys')).toEqual([]);
  expect(await made('Ran FEA on suspension arms.', undefined, new Map([['b', 'Designed suspension arms.']]))).toEqual([]);
});

it('puts a skill on the row it belongs on, and never lists a thing worked on', async () => {
  const lines = [{ id: 'b', kind: 'bullet', section: 'experience', text: 'Prototype a CubeSat motor drive using an STM32.' }, { ...line, id: 'h', text: 'Hardware: LTspice, thermocouples, oscilloscopes' }, { ...line, id: 's', text: 'Software: MATLAB, LabVIEW, C' }] as unknown as ResumeLine[];
  const want = ['CubeSat', 'STM32'].map((n) => ({ names: [n], need: 'required', from: '', met: true, lines: ['b'] })) as Ask[];
  const out = await listEdits({ resume: { lines }, fits: async () => true } as unknown as Pick<ResumeDocument, 'resume' | 'fits'>, new Map(), want, []);
  expect(out.map((e) => [e.line, e.after])).toEqual([['h', 'Hardware: STM32, LTspice, thermocouples, oscilloscopes']]);
});

it('finds the proof wherever the line has moved to', async () => {
  const lines = [{ id: 'a', kind: 'bullet', section: 'experience', text: 'Help students debug circuits with oscilloscopes.' }, { id: 'b', kind: 'bullet', section: 'experience', text: 'Repaired 30 power supplies.' }, { ...line, id: 'h', text: 'Hardware: Arduino, soldering' }] as unknown as ResumeLine[];
  const want = [{ names: ['oscilloscopes'], need: 'required', from: '', met: true, lines: ['a'] }] as Ask[];
  const moved = new Map([['a', 'Repaired 30 power supplies.'], ['b', 'Help students debug circuits with oscilloscopes.']]);
  const out = await listEdits({ resume: { lines }, fits: async () => true } as unknown as Pick<ResumeDocument, 'resume' | 'fits'>, moved, want, []);
  expect(out[0]).toMatchObject({ after: 'Hardware: oscilloscopes, Arduino, soldering', facts: ['b'] });
});

it('puts an exam they passed on the page, and never one they only plan to take', () => {
  const said = (text: string) => examsPassed([{ id: 'a', text, source: 'answer' }], 'Skills: Excel').map((e) => e.name);
  expect(said('monitor holdings, passed the SIE in October')).toEqual(['SIE']);
  expect(said('studying for the SIE')).toEqual([]);
  expect(said('haven’t passed the SIE yet')).toEqual([]);
  expect(examsPassed([{ id: 'a', text: 'passed the SIE', source: 'answer' }], 'Passed the SIE')).toEqual([]);
});
