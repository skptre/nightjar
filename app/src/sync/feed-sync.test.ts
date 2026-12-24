import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { changesIn, postingChanges } from './posting-changes';
import { NightjarDB } from '@/db/database';
import {
  syncFeed,
  upsertPostings,
  computeSha256,
  deltaChain,
  getLastSyncedAt,
  getFeedBaseUrl,
  getStoredDetailsRef,
  type FeedData,
  type FeedPosting,
  type Manifest,
} from './feed-sync';
import { fireNewPostingNotifications, getNewPostingSummaries } from './notifications';

function makePosting(overrides: Partial<FeedPosting> & { id: string }): FeedPosting {
  return {
    company: 'TestCo',
    company_slug: 'testco',
    title: 'SWE Intern',
    location: 'NYC',
    locations: ['NYC'],
    url: 'https://example.com/jobs/1',
    source: 'greenhouse',
    source_job_id: '12345',
    ats: 'greenhouse',
    posted_at: '2026-08-01T00:00:00Z',
    first_seen_at: '2026-08-01T00:00:00Z',
    last_seen_at: '2026-08-12T00:00:00Z',
    closed_at: null,
    ...overrides,
  };
}

function makeFeed(postings: Record<string, FeedPosting>): FeedData {
  return {
    updated_at: '2026-08-12T00:00:00Z',
    version: 1,
    count: Object.keys(postings).length,
    postings,
  };
}

/** Listing rows as the publisher writes them: no description text, no last_seen_at. */
function listing(overrides: Partial<FeedPosting> & { id: string }): FeedPosting {
  const { last_seen_at: _seen, ...row } = makePosting(overrides);
  return row;
}

interface DeltaSpec { added?: FeedPosting[]; updated?: FeedPosting[]; closed?: string[] }

/** Builds a published site in memory with real content hashes, like poller/publish.py. */
class FakeSite {
  files = new Map<string, string>();
  requests: string[] = [];
  epoch = 'epoch-1';
  version = 0;
  private deltas: Manifest['deltas'] = [];
  private companies: Manifest['companies'];
  details: Manifest['details'] = { path: `details/index-${'0'.repeat(64)}.json`, sha256: '0'.repeat(64) };

  async put(folder: string, data: unknown, prefix = ''): Promise<{ path: string; sha256: string }> {
    const text = JSON.stringify(data) + '\n';
    const sha256 = await computeSha256(text);
    const path = `${folder}/${prefix}${sha256}.json`;
    this.files.set(path, text);
    return { path, sha256 };
  }

  async addDelta(spec: DeltaSpec): Promise<void> {
    const delta = { format: 1, version: this.version + 1, previous: this.version, created_at: 'now',
      added: spec.added ?? [], updated: spec.updated ?? [], closed: spec.closed ?? [] };
    const ref = await this.put('deltas', delta);
    this.deltas.push({ ...ref, version: delta.version, previous: delta.previous,
      added: delta.added.length, updated: delta.updated.length, closed: delta.closed.length });
    this.version = delta.version;
  }

  dropDeltasBefore(version: number): void {
    this.deltas = this.deltas.filter((d) => d.version >= version);
  }

  async setCompanies(companies: Record<string, { name: string; typical_open: string | null }>): Promise<void> {
    this.companies = { ...await this.put('companies', companies), count: Object.keys(companies).length };
  }

  async setDetails(packs: Record<string, string>): Promise<void> {
    this.details = await this.put('details', { format: 1, packs }, 'index-');
  }

  /** Publish the manifest; the snapshot is `rows`, newest first, split by `chunkSize`. */
  async publish(rows: FeedPosting[], chunkSize = 2): Promise<Manifest> {
    if (this.version === 0) this.version = 1;
    const chunks = [];
    for (let i = 0; i < Math.max(rows.length, 1); i += chunkSize) {
      const part = rows.slice(i, i + chunkSize);
      chunks.push({ ...await this.put('snapshot', { rows: part }), count: part.length });
    }
    const manifest: Manifest = { format: 1, epoch: this.epoch, version: this.version, version_at: 'v',
      generated_at: '2026-12-16T12:00:00Z', count: rows.length, snapshot: { version: this.version, chunks },
      deltas: this.deltas, details: this.details, ...(this.companies ? { companies: this.companies } : {}) };
    this.files.set('manifest.json', JSON.stringify(manifest));
    return manifest;
  }

