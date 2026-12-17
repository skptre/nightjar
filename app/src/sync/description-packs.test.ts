import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { DescriptionPackCache, descriptionReference } from './description-packs';
import { fillDescriptions } from './description-fill';
import { computeSha256, upsertPostings, type FeedPosting } from './feed-sync';

async function pack(documents: Record<string, string>): Promise<{ text: string; path: string; sha: string }> {
  const text = JSON.stringify({ version: 1, documents }) + '\n';
  const sha = await computeSha256(text);
  const bucket = Object.keys(documents)[0]!.slice(0, 2);
  return { text, path: `details/${bucket}-${sha}.json`, sha };
}

describe('DescriptionPackCache', () => {
  it('returns a verified document and fetches each pack once', async () => {
    const doc = 'Build flight software.';
    const docSha = await computeSha256(doc);
    const p = await pack({ [docSha]: doc });
    const fetchText = vi.fn(async () => p.text);
    const cache = new DescriptionPackCache(fetchText);
    const ref = descriptionReference(docSha, { [docSha.slice(0, 2)]: p.path })!;
    expect(await cache.get(ref)).toBe(doc);
    expect(await cache.get(ref)).toBe(doc);
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it('rejects a pack whose bytes do not match its name', async () => {
    const docSha = await computeSha256('x');
    const p = await pack({ [docSha]: 'x' });
    const cache = new DescriptionPackCache(async () => p.text.replace('x', 'y'));
    await expect(cache.get({ sha256: docSha, pack: p.path, pack_sha256: p.sha })).rejects.toThrow(/pack hash/);
  });

  it('rejects a document that does not match its hash', async () => {
    const docSha = await computeSha256('real');
    const p = await pack({ [docSha]: 'forged' });
    const cache = new DescriptionPackCache(async () => p.text);
    await expect(cache.get({ sha256: docSha, pack: p.path, pack_sha256: p.sha })).rejects.toThrow(/document hash/);
  });

  it('only resolves references from the published index layout', () => {
    const sha = 'ab'.padEnd(64, '0');
    expect(descriptionReference(sha, {})).toBeNull();
    expect(descriptionReference(sha, { ab: '../secret.json' })).toBeNull();
    expect(descriptionReference(sha, { ab: `details/ab-${'1'.repeat(64)}.json` }))
      .toEqual({ sha256: sha, pack: `details/ab-${'1'.repeat(64)}.json`, pack_sha256: '1'.repeat(64) });
  });
});

describe('fillDescriptions', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  async function setup(docs: Record<string, string>, postedAt: Record<string, string>) {
    const db = await NightjarDB.createInMemory();
    const shas: Record<string, string> = {};
    for (const [id, text] of Object.entries(docs)) shas[id] = await computeSha256(text);
    // One pack per bucket, like the publisher.
    const buckets: Record<string, Record<string, string>> = {};
    for (const [id, sha] of Object.entries(shas)) (buckets[sha.slice(0, 2)] ??= {})[sha] = docs[id]!;
    const files = new Map<string, string>();
    const packs: Record<string, string> = {};
    for (const [bucket, documents] of Object.entries(buckets)) {
      const p = await pack(documents);
      files.set(p.path, p.text);
      packs[bucket] = p.path;
    }
    const indexText = JSON.stringify({ format: 1, packs }) + '\n';
    const indexSha = await computeSha256(indexText);
    files.set(`details/index-${indexSha}.json`, indexText);
    localStorage.setItem('nightjar_feed_details', JSON.stringify({ path: `details/index-${indexSha}.json`, sha256: indexSha }));
    const postings: Record<string, FeedPosting> = {};
    for (const id of Object.keys(docs)) {
      postings[id] = { id, company: 'Co', company_slug: 'co', title: id, location: '', locations: [], url: '',
        source: 'greenhouse', source_job_id: id, ats: 'greenhouse', posted_at: postedAt[id] ?? null,
        first_seen_at: '2026-12-01', closed_at: null, description_sha256: shas[id]! };
    }
    await upsertPostings(db, { updated_at: '', version: 1, count: 0, postings });
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.replace(/^\/site\//, '');
      requests.push(path);
      const text = files.get(path);
      return text === undefined ? new Response('', { status: 404 }) : new Response(text);
    }));
    return { db, files, requests };
  }

  it('fills descriptions newest first, a round at a time', async () => {
    const { db } = await setup({ old: 'Old job.', mid: 'Middle job.', new: 'New job.' },
      { old: '2026-11-01', mid: '2026-11-15', new: '2026-12-01' });
    try {
      expect(await fillDescriptions(db, { baseUrl: '/site', limit: 2 })).toEqual({ filled: 2, failed: 0, remaining: 1 });
      const filled = await db.query<{ id: string }>('SELECT id FROM postings_cache WHERE description IS NOT NULL ORDER BY id');
      expect(filled.map((r) => r.id)).toEqual(['mid', 'new']);
      expect(await fillDescriptions(db, { baseUrl: '/site' })).toEqual({ filled: 1, failed: 0, remaining: 0 });
      expect(await db.queryOne("SELECT description FROM postings_cache WHERE id = 'old'")).toEqual({ description: 'Old job.' });
    } finally { await db.close(); }
  });

  it('records a failure and retries it only after an hour', async () => {
    const { db, files } = await setup({ a: 'Job A.' }, {});
    for (const path of [...files.keys()]) if (!path.includes('index-')) files.delete(path);
    try {
      const now = new Date('2026-12-16T12:00:00Z');
      expect(await fillDescriptions(db, { baseUrl: '/site', now })).toEqual({ filled: 0, failed: 1, remaining: 0 });
      expect((await db.queryOne<{ description_error: string }>('SELECT description_error FROM postings_cache'))!
        .description_error).toMatch(/HTTP 404/);
      const later = new Date('2026-12-16T13:01:00Z');
      expect((await fillDescriptions(db, { baseUrl: '/site', now: later })).failed).toBe(1);
    } finally { await db.close(); }
  });

  it('does nothing before the first sync has recorded a details index', async () => {
    const db = await NightjarDB.createInMemory();
    try {
      expect(await fillDescriptions(db, { baseUrl: '/site' })).toEqual({ filled: 0, failed: 0, remaining: 0 });
    } finally { await db.close(); }
  });
});
