/**
 * Rod / conduit bend detector. Pure TypeScript, runs on a small grayscale frame (≈320 px wide).
 *
 *   blur → Sobel gradient → non-maximum suppression → edge pixels (with orientation)
 *   → orientation-constrained Hough transform (each pixel votes only near its own normal)
 *   → peaks → straight segments (runs of supporting pixels along each peak line)
 *   → merge: the two edges of the rod become one centre line, pieces split by a hand become one arm
 *   → pick the pair of arms that meet at a common end (the bend) → bend angle
 *
 * The bend angle is the deflection (0–150°): 0° = straight, 90° = a right-angle bend
 * (180° − the inside angle between the arms), which is how conduit benders mark their shoes.
 * Hand landmarks are used as object priors: the search is limited to a box around the hands
 * and the hands themselves are masked out, so fingers do not read as rod edges.
 */
import type { HandObs } from '../core/types';

export interface GrayImage {
  w: number;
  h: number;
  /** luma 0..255, row-major */
  data: Uint8Array | Uint8ClampedArray;
}

export interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  len: number;
  /** supporting edge pixels */
  support: number;
  /** the pieces an arm was fused from */
  parts?: Seg[];
}

export interface BendMeasure {
  /** deflection in degrees: 0 = straight */
  angle: number;
  /** pixel coordinates in the analysed image */
  vertex: [number, number];
  endA: [number, number];
  endB: [number, number];
  straight: boolean;
  /** 0..1 */
  confidence: number;
  arms: Seg[];
}

export interface DetectOptions {
  /** 1 = ignore this pixel (hands) */
  mask?: Uint8Array;
  roi?: { x0: number; y0: number; x1: number; y1: number };
  /** minimum gradient magnitude (Sobel on 0..255) */
  minMag?: number;
  /** arms shorter than this fraction of min(w, h) are ignored */
  minArmFrac?: number;
}

const DEG = 180 / Math.PI;
const N_THETA = 180;
const COS = new Float32Array(N_THETA);
const SIN = new Float32Array(N_THETA);
for (let i = 0; i < N_THETA; i++) {
  COS[i] = Math.cos((i * Math.PI) / N_THETA);
  SIN[i] = Math.sin((i * Math.PI) / N_THETA);
}

interface Edges {
  n: number;
  x: Int16Array;
  y: Int16Array;
  /** orientation of the gradient (line normal), radians in [0, π) */
  th: Float32Array;
  mag: Float32Array;
}

/** 3×3 binomial blur, Sobel, non-maximum suppression; returns edge pixels. */
export function edgePixels(img: GrayImage, opts: DetectOptions = {}): Edges {
  const { w, h, data } = img;
  const blur = new Float32Array(w * h);
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = data[r + Math.max(0, x - 1)];
      const b = data[r + x];
      const c = data[r + Math.min(w - 1, x + 1)];
      tmp[r + x] = (a + 2 * b + c) * 0.25;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = Math.max(0, y - 1) * w;
    const dn = Math.min(h - 1, y + 1) * w;
    const r = y * w;
    for (let x = 0; x < w; x++) blur[r + x] = (tmp[up + x] + 2 * tmp[r + x] + tmp[dn + x]) * 0.25;
  }
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  const roi = opts.roi ?? { x0: 0, y0: 0, x1: w, y1: h };
  const X0 = Math.max(1, Math.floor(roi.x0));
  const Y0 = Math.max(1, Math.floor(roi.y0));
  const X1 = Math.min(w - 1, Math.ceil(roi.x1));
  const Y1 = Math.min(h - 1, Math.ceil(roi.y1));
  let max = 0;
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      const i = y * w + x;
      const tl = blur[i - w - 1];
      const t = blur[i - w];
      const tr = blur[i - w + 1];
      const l = blur[i - 1];
      const r = blur[i + 1];
      const bl = blur[i + w - 1];
      const b = blur[i + w];
      const br = blur[i + w + 1];
      const sx = tr + 2 * r + br - tl - 2 * l - bl;
      const sy = bl + 2 * b + br - tl - 2 * t - tr;
      gx[i] = sx;
      gy[i] = sy;
      const m = Math.hypot(sx, sy);
      mag[i] = m;
      if (m > max) max = m;
    }
  }
  const thr = Math.max(opts.minMag ?? 40, max * 0.18);
  const cap = (X1 - X0) * (Y1 - Y0);
  const ex = new Int16Array(cap);
  const ey = new Int16Array(cap);
  const et = new Float32Array(cap);
  const em = new Float32Array(cap);
  let n = 0;
  const mask = opts.mask;
  for (let y = Y0 + 1; y < Y1 - 1; y++) {
    for (let x = X0 + 1; x < X1 - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < thr || (mask && mask[i])) continue;
      // non-maximum suppression along the (quantised) gradient direction
      const ax = Math.abs(gx[i]);
      const ay = Math.abs(gy[i]);
      let a: number;
      let b: number;
      if (ax > 2.414 * ay) {
        a = mag[i - 1];
        b = mag[i + 1];
      } else if (ay > 2.414 * ax) {
        a = mag[i - w];
        b = mag[i + w];
      } else if (gx[i] * gy[i] > 0) {
        a = mag[i - w - 1];
        b = mag[i + w + 1];
      } else {
        a = mag[i - w + 1];
        b = mag[i + w - 1];
      }
      if (m < a || m < b) continue;
      let th = Math.atan2(gy[i], gx[i]);
      if (th < 0) th += Math.PI;
      if (th >= Math.PI) th -= Math.PI;
      ex[n] = x;
      ey[n] = y;
      et[n] = th;
      em[n] = m;
      n++;
    }
  }
  return { n, x: ex, y: ey, th: et, mag: em };
}

