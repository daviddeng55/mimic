import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { expertFixture } from '../src/core/fixture';
import { compactFrames } from '../src/core/skillpack';
import type { SkillPack } from '../src/core/types';
import { crc32, makeZip, readZip } from '../src/core/zip';
import { importPack } from '../src/packs';
import { _resetDbForTests, deletePack, getMedia, getPack, listMediaIds, listPacks, saveMedia, savePack } from '../src/store/db';
import { exportPack, readPackFile } from '../src/store/packFile';

const mem = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
} as Storage;

/** a fresh, empty IndexedDB: another device */
function freshDevice(): void {
  globalThis.indexedDB = new IDBFactory();
  _resetDbForTests();
  mem.clear();
}

function noise(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

async function bytesOf(b: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await b.arrayBuffer());
}

function pack(id: string, mediaId?: string): SkillPack {
  const p = expertFixture().pack;
  return { ...p, id, name: `Knot ${id}`, frames: compactFrames(p.frames), source: { ...p.source, synthetic: false, fileName: 'knot.webm', mediaId } };
}

async function keep(id: string, bytes: Uint8Array): Promise<void> {
  await saveMedia({ id, blob: new Blob([new Uint8Array(bytes)], { type: 'video/webm' }), name: 'knot.webm', mime: 'video/webm', bytes: bytes.length, width: 1280, height: 720, duration: 8, createdAt: new Date().toISOString() });
}

