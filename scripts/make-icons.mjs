// Generates the PWA icons (PNG) from the brand mark with a tiny rasteriser: no image libraries.
// Run: node scripts/make-icons.mjs  (outputs are committed in public/icons)
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  let t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1);
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + dx * t - px, ay + dy * t - py);
}
function icon(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const bg = [11, 37, 64], ink = [231, 240, 250], cyan = [95, 208, 255], grid = [30, 62, 95];
  const pad = maskable ? 0.2 : 0.1; // maskable icons keep the mark inside the safe zone
  const s = (size * (1 - 2 * pad)) / 26;
  const o = size * pad;
  const P = (x, y) => [o + x * s, o + y * s];
  const path = [P(5, 20), P(5, 6), P(13, 14), P(21, 6), P(21, 20)];
  const dot = P(13, 14);
  const lw = 1.7 * s;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let c = bg;
      const g = size / 12;
      if (x % g < 1 || y % g < 1) c = grid;
      // frame
      const fx0 = o + 0.5 * s, fx1 = o + 25.5 * s;
      const onFrame = (Math.abs(x - fx0) < s * 0.35 || Math.abs(x - fx1) < s * 0.35) && y > fx0 && y < fx1 || (Math.abs(y - fx0) < s * 0.35 || Math.abs(y - fx1) < s * 0.35) && x > fx0 && x < fx1;
      if (onFrame) c = [120, 150, 180];
      let d = Infinity;
      for (let i = 0; i < path.length - 1; i++) d = Math.min(d, segDist(x + 0.5, y + 0.5, ...path[i], ...path[i + 1]));
      const a = Math.max(0, Math.min(1, lw / 2 + 0.5 - d));
      c = c.map((v, k) => v * (1 - a) + ink[k] * a);
      const dd = Math.hypot(x + 0.5 - dot[0], y + 0.5 - dot[1]);
      const b = Math.max(0, Math.min(1, 1.9 * s + 0.5 - dd));
      c = c.map((v, k) => v * (1 - b) + cyan[k] * b);
      const i = (y * size + x) * 4;
      buf[i] = c[0];
      buf[i + 1] = c[1];
      buf[i + 2] = c[2];
      buf[i + 3] = 255;
    }
  return png(size, size, buf);
}
const out = new URL('../public/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), icon(192, false));
writeFileSync(new URL('icon-512.png', out), icon(512, false));
writeFileSync(new URL('icon-maskable-512.png', out), icon(512, true));
writeFileSync(new URL('apple-touch-icon.png', out), icon(180, false));
console.log('icons written');