interface Peak {
  t: number; // theta bin
  rho: number;
  votes: number;
}

function angDiffBins(a: number, b: number): number {
  const d = Math.abs(a - b) % N_THETA;
  return Math.min(d, N_THETA - d);
}

/** Orientation-constrained Hough: each edge pixel votes for θ within ±spread bins of its normal. */
export function houghPeaks(e: Edges, w: number, h: number, maxPeaks = 16, spread = 2): Peak[] {
  const diag = Math.ceil(Math.hypot(w, h));
  const nR = 2 * diag + 1;
  const acc = new Int32Array(N_THETA * nR);
  for (let k = 0; k < e.n; k++) {
    const x = e.x[k];
    const y = e.y[k];
    const tb = Math.round((e.th[k] / Math.PI) * N_THETA);
    for (let d = -spread; d <= spread; d++) {
      const t = (tb + d + N_THETA) % N_THETA;
      const r = Math.round(x * COS[t] + y * SIN[t]) + diag;
      acc[t * nR + r]++;
    }
  }
  // local maxima (3×5 neighbourhood), then greedy suppression
  const cands: Peak[] = [];
  const minVotes = 14;
  for (let t = 0; t < N_THETA; t++) {
    for (let r = 2; r < nR - 2; r++) {
      const v = acc[t * nR + r];
      if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -1; dt <= 1 && isMax; dt++) {
        const tt = (t + dt + N_THETA) % N_THETA;
        for (let dr = -2; dr <= 2; dr++) {
          if (!dt && !dr) continue;
          const u = acc[tt * nR + r + dr];
          if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) cands.push({ t, rho: r - diag, votes: v });
    }
  }
  cands.sort((a, b) => b.votes - a.votes);
  const out: Peak[] = [];
  for (const c of cands) {
    if (out.length >= maxPeaks) break;
    const near = out.some((p) => {
      const wrapped = Math.abs(p.t - c.t) > N_THETA / 2;
      return angDiffBins(p.t, c.t) <= 3 && Math.abs(p.rho - (wrapped ? -c.rho : c.rho)) <= 4;
    });
    if (!near) out.push(c);
  }
  return out;
}

