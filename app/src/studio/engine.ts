/** The part that writes. Text goes in, a fixed shape comes out, so another engine can take its place. */
import { isTauri } from '@/lib/platform';
import { noteCall, tokensOf, type CallKind } from './calls';

export type EngineState = 'ready' | 'missing' | 'signed-out' | 'key' | 'unavailable';
export type EngineErrorKind = 'missing' | 'signed-out' | 'limit' | 'offline' | 'timeout' | 'stopped' | 'reply' | 'unknown';
export class EngineError extends Error { constructor(readonly kind: EngineErrorKind, detail = '') { super(detail || kind); } }
export const ENGINE_ERRORS: Record<EngineErrorKind, string> = {
  missing: 'Claude Code isn’t installed on this computer yet.',
  'signed-out': 'Claude Code is signed out. Sign in again, then retry.',
  limit: 'Your Claude plan has hit its limit for now. Everything so far is saved.',
  offline: 'Couldn’t reach Claude. Check your connection, then retry.',
  timeout: 'Claude took too long. Nothing was changed.',
  stopped: 'Stopped. Nothing was changed.',
  reply: 'Claude’s answer couldn’t be used. Nothing was changed.',
  unknown: 'Something went wrong with Claude Code. Nothing was changed.',
};

export interface AskOptions { system: string; input: string; schema: object; /** More thought for judging than for sorting. */ effort?: 'low' | 'medium' | 'high'; /** What it is for, in the count of calls. */ kind?: CallKind; signal?: AbortSignal | undefined }
export interface Engine {
  id: string;
  state(): Promise<EngineState>;
  ask<T>(options: AskOptions): Promise<T>;
}

/** One place to change after comparing models on the test set. */
export const MODEL = 'sonnet';

interface RawReply { ok: boolean; out: string; err: string }
/** Reads what `claude -p --output-format json` printed. A failed run can still say "success", so the flags are checked first. */
export function readReply<T>(reply: RawReply): T {
  let body: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(reply.out);
    const last: unknown = Array.isArray(parsed) ? parsed.at(-1) : parsed;
    if (last && typeof last === 'object') body = last as Record<string, unknown>;
  } catch { /* explained below */ }
  const said = `${typeof body?.['result'] === 'string' ? body['result'] : body ? '' : reply.out} ${reply.err}`;
  if (!reply.ok || !body || body['is_error'] === true) {
    if (/usage limit|rate.?limit|limit reached|hit your .*limit|\b429\b|quota/i.test(said)) throw new EngineError('limit', said.trim());
    if (/log ?in|logged out|sign ?in|authenticat|unauthori[sz]ed|\b401\b|oauth|credential/i.test(said)) throw new EngineError('signed-out', said.trim());
    if (/network|ENOTFOUND|ECONN|ETIMEDOUT|fetch failed|unable to connect|connection error|offline|\b5\d\d\b|overloaded/i.test(said)) throw new EngineError('offline', said.trim());
    throw new EngineError('unknown', said.trim().slice(0, 400));
  }
  const shaped = body['structured_output'];
  if (!shaped || typeof shaped !== 'object') throw new EngineError('reply', said.trim().slice(0, 400));
  return shaped as T;
}

let count = 0;
export const claudeCode: Engine = {
  id: 'claude-code',
  async state() {
    if (!isTauri()) return 'unavailable';
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const s = await invoke<{ installed: boolean; signed_in: boolean; method: string | null }>('studio_engine_status');
      if (!s.installed) return 'missing';
      if (!s.signed_in || s.method === 'none') return 'signed-out';
      // A key bills by use. Nightjar only ever uses the plan someone already has.
      if (s.method && ['api_key', 'api_key_helper', 'third_party'].includes(s.method)) return 'key';
      return 'ready';
    } catch { return 'missing'; }
  },
  async ask<T>({ system, input, schema, effort = 'medium', kind: job = 'other', signal }: AskOptions): Promise<T> {
    if (!isTauri()) throw new EngineError('missing');
    if (signal?.aborted) throw new EngineError('stopped');
    const { invoke } = await import('@tauri-apps/api/core');
    const id = `ask-${String(Date.now())}-${String(++count)}`;
    const stop = (): void => { void invoke('studio_stop', { id }); };
    signal?.addEventListener('abort', stop, { once: true });
    const began = Date.now(), note = (ok: boolean, out = ''): void => noteCall({ at: new Date(began).toISOString(), kind: job, ok, ...tokensOf(out), ms: Date.now() - began });
    let noted = false;
    try {
      const reply = await invoke<RawReply>('studio_ask', { id, system, input, schema: JSON.stringify(schema), model: MODEL, effort });
      note(reply.ok, reply.out); noted = true;
      if (signal?.aborted) throw new EngineError('stopped');
      return readReply<T>(reply);
    } catch (error) {
      if (error instanceof EngineError) throw error;
      const kind = String(error);
      // One that never started used nothing.
      if (!noted && kind === 'timeout') note(false);
      throw new EngineError(kind === 'missing' ? 'missing' : kind === 'timeout' ? 'timeout' : 'unknown', kind);
    } finally { signal?.removeEventListener('abort', stop); }
  },
};
