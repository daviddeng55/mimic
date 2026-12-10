/**
 * Minimal zip for skill packs with their video.
 *
 * Writing stores entries uncompressed (video is already compressed) and builds the archive as a
 * Blob that *references* the input Blobs, so a large video is never copied into JS memory; its
 * CRC-32 is computed by streaming it. Reading slices stored entries straight out of the file
 * and inflates deflated ones (archives re-zipped by another tool) with DecompressionStream.
 * No zip64: archives and entries must stay under 4 GiB.
 */

export interface ZipInput {
  name: string;
  data: Blob | Uint8Array | string;
  /** modification time stored in the archive (default: now) */
  date?: Date;
}

const MAX = 0xffffffff;
const enc = new TextEncoder();

let table: Uint32Array | null = null;
function crcTable(): Uint32Array {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

/** Incremental CRC-32 (the zip/PNG polynomial). Start with `crc = 0`. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  const t = crcTable();
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function crcOfBlob(b: Blob): Promise<number> {
  let crc = 0;
  const reader = b.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
  }
}

function dosTime(d: Date): { time: number; date: number } {
  const y = Math.max(1980, Math.min(2107, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function toBlob(d: ZipInput['data']): Blob {
  if (d instanceof Blob) return d;
  if (typeof d === 'string') return new Blob([enc.encode(d)]);
  // copy into a fresh ArrayBuffer-backed view (a view on a SharedArrayBuffer is not a BlobPart)
  return new Blob([new Uint8Array(d)]);
}

/** Builds a stored (uncompressed) zip archive. */
export async function makeZip(entries: readonly ZipInput[], mime = 'application/zip'): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.name || e.name.startsWith('/') || e.name.includes('..') || seen.has(e.name)) throw new Error(`Bad or duplicate entry name: ${e.name}`);
    seen.add(e.name);
    const blob = toBlob(e.data);
    if (blob.size >= MAX || offset + blob.size >= MAX) throw new Error('Too large for a zip archive (4 GB limit).');
    const name = new Uint8Array(enc.encode(e.name));
    const crc = await crcOfBlob(blob);
    const { time, date } = dosTime(e.date ?? new Date());
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed: 2.0
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, blob);
    const cd = new DataView(new ArrayBuffer(46 + name.length));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true); // made by
    cd.setUint16(6, 20, true); // needed
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, blob.size, true);
    cd.setUint32(24, blob.size, true);
    cd.setUint16(28, name.length, true);
    // extra, comment, disk start, internal attributes, external attributes: 0
    cd.setUint32(42, offset, true);
    const cdBytes = new Uint8Array(cd.buffer);
    cdBytes.set(name, 46);
    central.push(cdBytes);
    offset += 30 + name.length + blob.size;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  if (offset + cdSize >= MAX) throw new Error('Too large for a zip archive (4 GB limit).');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length, true);
  end.setUint16(10, central.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: mime });
}

export interface ZipEntry {
  name: string;
  size: number;
  /** the entry's bytes (inflated if it was compressed) */
  blob(): Promise<Blob>;
}

async function bytes(b: Blob): Promise<DataView> {
  return new DataView(await b.arrayBuffer());
}

/** Lists a zip archive's files (folders are skipped). Throws on anything that is not a zip. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  // the end-of-central-directory record is in the last 22 + 65535 bytes
  const tailStart = Math.max(0, file.size - 22 - 0xffff);
  const tail = await bytes(file.slice(tailStart));
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip archive.');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOffset = tail.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === MAX) throw new Error('Zip64 archives are not supported.');
  if (cdOffset + cdSize > file.size) throw new Error('The zip archive is truncated.');
  const cd = await bytes(file.slice(cdOffset, cdOffset + cdSize));
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw new Error('The zip archive is damaged.');
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    const csize = cd.getUint32(p + 20, true);
    const usize = cd.getUint32(p + 24, true);
    const nlen = cd.getUint16(p + 28, true);
    const xlen = cd.getUint16(p + 30, true);
    const clen = cd.getUint16(p + 32, true);
    const local = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error(`“${name}” is encrypted.`);
    if (method !== 0 && method !== 8) throw new Error(`“${name}” uses an unsupported compression method (${method}).`);
    out.push({
      name,
      size: usize,
      blob: async () => {
        const lh = await bytes(file.slice(local, local + 30));
        if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('The zip archive is damaged.');
        const start = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = file.slice(start, start + csize);
        if (method === 0) return raw;
        const ds = new DecompressionStream('deflate-raw');
        return new Response(raw.stream().pipeThrough(ds)).blob();
      },
    });
  }
  return out;
}

/** true when the bytes start like a zip archive (PK\x03\x04, or an empty archive). */
export async function looksLikeZip(file: Blob): Promise<boolean> {
  if (file.size < 22) return false;
  const v = await bytes(file.slice(0, 4));
  const sig = v.getUint32(0, true);
  return sig === 0x04034b50 || sig === 0x06054b50;
}
