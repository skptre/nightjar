// Run with: node --test relay/worker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { relay, target } from './worker.js';

const env = { RELAY_KEY: 'secret-key' };
const board = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/jobs';
const ask = (u, init = {}) => new Request(`https://relay.example/?u=${encodeURIComponent(u)}`, { ...init, headers: { 'x-relay-key': 'secret-key', ...(init.headers ?? {}) } });

function fakeWorkday(response = Response.json({ total: 1, jobPostings: [] })) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, init }); return response; } };
}

test('only Workday job API addresses', () => {
  assert.ok(target(board).url);
  assert.ok(target('https://acme.wd103.myworkdayjobs.com/wday/cxs/acme/x/job/a/b_R1').url);
  assert.equal(target('http://acme.wd5.myworkdayjobs.com/wday/cxs/x').why, 'https only');
  assert.equal(target('https://evil.com/wday/cxs/x').why, 'Workday job boards only');
  assert.equal(target('https://acme.wd5.myworkdayjobs.com.evil.com/wday/cxs/x').why, 'Workday job boards only');
  assert.equal(target('https://acme.wd5.myworkdayjobs.com/Careers/job/x').why, 'Workday job API only');
  assert.equal(target('https://user:pw@acme.wd5.myworkdayjobs.com/wday/cxs/x').why, 'plain addresses only');
  assert.equal(target('https://acme.wd5.myworkdayjobs.com:8443/wday/cxs/x').why, 'plain addresses only');
  assert.equal(target('').why, 'not an address');
});

test('refuses without the right key', async () => {
  const { calls, fetchImpl } = fakeWorkday();
  for (const key of [undefined, '', 'wrong', 'secret-key2']) {
    const r = await relay(new Request(`https://relay.example/?u=${encodeURIComponent(board)}`, { headers: key === undefined ? {} : { 'x-relay-key': key } }), env, fetchImpl);
    assert.equal(r.status, 401);
  }
  assert.equal(calls.length, 0);
});

test('refuses other methods and big bodies', async () => {
  const { calls, fetchImpl } = fakeWorkday();
  assert.equal((await relay(ask(board, { method: 'PUT', body: '{}' }), env, fetchImpl)).status, 405);
  assert.equal((await relay(ask(board, { method: 'POST', body: 'x'.repeat(70 * 1024) }), env, fetchImpl)).status, 413);
  assert.equal(calls.length, 0);
});

test('passes a search on as Nightjar, without the key or cookies', async () => {
  const { calls, fetchImpl } = fakeWorkday();
  const body = JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: 'intern' });
  const r = await relay(ask(board, { method: 'POST', body, headers: { 'content-type': 'application/json', accept: 'application/json', cookie: 'a=b' } }), env, fetchImpl);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { total: 1, jobPostings: [] });
  assert.equal(calls[0].url, board);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(new TextDecoder().decode(calls[0].init.body), body);
  const sent = calls[0].init.headers;
  assert.match(sent.get('user-agent'), /^nightjar\//);
  assert.equal(sent.get('content-type'), 'application/json');
  assert.equal(sent.get('x-relay-key'), null);
  assert.equal(sent.get('cookie'), null);
});

test('hands back a bot check untouched, so the poll leaves that board alone', async () => {
  const check = new Response('<html>Just a moment</html>', { status: 429, headers: { 'cf-mitigated': 'challenge', 'content-type': 'text/html', 'set-cookie': 'x=y' } });
  const r = await relay(ask(board), env, fakeWorkday(check).fetchImpl);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('cf-mitigated'), 'challenge');
  assert.equal(r.headers.get('set-cookie'), null);
});

test('hands back redirects rather than following them', async () => {
  const moved = new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
  const r = await relay(ask(board), env, fakeWorkday(moved).fetchImpl);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://elsewhere.example/');
});

test('without its key set it refuses everything', async () => {
  const r = await worker.fetch(ask(board), {});
  assert.equal(r.status, 503);
});
