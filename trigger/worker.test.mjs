// Run with: node --test trigger/worker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { dispatchPoll, trigger } from './worker.js';

const env = { GITHUB_REPO: 'skptre/nightjar', WORKFLOW: 'poll.yml', GITHUB_REF: 'main', GITHUB_TOKEN: 'test-token' };
const base = 'https://api.github.com/repos/skptre/nightjar/actions/workflows/poll.yml';

function fakeGitHub(statuses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/runs')) {
      return Response.json({ workflow_runs: statuses.map((status) => ({ status })) });
    }
    return new Response(null, { status: 204 });
  };
  return { calls, fetchImpl };
}

test('asks GitHub to run poll.yml on main', async () => {
  const calls = [];
  await dispatchPoll(env, async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${base}/dispatches`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(calls[0].init.body), { ref: 'main' });
});

test('starts a poll when none is running', async () => {
  const { calls, fetchImpl } = fakeGitHub(['completed', 'completed']);
  assert.equal(await trigger(env, fetchImpl), 'dispatched');
  assert.deepEqual(calls.map((c) => c.url), [`${base}/runs?per_page=5`, `${base}/dispatches`]);
});

test('starts nothing while a poll is running or waiting', async () => {
  for (const status of ['in_progress', 'queued', 'pending']) {
    const { calls, fetchImpl } = fakeGitHub([status, 'completed']);
    assert.equal(await trigger(env, fetchImpl), 'skipped');
    assert.equal(calls.length, 1);
  }
});

test('fails loudly when GitHub refuses, so Cloudflare logs show it', async () => {
  await assert.rejects(
    dispatchPoll(env, async () => new Response('Bad credentials', { status: 401 })),
    /HTTP 401 Bad credentials/,
  );
  await assert.rejects(
    trigger(env, async () => new Response('Bad credentials', { status: 401 })),
    /HTTP 401 Bad credentials/,
  );
});

test('refuses to run without the token secret', async () => {
  await assert.rejects(worker.scheduled({}, { ...env, GITHUB_TOKEN: '' }, { waitUntil() {} }), /GITHUB_TOKEN/);
});
