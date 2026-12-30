/** Claude Code the way the app calls it, for the scripts that test the Studio. Answers are kept, so a repeat costs nothing. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { tokensOf } from '@/studio/calls';
import { readReply, type AskOptions, type Engine } from '@/studio/engine';

export const RESEARCH = path.resolve('../.claude/research/apply-studio');
const folder = mkdtempSync(path.join(tmpdir(), 'studio-')), kept = path.join(RESEARCH, 'kept');
const HIDDEN = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDECODE$)/;
export const used = { calls: 0, kept: 0, seconds: 0, out: 0, read: 0 };
/** Real calls this run may make. None unless CALLS says so, and every one goes into the ledger. */
const ALLOWED = Number(process.env.CALLS ?? 0), LEDGER = path.join(RESEARCH, 'calls.tsv');
const MOST = Number(process.env.MOST ?? 8);
let busy = 0;
const waiting: (() => void)[] = [];

export function claudeFor(model: string): Engine {
  return {
    id: model,
    state: () => Promise.resolve('ready'),
    async ask<T>({ system, input, schema, effort = 'medium', kind = 'other' }: AskOptions): Promise<T> {
      const file = path.join(kept, `${createHash('sha256').update(JSON.stringify([model, system, input, schema, effort])).digest('hex').slice(0, 24)}.json`);
      if (existsSync(file)) { used.kept++; return JSON.parse(readFileSync(file, 'utf8')) as T; }
      if (busy >= MOST) await new Promise<void>((go) => { waiting.push(go); }); else busy++;
      try {
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !HIDDEN.test(k)));
        env.PATH = `${homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${env.PATH ?? ''}`;
        if (used.calls >= ALLOWED) throw new Error(`Stopped before a real Claude call (${kind}, ${system.slice(0, 60)}): ${String(ALLOWED)} allowed. Set CALLS to allow more.`);
        const began = Date.now(); used.calls++;
        const reply = await new Promise<T>((done, stop) => {
          const run = spawn('claude', ['-p', '--output-format', 'json', '--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config', '--no-session-persistence', '--safe-mode',
            '--model', model, '--effort', effort, '--system-prompt', system, '--json-schema', JSON.stringify(schema)], { cwd: folder, env });
          let out = '', err = '';
          run.stdout.on('data', (d) => { out += String(d); }); run.stderr.on('data', (d) => { err += String(d); });
          run.on('error', stop);
          run.on('close', (code) => {
            used.seconds += (Date.now() - began) / 1000;
            const t = tokensOf(out), took = Math.round((Date.now() - began) / 1000); used.out += t.wrote; used.read += t.read;
            appendFileSync(LEDGER, `${[new Date(began).toISOString(), process.env.STUDIO ?? 'trial', kind, model, effort, code === 0 ? 'ok' : 'failed', t.read, t.wrote, `${String(took)}s`].join('\t')}\n`);
            try { done(readReply<T>({ ok: code === 0, out, err })); } catch (e) { stop(e); }
          });
          run.stdin.end(input);
        });
        mkdirSync(kept, { recursive: true }); writeFileSync(file, JSON.stringify(reply));
        return reply;
      } finally { const next = waiting.shift(); if (next) next(); else busy--; }
    },
  };
}
