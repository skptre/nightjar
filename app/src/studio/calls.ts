/** Every time Nightjar uses someone's Claude plan, and how much it took. Counts only: nothing that was sent or said. */
export type CallKind = 'write' | 'check' | 'tailor' | 'line' | 'letter' | 'other';
export interface Call { at: string; kind: CallKind; ok: boolean; /** Tokens read and written, when Claude Code says. */ read: number; wrote: number; ms: number }

const KEY = 'nightjar_claude_calls', KEPT = 500;
export function listCalls(): Call[] {
  try { const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(all) ? all.filter((c): c is Call => typeof c === 'object' && c !== null && typeof (c as Call).at === 'string') : []; } catch { return []; }
}
export function noteCall(call: Call): void {
  // Losing count must never lose the answer.
  try { localStorage.setItem(KEY, JSON.stringify([...listCalls(), call].slice(-KEPT))); } catch { /* storage is full or off */ }
}
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** What `claude -p --output-format json` says it used. */
export function tokensOf(out: string): { read: number; wrote: number } {
  try {
    const parsed: unknown = JSON.parse(out), last = (Array.isArray(parsed) ? parsed.at(-1) : parsed) as { usage?: Record<string, unknown> } | undefined, u = last?.usage ?? {};
    return { read: count(u['input_tokens']) + count(u['cache_creation_input_tokens']) + count(u['cache_read_input_tokens']), wrote: count(u['output_tokens']) };
  } catch { return { read: 0, wrote: 0 }; }
}
export const callsSince = (calls: readonly Call[], since: Date): number => calls.filter((c) => new Date(c.at) >= since).length;
