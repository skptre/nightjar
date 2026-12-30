import { beforeEach, expect, it, vi } from 'vitest';
import { callsSince, listCalls, noteCall, tokensOf, type Call } from './calls';

const call = (at: string): Call => ({ at, kind: 'write', ok: true, read: 10, wrote: 5, ms: 1 });
beforeEach(() => localStorage.clear());
it('counts calls and never breaks on what it finds', () => {
  localStorage.setItem('nightjar_claude_calls', '{broken'); expect(listCalls()).toEqual([]);
  noteCall(call('2026-12-20T00:00:00Z')); noteCall(call('2026-12-27T00:00:00Z'));
  expect(callsSince(listCalls(), new Date('2026-12-25'))).toBe(1);
  for (let i = 0; i < 510; i++) noteCall(call('2026-12-27T00:00:00Z')); expect(listCalls()).toHaveLength(500);
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); }); expect(() => noteCall(call('x'))).not.toThrow(); full.mockRestore();
});
it('reads the tokens Claude Code reports', () => {
  expect(tokensOf(JSON.stringify([{ type: 'x' }, { usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 40 } }]))).toEqual({ read: 125, wrote: 40 });
  expect(tokensOf('oops')).toEqual({ read: 0, wrote: 0 });
});
