// Passes the hourly poll's Workday requests through Cloudflare.
//
// Workday's boards sit behind Cloudflare, and they show GitHub's addresses a bot
// check on nearly every board, so the hourly run can't read them itself. This
// Worker makes the same requests from Cloudflare's network instead. Nothing is
// disguised: each request still says it is Nightjar (the poll's own User-Agent),
// Cloudflare marks it as coming from a Worker, and a board that checks it anyway
// gets its check passed straight back, so the poll leaves that board alone.
//
// It only takes Workday's public job API (/wday/cxs/ on a myworkdayjobs.com
// host), only GET and POST, and only with the key the poll holds.

const WORKDAY_HOST = /^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/i;
const MAX_BODY_BYTES = 64 * 1024;
const USER_AGENT = 'nightjar/0.1 (+https://github.com/skptre/nightjar)';
// Request headers worth passing on; everything else (cookies, the key) stays here.
const SEND = ['accept', 'content-type', 'if-none-match', 'if-modified-since'];
// Response headers the poll reads.
const RETURN = ['content-type', 'cf-mitigated', 'retry-after', 'location', 'etag', 'last-modified'];

const refuse = (status, why) => new Response(why, { status, headers: { 'content-type': 'text/plain', 'x-relay-refused': '1' } });

/** The Workday address a request asks for, or why it can't be relayed. */
export function target(raw) {
  let url;
  try { url = new URL(raw ?? ''); } catch { return { why: 'not an address' }; }
  if (url.protocol !== 'https:') return { why: 'https only' };
  if (url.username || url.password || url.port) return { why: 'plain addresses only' };
  if (!WORKDAY_HOST.test(url.hostname)) return { why: 'Workday job boards only' };
  if (!url.pathname.startsWith('/wday/cxs/')) return { why: 'Workday job API only' };
  return { url };
}

async function sameKey(given, expected) {
  if (!given || !expected) return false;
  const enc = new TextEncoder();
  // Compare fingerprints of equal length, every byte, so timing says nothing about the key.
  const [a, b] = (await Promise.all([given, expected].map((x) => crypto.subtle.digest('SHA-256', enc.encode(x))))).map((d) => new Uint8Array(d));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function relay(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET' && request.method !== 'POST') return refuse(405, 'GET or POST only');
  if (!(await sameKey(request.headers.get('x-relay-key'), env.RELAY_KEY))) return refuse(401, 'wrong key');
  const { url, why } = target(new URL(request.url).searchParams.get('u'));
  if (!url) return refuse(400, why);

  const headers = new Headers({ 'user-agent': USER_AGENT });
  for (const name of SEND) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let body;
  if (request.method === 'POST') {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return refuse(413, 'request too large');
  }
  // Redirects come back to the poll, which sends the next request through here too,
  // so a redirect can never lead this Worker off Workday.
  const upstream = await fetchImpl(url.href, { method: request.method, headers, body, redirect: 'manual' });
  const out = new Headers();
  for (const name of RETURN) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export default {
  async fetch(request, env) {
    if (!env.RELAY_KEY) return refuse(503, 'RELAY_KEY secret is not set');
    try {
      return await relay(request, env);
    } catch (error) {
      return refuse(502, `Workday could not be reached: ${String(error)}`);
    }
  },
};
