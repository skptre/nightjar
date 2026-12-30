/** Just enough of ZIP to change one file inside a .docx. Every other file is copied across byte for byte. */
interface Entry { name: string; head: Uint8Array; local: number; method: number; packed: number; size: number }
const u16 = (v: DataView, i: number): number => v.getUint16(i, true), u32 = (v: DataView, i: number): number => v.getUint32(i, true);
const MAX = 40_000_000;

let table: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function through(bytes: Uint8Array, stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<BufferSource> }): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  void writer.write(bytes.slice()).then(() => writer.close()).catch(() => undefined);
  const parts: Uint8Array[] = []; let size = 0;
  for (const reader = stream.readable.getReader();;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); size += value.length;
    if (size > MAX) throw new Error('zip');
  }
  const out = new Uint8Array(size); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function entries(zip: Uint8Array): { list: Entry[]; dir: number; end: number } {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && u32(v, end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('zip');
  const dir = u32(v, end + 16), list: Entry[] = [];
  for (let i = dir, n = u16(v, end + 10); n > 0; n--) {
    if (u32(v, i) !== 0x02014b50) throw new Error('zip');
    const name = u16(v, i + 28), size = 46 + name + u16(v, i + 30) + u16(v, i + 32);
    list.push({ name: new TextDecoder().decode(zip.subarray(i + 46, i + 46 + name)), head: zip.slice(i, i + size), method: u16(v, i + 10), packed: u32(v, i + 20), size: u32(v, i + 24), local: u32(v, i + 42) });
    i += size;
  }
  return { list, dir, end };
}
const dataAt = (zip: Uint8Array, e: Entry): number => { const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength); return e.local + 30 + u16(v, e.local + 26) + u16(v, e.local + 28); };

/** The names of every file in the archive. */
export const entryNames = (zip: Uint8Array): string[] => entries(zip).list.map((e) => e.name);

export async function readEntry(zip: Uint8Array, name: string): Promise<Uint8Array | null> {
  const e = entries(zip).list.find((x) => x.name === name);
  if (!e) return null;
  const at = dataAt(zip, e), packed = zip.subarray(at, at + e.packed);
  if (e.method === 0) return packed.slice();
  if (e.method !== 8 || e.size > MAX) throw new Error('zip');
  return through(packed, new DecompressionStream('deflate-raw' as CompressionFormat) as never);
}

/** The same archive with one file's contents changed. */
export async function replaceEntry(zip: Uint8Array, name: string, data: Uint8Array): Promise<Uint8Array> {
  const { list, end } = entries(zip), packed = await through(data, new CompressionStream('deflate-raw' as CompressionFormat) as never), crc = crc32(data);
  const parts: Uint8Array[] = [], heads: Uint8Array[] = []; let at = 0;
  const add = (b: Uint8Array): void => { parts.push(b); at += b.length; };
  for (const e of [...list].sort((a, b) => a.local - b.local)) {
    const from = dataAt(zip, e), local = zip.slice(e.local, from), head = e.head.slice(), lv = new DataView(local.buffer), hv = new DataView(head.buffer), mine = e.name === name;
    const body = mine ? packed : zip.subarray(from, from + e.packed);
    hv.setUint32(42, at, true);
    // Sizes are written up front, so the trailing copy some writers add isn't needed.
    const flags = u16(hv, 8) & ~8;
    lv.setUint16(6, flags, true); hv.setUint16(8, flags, true);
    const sum = mine ? crc : u32(hv, 16), size = mine ? data.length : e.size, method = mine ? 8 : e.method;
    for (const [view, o] of [[lv, 8], [hv, 10]] as const) { view.setUint16(o, method, true); view.setUint32(o + 6, sum, true); view.setUint32(o + 10, body.length, true); view.setUint32(o + 14, size, true); }
    add(local); add(body.slice()); heads.push(head);
  }
  const dir = at; heads.forEach(add);
  const tail = zip.slice(end, end + 22), tv = new DataView(tail.buffer);
  tv.setUint32(12, at - dir, true); tv.setUint32(16, dir, true); tv.setUint16(20, 0, true); add(tail);
  const out = new Uint8Array(at); let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
