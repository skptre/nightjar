// Verified public documents only. A pack is used only if its bytes, and then
// each document in it, match the published SHA-256.
export interface DescriptionReference {
  sha256: string; pack: string; pack_sha256: string;
}

async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Resolve a description's pack from the published details index (`bucket -> pack path`). */
export function descriptionReference(sha256: string, packs: Record<string, string>): DescriptionReference | null {
  const pack = packs[sha256.slice(0, 2)];
  const match = pack ? /^details\/[a-f0-9]{2}-([a-f0-9]{64})\.json$/.exec(pack) : null;
  return match ? { sha256, pack: pack!, pack_sha256: match[1]! } : null;
}

export class DescriptionPackCache {
  private documents = new Map<string, string>();
  private packs = new Map<string, Promise<Record<string, unknown>>>();
  private lanes: Promise<void>[] = Array.from({ length: 4 }, () => Promise.resolve());
  private nextLane = 0;
  constructor(private fetchText: (relative: string) => Promise<string>) {}

  async get(ref: DescriptionReference): Promise<string> {
    if (!ref || !/^[a-f0-9]{64}$/.test(ref.sha256) || !/^[a-f0-9]{64}$/.test(ref.pack_sha256)
      || ref.pack !== `details/${ref.sha256.slice(0, 2)}-${ref.pack_sha256}.json`) {
      throw new Error('Invalid description reference');
    }
    const known = this.documents.get(ref.sha256);
    if (known !== undefined) return known;
    const key = `${ref.pack}:${ref.pack_sha256}`;
    let pending = this.packs.get(key);
    if (!pending) {
      const lane = this.nextLane++ % this.lanes.length;
      pending = this.lanes[lane]!.then(async () => {
        const text = await this.fetchText(ref.pack);
        if (await digest(text) !== ref.pack_sha256) throw new Error('Description pack hash mismatch');
        const data: unknown = JSON.parse(text);
        if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1
          || !('documents' in data) || !data.documents || typeof data.documents !== 'object'
          || Array.isArray(data.documents)) throw new Error('Invalid description pack');
        return data.documents as Record<string, unknown>;
      });
      this.lanes[lane] = pending.then(() => {}, () => {});
      this.packs.set(key, pending);
    }
    const documents = await pending;
    const text = documents[ref.sha256];
    if (typeof text !== 'string' || await digest(text) !== ref.sha256) {
      throw new Error('Description document hash mismatch');
    }
    this.documents.set(ref.sha256, text);
    return text;
  }
}