/** Runs of edge pixels along a Hough line → segments. */
function segmentsOnLine(e: Edges, p: Peak, minLen: number, maxGap: number): Seg[] {
  const c = COS[p.t];
  const s = SIN[p.t];
  const th = (p.t * Math.PI) / N_THETA;
  const ts: number[] = [];
  for (let k = 0; k < e.n; k++) {
    const d = e.x[k] * c + e.y[k] * s - p.rho;
    if (d > 1.6 || d < -1.6) continue;
    let da = Math.abs(e.th[k] - th);
    if (da > Math.PI / 2) da = Math.PI - da;
    if (da > 0.12) continue; // 7°: pixels of a slightly bent neighbouring arm do not join this line
    ts.push(-e.x[k] * s + e.y[k] * c);
  }
  if (ts.length < 6) return [];
  ts.sort((a, b) => a - b);
  const out: Seg[] = [];
  let start = 0;
  const emit = (i0: number, i1: number) => {
    const t0 = ts[i0];
    const t1 = ts[i1];
    const len = t1 - t0;
    const support = i1 - i0 + 1;
    if (len < minLen || support < len * 0.45) return;
    out.push({ x0: p.rho * c - t0 * s, y0: p.rho * s + t0 * c, x1: p.rho * c - t1 * s, y1: p.rho * s + t1 * c, len, support });
  };
  for (let i = 1; i < ts.length; i++) {
    if (ts[i] - ts[i - 1] > maxGap) {
      emit(start, i - 1);
      start = i;
    }
  }
  emit(start, ts.length - 1);
  return out;
}

function dirOf(sg: Seg): [number, number] {
  const dx = sg.x1 - sg.x0;
  const dy = sg.y1 - sg.y0;
  const l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}

/** Acute angle between two undirected segments, degrees in [0, 90]. */
function lineAngle(a: Seg, b: Seg): number {
  const [ax, ay] = dirOf(a);
  const [bx, by] = dirOf(b);
  return Math.acos(Math.min(1, Math.abs(ax * bx + ay * by))) * DEG;
}

function distPointLine(px: number, py: number, sg: Seg): number {
  const [dx, dy] = dirOf(sg);
  return Math.abs((px - sg.x0) * dy - (py - sg.y0) * dx);
}

/** Fits one segment through several (length-weighted PCA of their endpoints). */
function fuse(list: Seg[]): Seg {
  let sw = 0;
  let mx = 0;
  let my = 0;
  for (const s of list) {
    for (const [x, y] of [
      [s.x0, s.y0],
      [s.x1, s.y1],
    ]) {
      mx += x * s.len;
      my += y * s.len;
      sw += s.len;
    }
  }
  mx /= sw;
  my /= sw;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const s of list) {
    // sample each segment along its length so long pieces dominate the direction
    for (let k = 0; k <= 4; k++) {
      const x = s.x0 + ((s.x1 - s.x0) * k) / 4 - mx;
      const y = s.y0 + ((s.y1 - s.y0) * k) / 4 - my;
      sxx += x * x * s.len;
      sxy += x * y * s.len;
      syy += y * y * s.len;
    }
  }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  let t0 = Infinity;
  let t1 = -Infinity;
  let support = 0;
  for (const s of list) {
    support += s.support;
    for (const [x, y] of [
      [s.x0, s.y0],
      [s.x1, s.y1],
    ]) {
      const t = (x - mx) * dx + (y - my) * dy;
      t0 = Math.min(t0, t);
      t1 = Math.max(t1, t);
    }
  }
  return { x0: mx + dx * t0, y0: my + dy * t0, x1: mx + dx * t1, y1: my + dy * t1, len: t1 - t0, support };
}

function projT(sg: Seg, x: number, y: number): number {
  const [dx, dy] = dirOf(sg);
  return (x - sg.x0) * dx + (y - sg.y0) * dy;
}

/**
 * Groups segments into arms: parallel, overlapping, close (the two edges of one rod) and
 * collinear pieces separated by a gap (a rod passing behind a hand).
 */