describe('zip', () => {
  it('computes the standard CRC-32, also incrementally', () => {
    const b = new TextEncoder().encode('123456789');
    expect(crc32(b)).toBe(0xcbf43926);
    expect(crc32(b.subarray(4), crc32(b.subarray(0, 4)))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('round-trips text, binary and empty entries', async () => {
    const bin = noise(300_000);
    const z = await makeZip([
      { name: 'pack.json', data: '{"a":"ü"}' },
      { name: 'video.webm', data: new Blob([new Uint8Array(bin)]) },
      { name: 'empty.txt', data: new Uint8Array(0) },
    ]);
    const entries = await readZip(z);
    expect(entries.map((e) => e.name)).toEqual(['pack.json', 'video.webm', 'empty.txt']);
    expect(await (await entries[0].blob()).text()).toBe('{"a":"ü"}');
    expect(await bytesOf(await entries[1].blob())).toEqual(bin);
    expect((await entries[2].blob()).size).toBe(0);
  });

  it('is readable by another implementation, and reads its archives (stored and deflated)', async () => {
    const bin = noise(50_000, 7);
    const ours = await makeZip([
      { name: 'a.txt', data: 'hello' },
      { name: 'b.bin', data: bin },
    ]);
    const theirs = unzipSync(await bytesOf(ours));
    expect(new TextDecoder().decode(theirs['a.txt'])).toBe('hello');
    expect(theirs['b.bin']).toEqual(bin);

    const text = 'pack '.repeat(5000);
    for (const level of [0, 6] as const) {
      const z = zipSync({ 'dir/': new Uint8Array(0), 'pack.json': strToU8(text), 'video.mp4': [bin, { level: 0 }] }, { level });
      const entries = await readZip(new Blob([z]));
      expect(entries.map((e) => e.name)).toEqual(['pack.json', 'video.mp4']); // folders skipped
      expect(await (await entries[0].blob()).text()).toBe(text);
      expect(await bytesOf(await entries[1].blob())).toEqual(bin);
    }
  });

  it('rejects what is not a zip, and bad names', async () => {
    await expect(readZip(new Blob(['{"format":"mimic.skillpack"}']))).rejects.toThrow(/Not a zip/);
    const z = await bytesOf(await makeZip([{ name: 'a.txt', data: 'x'.repeat(100) }]));
    await expect(readZip(new Blob([z.slice(60)]))).rejects.toThrow();
    await expect(makeZip([{ name: '../evil', data: 'x' }])).rejects.toThrow(/Bad/);
    await expect(makeZip([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }])).rejects.toThrow(/duplicate/);
  });
});

describe('V1: the video kept with its pack', () => {
  beforeEach(() => freshDevice());

  it('is shared by duplicates and deleted with the last pack that uses it', async () => {
    await keep('media-1', noise(1000));
    await savePack(pack('a', 'media-1'));
    await savePack(pack('b', 'media-1')); // a duplicate
    await savePack(pack('c', undefined));
    await deletePack('a');
    expect(await getMedia('media-1')).toBeDefined();
    await deletePack('c');
    expect(await getMedia('media-1')).toBeDefined();
    await deletePack('b');
    expect(await getMedia('media-1')).toBeUndefined();
    expect(await listPacks()).toEqual([]);
  });

  it('exports JSON without a video and a zip with one', async () => {
    const plain = await exportPack(pack('p'));
    expect(plain.name).toBe('knot-p.mimic.json');
    expect(plain.withVideo).toBe(false);
    expect(JSON.parse(await plain.blob.text()).id).toBe('p');

    // a pack whose video is not on this device still exports (as JSON)
    expect((await exportPack(pack('q', 'media-elsewhere'))).withVideo).toBe(false);

    await keep('media-v', noise(5000, 3));
    const z = await exportPack(pack('v', 'media-v'));
    expect(z.name).toBe('knot-v.mimic.zip');
    expect(z.withVideo).toBe(true);
    const names = (await readZip(z.blob)).map((e) => e.name);
    expect(names).toEqual(['pack.json', 'video.webm', 'README.txt']);
  });

  it('round-trips pack and video through a zip onto another device', async () => {
    const video = noise(200_000, 11);
    await keep('media-v', video);
    const original = pack('v', 'media-v');
    await savePack(original);
    const zip = (await exportPack(original)).blob;

    freshDevice();
    const { pack: got, withVideo } = await importPack(zip);
    expect(withVideo).toBe(true);
    expect(got.id).toBe('v');
    expect(got.steps).toEqual(original.steps);
    expect(JSON.stringify(got.frames)).toBe(JSON.stringify(original.frames)); // (JSON has no −0)
    expect(got.source.mediaId).toBe('media-v');
    const m = await getMedia('media-v');
    expect(m?.bytes).toBe(video.length);
    expect(m?.mime).toBe('video/webm');
    expect(await bytesOf(m!.blob)).toEqual(video);
    expect((await getPack('v'))?.source.mediaId).toBe('media-v');
  });

  it('importing the same zip again makes a copy that shares the stored video', async () => {
    await keep('media-v', noise(10_000, 5));
    await savePack(pack('v', 'media-v'));
    const zip = (await exportPack(pack('v', 'media-v'))).blob;
    const { pack: copy } = await importPack(zip);
    expect(copy.id).not.toBe('v');
    expect(copy.name).toMatch(/\(copy\)$/);
    expect(copy.source.mediaId).toBe('media-v');
    expect(await listMediaIds()).toEqual(['media-v']);
    // a different video under the same id is not silently replaced
    await deletePack('v');
    await deletePack(copy.id);
    await keep('media-v', noise(3, 9));
    const { pack: third } = await importPack(zip);
    expect(third.source.mediaId).not.toBe('media-v');
    expect((await getMedia(third.source.mediaId!))?.bytes).toBe(10_000);
  });

  it('reads plain JSON and explains bad files', async () => {
    const p = pack('j');
    const r = await readPackFile(new Blob([JSON.stringify(p)]));
    expect(r.pack.id).toBe('j');
    expect(r.video).toBeUndefined();
    await expect(readPackFile(new Blob(['not json']))).rejects.toThrow(/neither a skill pack/);
    const noPack = await makeZip([{ name: 'video.mp4', data: noise(10) }]);
    await expect(readPackFile(noPack)).rejects.toThrow(/no pack.json/);
  });
});
