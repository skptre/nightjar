// Shared by the release checks: replay a locally published feed site (the output
// of `uv run python -m poller.publish --out <dir>`) through the real app sync.
//
//   NIGHTJAR_RELEASE_DIR   the published site directory (holds manifest.json)
//   NIGHTJAR_SOURCE_FEED   the feed.json it was published from (default ../data/feed.json)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { syncFeed } from '@/sync/feed-sync';
import { fillDescriptions } from '@/sync/description-fill';

export const SITE_BASE = '/candidate';

/** A source description as the publisher serves it (poller/publish.py published_description). */
export function published(text) {
  return text ? text.replaceAll('\uFEFF', '') : text;
}

export function siteRoot() {
  return path.resolve(process.env.NIGHTJAR_RELEASE_DIR);
}

export function sourceFeed() {
  const file = process.env.NIGHTJAR_SOURCE_FEED ?? path.resolve('..', 'data', 'feed.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Serve files under the site root at SITE_BASE; anything else (or outside it) is a 404. */
export function stubSiteFetch(root = siteRoot()) {
  vi.stubGlobal('fetch', vi.fn(async (input) => {
    const url = new URL(String(input), 'https://local.example');
    if (!url.pathname.startsWith(`${SITE_BASE}/`)) return new Response('', { status: 404 });
    const relative = decodeURIComponent(url.pathname.slice(SITE_BASE.length + 1));
    const file = path.resolve(root, relative);
    if (path.relative(root, file).startsWith('..')) return new Response('', { status: 404 });
    try { return new Response(readFileSync(file, 'utf8')); }
    catch { return new Response('', { status: 404 }); }
  }));
}

/** Sync listings, then fill every description, like the app does in the background. */
export async function syncEverything(db) {
  const result = await syncFeed(db, { baseUrl: SITE_BASE });
  if (result.error) return result;
  for (;;) {
    const fill = await fillDescriptions(db, { baseUrl: SITE_BASE, limit: 5000 });
    if (fill.failed) throw new Error(`${fill.failed} descriptions failed to load`);
    if (!fill.remaining) break;
  }
  return result;
}