export function mergeArms(segs: Seg[], thick: number): Seg[] {
  const sorted = [...segs].sort((a, b) => b.len - a.len);
  const groups: Seg[][] = [];
  const fused: Seg[] = [];
  for (const sg of sorted) {
    let joined = false;
    for (let g = 0; g < groups.length; g++) {
      const arm = fused[g];
      if (lineAngle(arm, sg) > 4) continue;
      const mxp = (sg.x0 + sg.x1) / 2;
      const myp = (sg.y0 + sg.y1) / 2;
      const off = distPointLine(mxp, myp, arm);
      const ta = projT(arm, sg.x0, sg.y0);
      const tb = projT(arm, sg.x1, sg.y1);
      const lo = Math.min(ta, tb);
      const hi = Math.max(ta, tb);
      const overlap = Math.min(hi, arm.len) - Math.max(lo, 0);
      const parallelEdge = off <= thick && overlap >= -2;
      const gap = lo > arm.len ? lo - arm.len : hi < 0 ? -hi : 0;
      const collinear = off <= 3.5 && gap <= Math.max(25, 0.6 * Math.max(arm.len, sg.len)) && lineAngle(arm, sg) <= 3;
      if (parallelEdge || collinear) {
        groups[g].push(sg);
        fused[g] = fuse(groups[g]);
        joined = true;
        break;
      }
    }
    if (!joined) {
      groups.push([sg]);
      fused.push(sg);
    }
  }
  return fused.map((f, g) => ({ ...f, parts: groups[g] }));
}

/**
 * If the vertex falls inside an arm, the arm either really continues through it (a cross: not a
 * bend) or picked up a short unrelated piece on the far side (clutter, the other arm's edge).
 * Drop such pieces when they are a small share of the arm; otherwise return null.
 */
function trimAt(arm: Seg, v: [number, number], overlap: number): Seg | null {
  const tv = projT(arm, v[0], v[1]);
  // near a shallow bend the two arms' edges overlap for a while: allow that much overshoot
  const allow = Math.max(0.15 * arm.len, Math.min(0.4 * arm.len, overlap));
  if (tv <= allow || tv >= arm.len - allow) return arm;
  const parts = arm.parts ?? [arm];
  const side = (p: Seg) => (projT(arm, (p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2) < tv ? -1 : 1);
  const lenOn = (sd: number) => parts.filter((p) => side(p) === sd).reduce((a, p) => a + p.len, 0);
  const keep = lenOn(-1) >= lenOn(1) ? -1 : 1;
  const kept = parts.filter((p) => side(p) === keep);
  const dropped = parts.length - kept.length;
  if (!dropped || lenOn(-keep) > 0.35 * lenOn(keep)) return null;
  const f = fuse(kept);
  const t2 = projT(f, v[0], v[1]);
  const allow2 = Math.max(0.15 * f.len, Math.min(0.4 * f.len, overlap));
  return t2 > allow2 && t2 < f.len - allow2 ? null : { ...f, parts: kept };
}

function intersect(a: Seg, b: Seg): [number, number] | null {
  const [adx, ady] = dirOf(a);
  const [bdx, bdy] = dirOf(b);
  const den = adx * bdy - ady * bdx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((b.x0 - a.x0) * bdy - (b.y0 - a.y0) * bdx) / den;
  return [a.x0 + adx * t, a.y0 + ady * t];
}

/** Far end of a segment from a point, and the distance from the point to the near end. */
function ends(sg: Seg, v: [number, number]): { far: [number, number]; gap: number; tv: number } {
  const d0 = Math.hypot(sg.x0 - v[0], sg.y0 - v[1]);
  const d1 = Math.hypot(sg.x1 - v[0], sg.y1 - v[1]);
  return d0 > d1 ? { far: [sg.x0, sg.y0], gap: d1, tv: projT(sg, v[0], v[1]) } : { far: [sg.x1, sg.y1], gap: d0, tv: projT(sg, v[0], v[1]) };
}

/** Full pipeline on one frame. Returns null when no rod is visible. */
export function measureBend(img: GrayImage, opts: DetectOptions = {}): BendMeasure | null {
  const e = edgePixels(img, opts);
  if (e.n < 20) return null;
  const peaks = houghPeaks(e, img.w, img.h);
  const base = Math.min(img.w, img.h);
  const minArm = (opts.minArmFrac ?? 0.12) * base;
  let segs: Seg[] = [];
  for (const p of peaks) segs.push(...segmentsOnLine(e, p, Math.max(10, minArm * 0.4), Math.max(5, base * 0.025)));
  if (!segs.length) return null;
  const thick = Math.max(6, base * 0.08);
  segs = mergeArms(segs, thick);
  const arms = segs.filter((s) => s.len >= minArm).sort((a, b) => b.len - a.len).slice(0, 8);
  if (!arms.length) return null;

  // best bent pair: two arms whose lines meet near one end of each
  let best: { score: number; m: BendMeasure } | null = null;
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      if (lineAngle(arms[i], arms[j]) < 4) continue;
      if (Math.min(arms[i].len, arms[j].len) < 0.25 * Math.max(arms[i].len, arms[j].len)) continue;
      const v0 = intersect(arms[i], arms[j]);
      if (!v0) continue;
      // the vertex must lie beyond (or at) an end, not in the middle of an arm (that is a cross)
      const overlap = (thick + 4) / Math.sin(lineAngle(arms[i], arms[j]) / DEG);
      const a = trimAt(arms[i], v0, overlap);
      const b = a && trimAt(arms[j], v0, overlap);
      if (!a || !b) continue;
      const v = intersect(a, b) ?? v0;
      const ea = ends(a, v);
      const eb = ends(b, v);
      const tolA = Math.max(12, 0.35 * a.len);
      const tolB = Math.max(12, 0.35 * b.len);
      if (ea.gap > tolA || eb.gap > tolB) continue;
      const ax = ea.far[0] - v[0];
      const ay = ea.far[1] - v[1];
      const bx = eb.far[0] - v[0];
      const by = eb.far[1] - v[1];
      const inside = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by))))) * DEG;
      // a "bend" past 150° would fold the rod back on itself: two edges of one rod, not a bend
      if (inside < 30) continue;
      const score = a.len + b.len - 0.5 * (ea.gap + eb.gap);
      if (!best || score > best.score) {
        const density = Math.min(1, (a.support + b.support) / (2 * (a.len + b.len)));
        best = {
          score,
          m: { angle: 180 - inside, vertex: v, endA: ea.far, endB: eb.far, straight: false, confidence: Math.min(1, density * Math.min(1, (a.len + b.len) / (0.6 * base))), arms: [a, b] },
        };
      }
    }
  }
  const top = arms[0];
  if (best && best.score >= 0.8 * top.len) return best.m;
  // straight rod
  const mx = (top.x0 + top.x1) / 2;
  const my = (top.y0 + top.y1) / 2;
  return {
    angle: 0,
    vertex: [mx, my],
    endA: [top.x0, top.y0],
    endB: [top.x1, top.y1],
    straight: true,
    confidence: Math.min(1, (top.support / (2 * top.len)) * Math.min(1, top.len / (0.5 * base))),
    arms: [top],
  };
}

