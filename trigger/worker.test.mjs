// Run with: node --test trigger/worker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { dispatchPoll } from './worker.js';

const env = { GITHUB_REPO: 'skptre/nightjar', WORKFLOW: 'poll.yml', GITHUB_REF: 'main', GITHUB_TOKEN: 'test-token' };

test('asks GitHub to run poll.yml on main', async () => {
  const calls = [];
  await dispatchPoll(env, async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/skptre/nightjar/actions/workflows/poll.yml/dispatches');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(calls[0].init.body), { ref: 'main' });
});

test('fails loudly when GitHub refuses, so Cloudflare logs show it', async () => {
  await assert.rejects(
    dispatchPoll(env, async () => new Response('Bad credentials', { status: 401 })),
    /HTTP 401 Bad credentials/,
  );
});

test('refuses to run without the token secret', async () => {
  await assert.rejects(worker.scheduled({}, { ...env, GITHUB_TOKEN: '' }, { waitUntil() {} }), /GITHUB_TOKEN/);
});