  serve(): void {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url).replace(/^\/site\//, '');
      this.requests.push(path);
      const text = this.files.get(path);
      return text === undefined ? new Response('', { status: 404 }) : new Response(text);
    }));
  }

  fetched(folder: string): string[] {
    return this.requests.filter((p) => p.startsWith(`${folder}/`));
  }
}

async function openIds(db: NightjarDB): Promise<string[]> {
  return (await db.query<{ id: string }>('SELECT id FROM postings_cache WHERE closed_at IS NULL ORDER BY id'))
    .map((r) => r.id);
}

describe('syncFeed: manifest, snapshot, deltas', () => {
  let db: NightjarDB;
  let site: FakeSite;
  const sync = (onProgress?: () => void) => syncFeed(db, { baseUrl: '/site', ...(onProgress ? { onProgress } : {}) });

  beforeEach(async () => {
    db = await NightjarDB.createInMemory();
    localStorage.clear();
    site = new FakeSite();
    site.serve();
  });

  afterEach(async () => {
    await db.close();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('loads a fresh install from the snapshot, reporting progress after each chunk', async () => {
    await site.publish([listing({ id: 'c' }), listing({ id: 'b' }), listing({ id: 'a' })]);
    const progress = vi.fn();
    const result = await sync(progress);
    expect(result.error).toBeUndefined();
    expect(result.mode).toBe('snapshot');
    expect(result.newPostingIds.sort()).toEqual(['a', 'b', 'c']);
    expect(progress).toHaveBeenCalledTimes(2);
    expect(await openIds(db)).toEqual(['a', 'b', 'c']);
    expect(getLastSyncedAt()).not.toBeNull();
    expect(getStoredDetailsRef()).toEqual(site.details);
  });

  it('stops after the manifest when already at the latest version', async () => {
    await site.publish([listing({ id: 'a' })]);
    await sync();
    site.requests = [];
    const result = await sync();
    expect(result).toMatchObject({ skipped: true, mode: 'current' });
    expect(site.requests).toEqual(['manifest.json']);
  });

  it('applies new versions as deltas without downloading the snapshot again', async () => {
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    await sync();
    await site.addDelta({ added: [listing({ id: 'c' })] });
    await site.addDelta({ updated: [listing({ id: 'a', title: 'Data Intern' })], closed: ['b'] });
    await site.publish([listing({ id: 'a', title: 'Data Intern' }), listing({ id: 'c' })]);
    site.requests = [];

    const result = await sync();
    expect(result).toMatchObject({ mode: 'delta', newPostingIds: ['c'], updatedCount: 1, closedCount: 1 });
    expect(site.fetched('snapshot')).toEqual([]);
    expect(site.fetched('deltas')).toHaveLength(2);
    expect(await openIds(db)).toEqual(['a', 'c']);
    const row = await db.queryOne<{ data: string }>("SELECT data FROM postings_cache WHERE id = 'a'");
    expect(JSON.parse(row!.data).title).toBe('Data Intern');
  });

  it('falls back to the snapshot when the deltas no longer reach back far enough', async () => {
    await site.publish([listing({ id: 'a' })]);
    await sync();
    await site.addDelta({ added: [listing({ id: 'b' })] });
    await site.addDelta({ added: [listing({ id: 'c' })] });
    site.dropDeltasBefore(3);
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' }), listing({ id: 'c' })]);

    const result = await sync();
    expect(result.mode).toBe('snapshot');
    expect(await openIds(db)).toEqual(['a', 'b', 'c']);
  });

  it('re-snapshots on a new epoch and closes what the snapshot no longer lists', async () => {
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    await sync();
    site.epoch = 'epoch-2';
    site.version = 0;
    await site.publish([listing({ id: 'a' })]);

    const result = await sync();
    expect(result).toMatchObject({ mode: 'snapshot', closedCount: 1 });
    expect(await openIds(db)).toEqual(['a']);
  });

  it('writes nothing and keeps its version when a file fails its checksum', async () => {
    await site.publish([listing({ id: 'a' })]);
    await sync();
    await site.addDelta({ added: [listing({ id: 'b' })] });
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    const [deltaPath] = [...site.files.keys()].filter((p) => p.startsWith('deltas/'));
    site.files.set(deltaPath!, site.files.get(deltaPath!)!.replace('"b"', '"x"'));

    const result = await sync();
    expect(result.error).toMatch(/Checksum mismatch/);
    expect(await openIds(db)).toEqual(['a']);
    site.requests = [];
    await sync();
    expect(site.fetched('deltas')).toHaveLength(1); // still behind, so it tries again
  });

  it('keeps a stored description until its hash changes', async () => {
    const sha1 = 'a'.repeat(64);
    await site.publish([listing({ id: 'a', description_sha256: sha1 })]);
    await sync();
    await db.run("UPDATE postings_cache SET description = 'Old text', score = 0.9 WHERE id = 'a'");

    await site.addDelta({ updated: [listing({ id: 'a', title: 'Renamed', description_sha256: sha1 })] });
    await site.publish([listing({ id: 'a', title: 'Renamed', description_sha256: sha1 })]);
    await sync();
    let row = await db.queryOne<{ description: string | null; score: number | null }>(
      "SELECT description, score FROM postings_cache WHERE id = 'a'");
    expect(row).toEqual({ description: 'Old text', score: 0.9 });

    await site.addDelta({ updated: [listing({ id: 'a', description_sha256: 'b'.repeat(64) })] });
    await site.publish([listing({ id: 'a', description_sha256: 'b'.repeat(64) })]);
    await sync();
    row = await db.queryOne("SELECT description, score FROM postings_cache WHERE id = 'a'");
    expect(row).toEqual({ description: null, score: null });
  });

  it('keeps saved applications and locally entered jobs when the feed closes them', async () => {
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    await sync();
    await db.run("INSERT INTO applications (posting_id, status, created_at, updated_at) VALUES ('a', 'applied', 'x', 'x')");
    await db.run(`INSERT INTO postings_cache (id, data, synced_at) VALUES ('local-1', '{}', 'x')`);
    await site.addDelta({ closed: ['a', 'b', 'local-1'] });
    await site.publish([]);

    await sync();
    const rows = await db.query<{ id: string; closed_at: string | null }>(
      'SELECT id, closed_at FROM postings_cache ORDER BY id');
    expect(rows.map((r) => [r.id, r.closed_at !== null])).toEqual([['a', true], ['local-1', false]]);
  });

  it('records what a company changed on a tracked posting, once, and nothing for the rest', async () => {
    const pay = (min: number, max: number) => ({ pay: { min, max, unit: 'hour' } });
    const first = { location: 'New York, NY', locations: ['New York, NY'], description_sha256: 'a'.repeat(64), description_version: 1, highlights: pay(30, 35) };
    const second = { ...first, description_sha256: 'b'.repeat(64), title: 'Software Engineer Intern', locations: ['Boston, MA'], location: 'Boston, MA', highlights: pay(40, 45) };
    await site.publish([listing({ id: 'a', ...first }), listing({ id: 'b', ...first })]);
    await sync();
    await db.run("INSERT INTO applications (posting_id, status, created_at, updated_at) VALUES ('a', 'saved', 'x', 'x')");
    await db.run("UPDATE postings_cache SET description = 'Requirements' || char(10) || '- Python experience' || char(10) || '- Two days in the office' WHERE id = 'a'");
    await site.addDelta({ updated: [listing({ id: 'a', ...second }), listing({ id: 'b', ...second })] });
    await site.publish([listing({ id: 'a', ...second }), listing({ id: 'b', ...second })]);
    await sync();
    await db.run("UPDATE postings_cache SET description = 'Requirements' || char(10) || '- Python experience' || char(10) || '- Three days in the office' WHERE id = 'a'");
    const changes = await postingChanges(db, 'a');
    expect(changes.map(({ kind, before, after }) => kind === 'text' ? [kind] : [kind, before, after])).toEqual([
      ['title', 'SWE Intern', 'Software Engineer Intern'], ['place', 'New York, NY', 'Boston, MA'], ['pay', '$30–35/hr', '$40–45/hr'], ['text']]);
    expect(changes.at(-1)!.diff).toEqual({ removed: ['Two days in the office'], added: ['Three days in the office'] });
    expect(await postingChanges(db, 'b')).toEqual([]);

    // Closed, then listed again.
    await site.addDelta({ closed: ['a'] });
    await site.addDelta({ added: [listing({ id: 'a', ...second })] });
    await site.publish([listing({ id: 'a', ...second }), listing({ id: 'b', ...second })]);
    await sync();
    expect((await postingChanges(db, 'a')).map((change) => change.kind)).toEqual(['title', 'place', 'pay', 'text', 'reopened']);
  });

  it('does not blame the company when only our reading of the same posting changed', async () => {
    const before = listing({ id: 'a', description_sha256: 'a'.repeat(64), description_version: 1, location: 'New York, NY', locations: ['New York, NY'] });
    const old = { listing: before, description: 'x', closed: false };
    expect(changesIn(old, { ...before, highlights: { pay: { min: 30, max: 35, unit: 'hour' } } }, 'now')).toEqual([]);
    expect(changesIn(old, { ...before, description_sha256: 'b'.repeat(64), description_version: 2, highlights: { pay: { min: 30, max: 35, unit: 'hour' } } }, 'now')).toEqual([]);
    expect(changesIn(old, { ...before, source: 'simplify', title: 'SWE Internship' }, 'now')).toEqual([]);
    expect(changesIn(old, { ...before, title: 'SWE  Intern ', location: 'New York, New York', locations: ['New York, New York'] }, 'now')).toEqual([]);
  });

  it('re-snapshots when local rows disappeared even though the version matches', async () => {
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    await sync();
    await db.run("DELETE FROM postings_cache WHERE id = 'b'");
    const result = await sync();
    expect(result.mode).toBe('snapshot');
    expect(await openIds(db)).toEqual(['a', 'b']);
  });

  it('stores company names once per published companies file', async () => {
    await site.setCompanies({ testco: { name: 'Test Co', typical_open: 'Aug' } });
    await site.publish([listing({ id: 'a' })]);
    await sync();
    expect(await db.query('SELECT slug, name, typical_open FROM companies_meta'))
      .toEqual([{ slug: 'testco', name: 'Test Co', typical_open: 'Aug' }]);
    site.requests = [];
    await site.addDelta({ added: [listing({ id: 'b' })] });
    await site.publish([listing({ id: 'a' }), listing({ id: 'b' })]);
    await sync();
    expect(site.fetched('companies')).toEqual([]);
  });

  it('reports a missing feed without touching local data', async () => {
    const result = await sync();
    expect(result.error).toMatch(/manifest unavailable \(HTTP 404\)/);
    expect(await openIds(db)).toEqual([]);
  });
});

describe('deltaChain', () => {
  const ref = (version: number) => ({ version, previous: version - 1, path: '', sha256: '', added: 0, updated: 0, closed: 0 });
  const manifest = (version: number, versions: number[]) => ({ version, deltas: versions.map(ref) }) as unknown as Manifest;

  it('returns the contiguous deltas after the local version', () => {
    expect(deltaChain(manifest(5, [2, 3, 4, 5]), 3)!.map((d) => d.version)).toEqual([4, 5]);
  });

  it('returns null when a version is missing', () => {
    expect(deltaChain(manifest(5, [4, 5]), 2)).toBeNull();
  });

  it('returns an empty chain when already current', () => {
    expect(deltaChain(manifest(5, [4, 5]), 5)).toEqual([]);
  });
});

describe('getFeedBaseUrl', () => {
  afterEach(() => localStorage.clear());

  it('defaults to the published GitHub Pages site', () => {
    vi.stubEnv('VITE_FEED_URL', '');
    expect(getFeedBaseUrl()).toBe('https://skptre.github.io/nightjar');
    vi.unstubAllEnvs();
  });

  it('prefers an explicit override', () => {
    localStorage.setItem('nightjar_feed_url_override', '/data');
    expect(getFeedBaseUrl()).toBe('/data');
  });
});

describe('upsertPostings (seeding helper)', () => {
  let db: NightjarDB;

  beforeEach(async () => {
    db = await NightjarDB.createInMemory();
    localStorage.clear();
  });

  afterEach(async () => {
    await db.close();
    vi.restoreAllMocks();
  });

  describe('upsertPostings', () => {
    it('inserts new postings and flags them', async () => {
      const feed = makeFeed({
        p1: makePosting({ id: 'p1', title: 'Role A' }),
        p2: makePosting({ id: 'p2', title: 'Role B' }),
      });

      const result = await upsertPostings(db, feed);

      expect(result.newPostingIds).toEqual(['p1', 'p2']);
      expect(result.updatedCount).toBe(0);
      expect(result.totalCount).toBe(2);

      const rows = await db.query<{ id: string; data: string }>(
        'SELECT id, data FROM postings_cache ORDER BY id',
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]!.id).toBe('p1');

      const parsed = JSON.parse(rows[0]!.data) as FeedPosting;
      expect(parsed.title).toBe('Role A');
    });

    it('updates existing postings without flagging as new', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['p1', '{"title":"Old Title"}', '2026-08-01T00:00:00Z', now],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1', title: 'New Title' }),
      });

      const result = await upsertPostings(db, feed);

      expect(result.newPostingIds).toEqual([]);
      expect(result.updatedCount).toBe(1);

      const row = await db.queryOne<{ data: string }>(
        'SELECT data FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      const parsed = JSON.parse(row!.data) as FeedPosting;
      expect(parsed.title).toBe('New Title');
    });

    it('preserves computed fields on update', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        `INSERT INTO postings_cache (id, data, first_seen_at, synced_at, category, term, eligibility, score, score_breakdown, description)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['p1', '{}', '2026-08-01T00:00:00Z', now, 'swe', 'summer_2027', '{"verdict":"eligible"}', 85.5, '{"tier":30}', 'Full description here'],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1' }),
      });
      await upsertPostings(db, feed);

      const row = await db.queryOne<{
        category: string | null;
        term: string | null;
        eligibility: string | null;
        score: number | null;
        score_breakdown: string | null;
        description: string | null;
      }>(
        'SELECT category, term, eligibility, score, score_breakdown, description FROM postings_cache WHERE id = ?',
        ['p1'],
      );

      expect(row!.category).toBe('swe');
      expect(row!.term).toBe('summer_2027');
      expect(row!.eligibility).toBe('{"verdict":"eligible"}');
      expect(row!.score).toBe(85.5);
      expect(row!.score_breakdown).toBe('{"tier":30}');
      expect(row!.description).toBe('Full description here');
    });

    it('stores feed descriptions and invalidates stale profile results', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        `INSERT INTO postings_cache (id, data, description, first_seen_at, synced_at, eligibility, score)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ['p1', '{}', 'Old description', '2026-08-01T00:00:00Z', now, '{"verdict":"unclear"}', 50],
      );

      await upsertPostings(db, makeFeed({
        p1: makePosting({ id: 'p1', description_text: 'New description' }),
      }));

      const row = await db.queryOne<{ description: string; eligibility: string | null; score: number | null }>(
        'SELECT description, eligibility, score FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row).toEqual({ description: 'New description', eligibility: null, score: null });
    });

    it('updates closed_at when feed has it set', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['p1', '{}', '2026-08-01T00:00:00Z', now],
      );

      const row1 = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row1!.closed_at).toBeNull();

      const feed = makeFeed({
        p1: makePosting({ id: 'p1', closed_at: '2026-08-11T00:00:00Z' }),
      });
      const result = await upsertPostings(db, feed);

      expect(result.closedCount).toBe(1);

      const row2 = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row2!.closed_at).toBe('2026-08-11T00:00:00Z');
    });

    it('reopens a cached posting when the authoritative feed says it is open', async () => {
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, closed_at, synced_at) VALUES (?, ?, ?, ?, ?)',
        ['p1', '{}', '2026-08-01T00:00:00Z', '2026-08-10T00:00:00Z', '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1', closed_at: null }),
      });
      await upsertPostings(db, feed);

      const row = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row!.closed_at).toBeNull();
    });

    it('sets closed_at on postings missing from feed', async () => {
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['orphan1', '{}', '2026-08-01T00:00:00Z', '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1' }),
      });
      await upsertPostings(db, feed);

      const row = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['orphan1'],
      );
      expect(row!.closed_at).not.toBeNull();
    });

    it('does not double-set closed_at on already-closed orphans', async () => {
      const originalClosed = '2026-08-05T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, closed_at, synced_at) VALUES (?, ?, ?, ?, ?)',
        ['orphan1', '{}', '2026-08-01T00:00:00Z', originalClosed, '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1' }),
      });
      await upsertPostings(db, feed);

      const row = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['orphan1'],
      );
      expect(row!.closed_at).toBe(originalClosed);
    });

    it('preserves earliest first_seen_at on update', async () => {
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['p1', '{}', '2026-07-01T00:00:00Z', '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({
        p1: makePosting({ id: 'p1', first_seen_at: '2026-08-01T00:00:00Z' }),
      });
      await upsertPostings(db, feed);

      const row = await db.queryOne<{ first_seen_at: string | null }>(
        'SELECT first_seen_at FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row!.first_seen_at).toBe('2026-07-01T00:00:00Z');
    });

    it('handles mixed new and existing postings', async () => {
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['existing', '{}', '2026-08-01T00:00:00Z', '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({
        existing: makePosting({ id: 'existing' }),
        brand_new: makePosting({ id: 'brand_new', title: 'Brand New Role' }),
      });

      const result = await upsertPostings(db, feed);

      expect(result.newPostingIds).toEqual(['brand_new']);
      expect(result.updatedCount).toBe(1);
      expect(result.totalCount).toBe(2);
    });

    it('handles empty feed gracefully', async () => {
      await db.run(
        'INSERT INTO postings_cache (id, data, first_seen_at, synced_at) VALUES (?, ?, ?, ?)',
        ['p1', '{}', '2026-08-01T00:00:00Z', '2026-08-12T00:00:00Z'],
      );

      const feed = makeFeed({});
      const result = await upsertPostings(db, feed);

      expect(result.newPostingIds).toEqual([]);
      expect(result.totalCount).toBe(0);

      const row = await db.queryOne<{ closed_at: string | null }>(
        'SELECT closed_at FROM postings_cache WHERE id = ?',
        ['p1'],
      );
      expect(row!.closed_at).not.toBeNull();
    });
  });

});

