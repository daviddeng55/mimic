/**
 * Synthetic camera frames of a bent rod held in two hands: a test fixture for the bend
 * detector and the camera-free rod demo. Pure (no DOM): renders an 8-bit luma image.
 *
 * Geometry: the rod is two straight arms meeting at a vertex. Arm A leaves the vertex at
 * angle `dir`; arm B leaves at `dir + 180° ± bend`, so bend 0 is a straight rod and bend 90 a
 * right angle. Hands grip each arm; their landmarks come from the fixture's hand model.
 */
import { gaussian, mulberry32, renderHand } from './fixture';
import type { HandObs } from './types';

export interface RodSceneOptions {
  w: number;
  h: number;
  /** degrees, 0 = straight */
  bend: number;
  /** direction of arm A from the vertex, degrees (image coords, y down) */
  dir: number;
  /** bend to the left (+1) or right (−1) of arm A's extension */
  sign?: 1 | -1;
  vertex?: [number, number];
  /** arm lengths as a fraction of min(w, h) */
  armA?: number;
  armB?: number;
  /** rod thickness, px */
  thick?: number;
  rodLuma?: number;
  noise?: number;
  /** number of clutter objects */
  clutter?: number;
  hands?: boolean;
  seed?: number;
}

export interface RodScene {
  gray: Uint8ClampedArray;
  w: number;
  h: number;
  hands: HandObs[];
  truth: { bend: number; vertex: [number, number]; endA: [number, number]; endB: [number, number] };
}

const D2R = Math.PI / 180;
const HAND_BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

/** Coverage canvas with max-compositing of anti-aliased capsules. */
class Raster {
  readonly img: Float32Array;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.img = new Float32Array(w * h);
  }

  /** Paints luma `v` over a capsule (segment with radius r), 1 px anti-aliasing. `shade` adds a highlight across it. */
  capsule(x0: number, y0: number, x1: number, y1: number, r: number, v: number, shade = 0): void {
    const minx = Math.max(0, Math.floor(Math.min(x0, x1) - r - 2));
    const maxx = Math.min(this.w - 1, Math.ceil(Math.max(x0, x1) + r + 2));
    const miny = Math.max(0, Math.floor(Math.min(y0, y1) - r - 2));
    const maxy = Math.min(this.h - 1, Math.ceil(Math.max(y0, y1) + r + 2));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const L2 = dx * dx + dy * dy || 1e-9;
    for (let y = miny; y <= maxy; y++) {
      for (let x = minx; x <= maxx; x++) {
        let t = ((x - x0) * dx + (y - y0) * dy) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = x0 + dx * t - x;
        const py = y0 + dy * t - y;
        const d = Math.sqrt(px * px + py * py);
        const cov = Math.max(0, Math.min(1, r + 0.5 - d));
        if (cov <= 0) continue;
        const i = y * this.w + x;
        const lum = v + shade * (1 - (d / Math.max(r, 1e-6)) ** 2);
        this.img[i] = this.img[i] * (1 - cov) + lum * cov;
      }
    }
  }

  polygon(pts: [number, number][], v: number): void {
    let minx = Infinity;
    let maxx = -Infinity;
    let miny = Infinity;
    let maxy = -Infinity;
    for (const [x, y] of pts) {
      minx = Math.min(minx, x);
      maxx = Math.max(maxx, x);
      miny = Math.min(miny, y);
      maxy = Math.max(maxy, y);
    }
    for (let y = Math.max(0, Math.floor(miny)); y <= Math.min(this.h - 1, Math.ceil(maxy)); y++) {
      for (let x = Math.max(0, Math.floor(minx)); x <= Math.min(this.w - 1, Math.ceil(maxx)); x++) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [xi, yi] = pts[i];
          const [xj, yj] = pts[j];
          if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) this.img[y * this.w + x] = v;
      }
    }
  }
}

/** A gripping hand (image-normalised landmarks) whose palm sits at (gx, gy) px, fingers across the arm. */
function grippingHand(side: 'Left' | 'Right', gx: number, gy: number, armAngle: number, size: number, w: number, h: number): HandObs {
  const aspect = w / h;
  const lm = renderHand({ x: 0.5 * aspect, y: 0.5, size, yaw: 0.2, pitch: 0.5, roll: 0, curl: [0.55, 0.8, 0.85, 0.88, 0.9], spread: 0.6 }, side, aspect);
  // to pixels
  const P: [number, number][] = [];
  for (let i = 0; i < 21; i++) P.push([lm[i * 3] * w, lm[i * 3 + 1] * h]);
  const pc: [number, number] = [0, 0];
  for (const i of [0, 5, 9, 13, 17]) {
    pc[0] += P[i][0] / 5;
    pc[1] += P[i][1] / 5;
  }
  // rotate so the wrist→middle-knuckle axis is perpendicular to the arm (fingers wrap the rod)
  const cur = Math.atan2(P[9][1] - P[0][1], P[9][0] - P[0][0]);
  const want = armAngle + Math.PI / 2;
  const rot = want - cur;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const out = new Array<number>(63);
  for (let i = 0; i < 21; i++) {
    const x = P[i][0] - pc[0];
    const y = P[i][1] - pc[1];
    // palm centre sits a little behind the rod so the fingers cross it
    const nx = gx + (x * c - y * s) - Math.cos(want) * size * h * 0.35;
    const ny = gy + (x * s + y * c) - Math.sin(want) * size * h * 0.35;
    out[i * 3] = nx / w;
    out[i * 3 + 1] = ny / h;
    out[i * 3 + 2] = lm[i * 3 + 2];
  }
  return { side, score: 0.95, lm: out };
}