/**
 * Object prior from the hands: search box around both hands (the rod runs between and beyond
 * them) and a mask over the hands themselves. Landmarks are image-normalised.
 */
export function handPrior(hands: readonly HandObs[], w: number, h: number): { roi?: DetectOptions['roi']; mask?: Uint8Array } {
  if (!hands.length) return {};
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const mask = new Uint8Array(w * h);
  for (const hd of hands) {
    // hand scale: wrist → middle MCP
    const sc = Math.hypot((hd.lm[27] - hd.lm[0]) * w, (hd.lm[28] - hd.lm[1]) * h);
    const r = Math.max(3, sc * 0.32);
    for (let j = 0; j < 21; j++) {
      const cx = hd.lm[j * 3] * w;
      const cy = hd.lm[j * 3 + 1] * h;
      x0 = Math.min(x0, cx);
      y0 = Math.min(y0, cy);
      x1 = Math.max(x1, cx);
      y1 = Math.max(y1, cy);
      const r2 = r * r;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++)
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) mask[y * w + x] = 1;
    }
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  const pad = Math.max(bw, bh) * 0.7 + 0.1 * Math.min(w, h);
  return { roi: { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(w, x1 + pad), y1: Math.min(h, y1 + pad) }, mask };
}

/** RGBA → luma, optionally downscaled by the caller beforehand (drawImage into a small canvas). */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number, out?: Uint8Array): GrayImage {
  const data = out && out.length === w * h ? out : new Uint8Array(w * h);
  for (let i = 0, j = 0; j < w * h; i += 4, j++) data[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  return { w, h, data };
}