describe('notifications', () => {
  let db: NightjarDB;

  beforeEach(async () => {
    db = await NightjarDB.createInMemory();
  });

  afterEach(async () => {
    await db.close();
    vi.restoreAllMocks();
  });

  describe('getNewPostingSummaries', () => {
    it('returns summaries for notifiable postings', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
        ['p1', JSON.stringify({ title: 'SWE Intern', company: 'Ramp', location: 'NYC' }), now],
      );

      const summaries = await getNewPostingSummaries(db, ['p1']);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]!.title).toBe('SWE Intern');
      expect(summaries[0]!.company).toBe('Ramp');
      expect(summaries[0]!.location).toBe('NYC');
    });

    it('excludes ineligible postings', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, eligibility, synced_at) VALUES (?, ?, ?, ?)',
        [
          'p1',
          JSON.stringify({ title: 'Role A', company: 'Co', location: '' }),
          JSON.stringify({ verdict: 'ineligible', reasons: ['requires clearance'] }),
          now,
        ],
      );

      const summaries = await getNewPostingSummaries(db, ['p1']);
      expect(summaries).toHaveLength(0);
    });

    it('includes postings with null eligibility (unclear)', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
        ['p1', JSON.stringify({ title: 'Role A', company: 'Co', location: '' }), now],
      );

      const summaries = await getNewPostingSummaries(db, ['p1']);
      expect(summaries).toHaveLength(1);
    });

    it('includes postings with eligible verdict', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, eligibility, synced_at) VALUES (?, ?, ?, ?)',
        [
          'p1',
          JSON.stringify({ title: 'Role A', company: 'Co', location: '' }),
          JSON.stringify({ verdict: 'eligible', reasons: [] }),
          now,
        ],
      );

      const summaries = await getNewPostingSummaries(db, ['p1']);
      expect(summaries).toHaveLength(1);
    });

    it('skips nonexistent posting IDs', async () => {
      const summaries = await getNewPostingSummaries(db, ['nonexistent']);
      expect(summaries).toHaveLength(0);
    });
  });

  describe('fireNewPostingNotifications', () => {
    it('fires individual notifications when count <= 15', async () => {
      const now = '2026-08-12T00:00:00Z';
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = `p${String(i)}`;
        ids.push(id);
        await db.run(
          'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
          [id, JSON.stringify({ title: `Role ${String(i)}`, company: 'Co', location: 'NYC' }), now],
        );
      }

      const notifications: Array<{ title: string; options: NotificationOptions }> = [];
      vi.stubGlobal('Notification', class {
        static permission = 'granted' as NotificationPermission;
        static requestPermission = vi.fn(() => Promise.resolve('granted' as NotificationPermission));
        constructor(title: string, options?: NotificationOptions) {
          notifications.push({ title, options: options ?? {} });
        }
      });

      const count = await fireNewPostingNotifications(db, ids);
      expect(count).toBe(5);
      expect(notifications).toHaveLength(5);
      expect(notifications[0]!.title).toBe('Role 0');
    });

    it('fires single summary when count > 15', async () => {
      const now = '2026-08-12T00:00:00Z';
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) {
        const id = `p${String(i)}`;
        ids.push(id);
        await db.run(
          'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
          [id, JSON.stringify({ title: `Role ${String(i)}`, company: 'Co', location: 'NYC' }), now],
        );
      }

      const notifications: Array<{ title: string; options: NotificationOptions }> = [];
      vi.stubGlobal('Notification', class {
        static permission = 'granted' as NotificationPermission;
        static requestPermission = vi.fn(() => Promise.resolve('granted' as NotificationPermission));
        constructor(title: string, options?: NotificationOptions) {
          notifications.push({ title, options: options ?? {} });
        }
      });

      const count = await fireNewPostingNotifications(db, ids);
      expect(count).toBe(20);
      expect(notifications).toHaveLength(1);
      expect(notifications[0]!.title).toBe('Nightjar');
      expect(notifications[0]!.options.body).toContain('20 new postings');
    });

    it('returns count but fires nothing when permission denied', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
        ['p1', JSON.stringify({ title: 'Role', company: 'Co', location: '' }), now],
      );

      vi.stubGlobal('Notification', class {
        static permission = 'denied' as NotificationPermission;
        static requestPermission = vi.fn(() => Promise.resolve('denied' as NotificationPermission));
        constructor() { /* no-op */ }
      });

      const count = await fireNewPostingNotifications(db, ['p1']);
      expect(count).toBe(1);
    });

    it('returns 0 for empty posting list', async () => {
      const count = await fireNewPostingNotifications(db, []);
      expect(count).toBe(0);
    });

    it('excludes ineligible from notification count', async () => {
      const now = '2026-08-12T00:00:00Z';
      await db.run(
        'INSERT INTO postings_cache (id, data, eligibility, synced_at) VALUES (?, ?, ?, ?)',
        ['p1', JSON.stringify({ title: 'R1', company: 'Co', location: '' }),
         JSON.stringify({ verdict: 'ineligible', reasons: ['x'] }), now],
      );
      await db.run(
        'INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)',
        ['p2', JSON.stringify({ title: 'R2', company: 'Co', location: '' }), now],
      );

      const notifications: Array<{ title: string }> = [];
      vi.stubGlobal('Notification', class {
        static permission = 'granted' as NotificationPermission;
        static requestPermission = vi.fn(() => Promise.resolve('granted' as NotificationPermission));
        constructor(title: string) { notifications.push({ title }); }
      });

      const count = await fireNewPostingNotifications(db, ['p1', 'p2']);
      expect(count).toBe(1);
      expect(notifications).toHaveLength(1);
      expect(notifications[0]!.title).toBe('R2');
    });
  });
});