export function renderRodScene(o: RodSceneOptions): RodScene {
  const { w, h } = o;
  const rand = mulberry32(o.seed ?? 1);
  const base = Math.min(w, h);
  const r = new Raster(w, h);
  // background: diagonal light falloff + soft blotches
  const g0 = 70 + rand() * 30;
  const gx = (rand() - 0.5) * 50;
  const gy = (rand() - 0.5) * 50;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) r.img[y * w + x] = g0 + (gx * x) / w + (gy * y) / h;
  // clutter: rectangles (objects on a desk) and thin lines (cables, edges), lower contrast than the rod
  const nClutter = o.clutter ?? 0;
  for (let k = 0; k < nClutter; k++) {
    const cx = rand() * w;
    const cy = rand() * h;
    const lum = g0 + (rand() - 0.5) * 70;
    if (rand() < 0.5) {
      const rw = (0.04 + rand() * 0.12) * w;
      const rh = (0.04 + rand() * 0.12) * h;
      r.polygon(
        [
          [cx, cy],
          [cx + rw, cy],
          [cx + rw, cy + rh],
          [cx, cy + rh],
        ],
        lum,
      );
    } else {
      const a = rand() * Math.PI;
      const L = (0.05 + rand() * 0.12) * base;
      r.capsule(cx, cy, cx + Math.cos(a) * L, cy + Math.sin(a) * L, 0.8 + rand(), lum);
    }
  }
  // the rod
  const v: [number, number] = o.vertex ?? [w / 2, h / 2];
  const sign = o.sign ?? 1;
  const aA = o.dir * D2R;
  const aB = aA + Math.PI + sign * o.bend * D2R;
  const LA = (o.armA ?? 0.38) * base;
  const LB = (o.armB ?? 0.36) * base;
  const endA: [number, number] = [v[0] + Math.cos(aA) * LA, v[1] + Math.sin(aA) * LA];
  const endB: [number, number] = [v[0] + Math.cos(aB) * LB, v[1] + Math.sin(aB) * LB];
  const thick = o.thick ?? Math.max(3, base * 0.025);
  const rod = o.rodLuma ?? 205;
  r.capsule(v[0], v[1], endA[0], endA[1], thick / 2, rod - 25, 35);
  r.capsule(v[0], v[1], endB[0], endB[1], thick / 2, rod - 25, 35);
  // hands gripping each arm
  const hands: HandObs[] = [];
  if (o.hands) {
    const size = 0.12 * (base / h);
    const grip = (a: number, L: number): [number, number] => [v[0] + Math.cos(a) * L * 0.7, v[1] + Math.sin(a) * L * 0.7];
    const gA = grip(aA, LA);
    const gB = grip(aB, LB);
    // arm A on the image left is held by the subject's right hand (facing the camera)
    const sideA = gA[0] < gB[0] ? 'Right' : 'Left';
    const sideB = sideA === 'Right' ? 'Left' : 'Right';
    for (const [side, gp, a] of [
      [sideA, gA, aA],
      [sideB, gB, aB],
    ] as const) {
      const hd = grippingHand(side, gp[0], gp[1], a, size, w, h);
      hands.push(hd);
      const skin = 150 + rand() * 20;
      const pts = (i: number): [number, number] => [hd.lm[i * 3] * w, hd.lm[i * 3 + 1] * h];
      r.polygon([0, 1, 5, 9, 13, 17].map(pts), skin);
      const rad = Math.max(1.5, size * h * 0.09);
      for (const [a0, b0] of HAND_BONES) {
        const p0 = pts(a0);
        const p1 = pts(b0);
        r.capsule(p0[0], p0[1], p1[0], p1[1], rad, skin, 8);
      }
    }
  }
  // sensor noise
  const out = new Uint8ClampedArray(w * h);
  const sigma = o.noise ?? 0;
  for (let i = 0; i < w * h; i++) out[i] = r.img[i] + (sigma ? gaussian(rand) * sigma : 0);
  return { gray: out, w, h, hands, truth: { bend: o.bend, vertex: v, endA, endB } };
}

/** Learner bend over time for the rod demo: straight, bend to 45 (overshoot, correct), hold, on to 90, hold. */
export function rodDemoAngle(kind: 'good' | 'sloppy' | 'wrong' | 'lefty', t: number): number {
  const ease = (a: number, b: number, t0: number, t1: number) => (t <= t0 ? a : t >= t1 ? b : a + (b - a) * (0.5 - 0.5 * Math.cos(((t - t0) / (t1 - t0)) * Math.PI)));
  const wob = (amp: number) => amp * Math.sin(t * 7.3) + amp * 0.6 * Math.sin(t * 2.1 + 1);
  if (kind === 'wrong') {
    // stops short at ~30° and wobbles, never reaching the target
    return Math.max(0, ease(0, 31, 1.5, 4.5) + wob(1.2));
  }
  const over = kind === 'sloppy' ? 9 : 3;
  let a: number;
  if (t < 2) a = 0;
  else if (t < 4.5) a = ease(0, 45 + over, 2, 4.5);
  else if (t < 5.5) a = ease(45 + over, 45, 4.5, 5.5);
  else if (t < 8) a = 45;
  else if (t < 10.5) a = ease(45, 90 + over, 8, 10.5);
  else if (t < 11.5) a = ease(90 + over, 90, 10.5, 11.5);
  else a = 90;
  return Math.max(0, a + wob(kind === 'sloppy' ? 1.4 : 0.35));
}
