import { expect, it } from 'vitest';
import type { ResumeDocument } from '@/studio/document';
import type { Ask } from '@/studio/job';
import type { ResumeLine } from '@/studio/reader';
import type { Answer } from '@/studio/store';
import { listEdits } from './Tailor';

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
