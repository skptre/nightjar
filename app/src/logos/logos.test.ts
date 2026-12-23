import { beforeEach, describe, expect, it, vi } from 'vitest';
import index from './index.json';
import { logoFor, logoKey, refreshLogos, resetLogos } from './logos';

const ref = { path: `logos/index-${'a'.repeat(64)}.json`, sha256: 'a'.repeat(64) };
const picture = new Uint8Array([82, 73, 70, 70]);
const hash = async (bytes: Uint8Array): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);

describe('company logos', () => {
  beforeEach(() => { localStorage.clear(); resetLogos(); vi.unstubAllGlobals(); });

  it('finds a company by name, whatever its board adds to it', () => {
    const has = (key: string): boolean => ['acme', 'the acme company'].includes(key);
    expect(logoKey('ACME', has)).toBe('acme');
    expect(logoKey('Acme, Inc.', has)).toBe('acme');
    expect(logoKey('Internships at Acme', has)).toBe('acme');
    expect(logoKey('Acme University Recruiting', has)).toBe('acme');
    expect(logoKey('The Acme Company', has)).toBe('the acme company');
    expect(logoKey('Acme Robotics', has)).toBeNull(); // a different company
    expect(logoKey('', has)).toBeNull();
  });

  it('shows the shipped set at once and nothing for a company it does not know', () => {
    expect(logoFor('NVIDIA')).toBe(`/logos/${index.nvidia}.webp`);
    expect(logoFor('Nobody Has Heard Of Us')).toBeNull();
    expect(logoFor('constructor')).toBeNull();
  });

  it('fetches only logos it lacks, for companies in the list, and checks the bytes', async () => {
    const good = await hash(picture);
    const load = vi.fn(async () => ({ newco: good, tampered: 'b'.repeat(16), unseen: good, nvidia: index.nvidia, odd: '../../x' })) as never;
    const get = vi.fn(async () => new Response(picture));
    vi.stubGlobal('fetch', get);
    const companies = async (): Promise<string[]> => ['Newco', 'Tampered', 'NVIDIA', 'Odd'];
    await refreshLogos('https://feed', ref, companies, load);
    expect(get.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual([`https://feed/logos/${'b'.repeat(16)}.webp`, `https://feed/logos/${good}.webp`].sort());
    expect(logoFor('Newco')).toMatch(/^data:image\/webp;base64,/);
    expect(logoFor('Tampered')).toBeNull();
    resetLogos();
    expect(logoFor('Newco')).toMatch(/^data:/); // kept across launches
    get.mockClear();
    await refreshLogos('https://feed', ref, companies, load);
    expect(get).not.toHaveBeenCalled();
  });

  it('tries again next time when the network drops', async () => {
    const good = await hash(picture);
    const load = (async () => ({ newco: good })) as never;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await refreshLogos('https://feed', ref, async () => ['Newco'], load);
    expect(logoFor('Newco')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(picture)));
    await refreshLogos('https://feed', ref, async () => ['Newco'], load);
    expect(logoFor('Newco')).toMatch(/^data:/);
  });
});
