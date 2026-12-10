/** Blueprint-style canvas drawing: grids, hand skeletons, joint angles, dimension lines. */
import { flexionAngles, palmSize, toIsotropic } from '../core/features';
import type { HandObs } from '../core/types';

export const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

export const COLORS = {
  paper: '#0b2540',
  ink: '#e7f0fa',
  ink2: '#a9c3dd',
  ink3: '#6f90b2',
  expert: '#5fd0ff',
  attn: '#ffc15e',
  good: '#7fe0a6',
  bad: '#ff8a70',
  gridMinor: 'rgba(150,190,235,0.07)',
  gridMajor: 'rgba(150,190,235,0.16)',
};

export const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';

/** Maps image-normalised (x, y) to canvas pixels; `mirror` flips horizontally (selfie view). */
export interface View {
  w: number;
  h: number;
  mirror: boolean;
  /** device pixel ratio already applied to w/h; text sizes multiply by this */
  dpr: number;
}

export function px(v: View, x: number, y: number): [number, number] {
  return [(v.mirror ? 1 - x : x) * v.w, y * v.h];
}

export function drawGrid(ctx: CanvasRenderingContext2D, v: View, cell = 24, alpha = 1): void {
  const c = cell * v.dpr;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1;
  for (let k = 0, x = 0; x <= v.w; x += c, k++) {
    ctx.strokeStyle = k % 5 === 0 ? COLORS.gridMajor : COLORS.gridMinor;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, v.h);
    ctx.stroke();
  }
  for (let k = 0, y = 0; y <= v.h; y += c, k++) {
    ctx.strokeStyle = k % 5 === 0 ? COLORS.gridMajor : COLORS.gridMinor;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y) + 0.5);
    ctx.lineTo(v.w, Math.round(y) + 0.5);
    ctx.stroke();
  }
  ctx.restore();
}

/** Edge ruler with tick marks and normalised coordinates, like a drawing border. */
export function drawRulers(ctx: CanvasRenderingContext2D, v: View): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(205,225,248,0.45)';
  ctx.fillStyle = 'rgba(205,225,248,0.6)';
  ctx.font = `${9 * v.dpr}px ${MONO}`;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 20; i++) {
    const x = (i / 20) * v.w;
    const len = (i % 5 === 0 ? 9 : 4) * v.dpr;
    ctx.beginPath();
    ctx.moveTo(x, v.h);
    ctx.lineTo(x, v.h - len);
    ctx.stroke();
    if (i % 5 === 0 && i > 0 && i < 20) ctx.fillText((i / 20).toFixed(2), x + 3 * v.dpr, v.h - 4 * v.dpr);
  }
  for (let i = 0; i <= 20; i++) {
    const y = (i / 20) * v.h;
    const len = (i % 5 === 0 ? 9 : 4) * v.dpr;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(len, y);
    ctx.stroke();
  }
  ctx.restore();
}

export interface HandStyle {
  color: string;
  alpha?: number;
  width?: number;
  dash?: number[];
  joints?: boolean;
  /** fill the palm polygon lightly */
  fill?: boolean;
}

export function drawHand(ctx: CanvasRenderingContext2D, lm: ArrayLike<number>, v: View, st: HandStyle): void {
  ctx.save();
  ctx.globalAlpha = st.alpha ?? 1;
  ctx.strokeStyle = st.color;
  ctx.fillStyle = st.color;
  ctx.lineWidth = (st.width ?? 1.5) * v.dpr;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (st.dash) ctx.setLineDash(st.dash.map((d) => d * v.dpr));
  const P = (i: number) => px(v, lm[i * 3], lm[i * 3 + 1]);
  if (st.fill) {
    ctx.save();
    ctx.globalAlpha = (st.alpha ?? 1) * 0.12;
    ctx.beginPath();
    for (const [k, i] of [0, 1, 5, 9, 13, 17].entries()) {
      const [x, y] = P(i);
      if (k) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  for (const [a, b] of HAND_CONNECTIONS) {
    const [x1, y1] = P(a);
    const [x2, y2] = P(b);
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  if (st.joints !== false) {
    ctx.setLineDash([]);
    const r = 2.2 * v.dpr;
    for (let i = 0; i < 21; i++) {
      const [x, y] = P(i);
      ctx.beginPath();
      if (i === 0) {
        // wrist: open square
        ctx.strokeRect(x - r * 1.6, y - r * 1.6, r * 3.2, r * 3.2);
      } else if (i % 4 === 0) {
        ctx.arc(x, y, r * 1.1, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

/** Label text with a paper-coloured backing so it stays readable over video. */
export function tag(ctx: CanvasRenderingContext2D, v: View, x: number, y: number, text: string, color: string, size = 10): void {
  ctx.save();
  ctx.font = `500 ${size * v.dpr}px ${MONO}`;
  const w = ctx.measureText(text).width;
  const pad = 3 * v.dpr;
  ctx.fillStyle = 'rgba(7,26,46,0.78)';
  ctx.fillRect(x - pad, y - size * v.dpr - pad + 2 * v.dpr, w + pad * 2, size * v.dpr + pad * 2 - 1 * v.dpr);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

const ANGLE_JOINTS = [
  { joint: 6, k: 4, name: 'IDX' }, // index PIP
  { joint: 10, k: 7, name: 'MID' }, // middle PIP
  { joint: 3, k: 2, name: 'THB' }, // thumb IP
];

/** Small arcs + degree labels at the index/middle PIP and thumb IP joints. */
export function drawJointAngles(ctx: CanvasRenderingContext2D, h: HandObs, aspect: number, v: View, color: string): void {
  const iso = toIsotropic(h.lm, aspect);
  // labels would pile on top of each other on a small hand
  if (palmSize(iso) * v.h < 70 * v.dpr) return;
  const ang = flexionAngles(iso);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1 * v.dpr;
  for (const a of ANGLE_JOINTS) {
    const deg = Math.round((ang[a.k] * 180) / Math.PI);
    const [x, y] = px(v, h.lm[a.joint * 3], h.lm[a.joint * 3 + 1]);
    const [x0, y0] = px(v, h.lm[(a.joint - 1) * 3], h.lm[(a.joint - 1) * 3 + 1]);
    const [x2, y2] = px(v, h.lm[(a.joint + 1) * 3], h.lm[(a.joint + 1) * 3 + 1]);
    const a0 = Math.atan2(y0 - y, x0 - x);
    const a1 = Math.atan2(y2 - y, x2 - x);
    let d = a1 - a0;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    ctx.beginPath();
    ctx.arc(x, y, 9 * v.dpr, a0, a0 + d, d < 0);
    ctx.stroke();
    const lx = x + 12 * v.dpr;
    const ly = y - 8 * v.dpr;
    ctx.beginPath();
    ctx.moveTo(x + 6 * v.dpr, y - 4 * v.dpr);
    ctx.lineTo(lx - 2 * v.dpr, ly + 2 * v.dpr);
    ctx.stroke();
    tag(ctx, v, lx, ly, `${a.name} ${deg}°`, color, 9);
  }
  ctx.restore();
}

/** Dimension line between two canvas points with end ticks, offset perpendicular by `off` px. */
export function drawDimension(ctx: CanvasRenderingContext2D, v: View, a: [number, number], b: [number, number], text: string, color: string, off = 26): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 4) return;
  const nx = (-dy / len) * off * v.dpr;
  const ny = (dx / len) * off * v.dpr;
  const A: [number, number] = [a[0] + nx, a[1] + ny];
  const B: [number, number] = [b[0] + nx, b[1] + ny];
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1 * v.dpr;
  ctx.globalAlpha = 0.9;
  // extension lines
  ctx.setLineDash([2 * v.dpr, 3 * v.dpr]);
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(A[0] + nx * 0.15, A[1] + ny * 0.15);
  ctx.moveTo(b[0], b[1]);
  ctx.lineTo(B[0] + nx * 0.15, B[1] + ny * 0.15);
  ctx.stroke();
  ctx.setLineDash([]);
  // dimension line with arrowheads
  ctx.beginPath();
  ctx.moveTo(A[0], A[1]);
  ctx.lineTo(B[0], B[1]);
  ctx.stroke();
  const ux = dx / len;
  const uy = dy / len;
  const ah = 6 * v.dpr;
  for (const [P, s] of [
    [A, 1],
    [B, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(P[0], P[1]);
    ctx.lineTo(P[0] + s * (ux * ah - uy * ah * 0.35), P[1] + s * (uy * ah + ux * ah * 0.35));
    ctx.moveTo(P[0], P[1]);
    ctx.lineTo(P[0] + s * (ux * ah + uy * ah * 0.35), P[1] + s * (uy * ah - ux * ah * 0.35));
    ctx.stroke();
  }
  ctx.restore();
  const mx = (A[0] + B[0]) / 2;
  const my = (A[1] + B[1]) / 2;
  ctx.save();
  ctx.font = `500 ${10 * v.dpr}px ${MONO}`;
  const tw = ctx.measureText(text).width;
  ctx.restore();
  tag(ctx, v, mx - tw / 2, my + 4 * v.dpr, text, color, 10);
}

/** Bounding box with corner ticks and a side/size caption. */
export function drawHandBox(ctx: CanvasRenderingContext2D, h: HandObs, v: View, color: string, caption: string): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < 21; i++) {
    const [x, y] = px(v, h.lm[i * 3], h.lm[i * 3 + 1]);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const p = 10 * v.dpr;
  x0 -= p;
  y0 -= p;
  x1 += p;
  y1 += p;
  const t = 8 * v.dpr;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 1 * v.dpr;
  ctx.beginPath();
  for (const [cx, cy, sx, sy] of [
    [x0, y0, 1, 1],
    [x1, y0, -1, 1],
    [x0, y1, 1, -1],
    [x1, y1, -1, -1],
  ]) {
    ctx.moveTo(cx + sx * t, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * t);
  }
  ctx.stroke();
  ctx.restore();
  tag(ctx, v, x0, y0 - 5 * v.dpr, caption, color, 9);
}

/** Palm-unit distance between the two hands' wrists (for the dimension label). */
export function interWristPU(a: HandObs, b: HandObs, aspect: number): number {
  const pa = toIsotropic(a.lm, aspect);
  const pb = toIsotropic(b.lm, aspect);
  const s = (palmSize(pa) + palmSize(pb)) / 2;
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) / s;
}

/** Sizes a canvas to its CSS box × devicePixelRatio; returns the View. Pass `size` to skip reading layout. */
export function fitCanvas(c: HTMLCanvasElement, aspect: number, mirror: boolean, size?: { w: number; h: number }): View {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // `size` (from a ResizeObserver) avoids a layout read on every frame
  const cssW = (size ? size.w : c.clientWidth) || 640;
  // use the laid-out height when there is one so drawing is never stretched
  const cssH = (size ? size.h : c.clientHeight) || cssW / aspect;
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return { w, h, mirror, dpr };
}

const layerCache = new Map<string, HTMLCanvasElement>();

/** Paints a static layer (grid, rulers) once per size/key and reuses it every frame. */
export function cachedLayer(key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const k = `${key}:${w}x${h}`;
  let c = layerCache.get(k);
  if (!c) {
    if (layerCache.size > 8) layerCache.clear();
    c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    paint(c.getContext('2d')!);
    layerCache.set(k, c);
  }
  return c;
}

/**
 * A correction arrow (core/arrow.ts): a heavy amber arrow from the learner's hand part to the
 * ghost's, or a turn arrow around a hand, with its label at the head. Pulses with `phase` (0..1).
 */
export function drawCorrection(ctx: CanvasRenderingContext2D, v: View, a: import('../core/arrow').Arrow, phase = 0): void {
  const color = COLORS.attn;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const lw = (3 + 1.5 * Math.sin(phase * Math.PI * 2) ** 2) * v.dpr;
  ctx.lineWidth = lw;
  const head = (x: number, y: number, ang: number) => {
    const s = 11 * v.dpr;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - s * Math.cos(ang - 0.45), y - s * Math.sin(ang - 0.45));
    ctx.lineTo(x - s * Math.cos(ang + 0.45), y - s * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
  };
  let lx: number;
  let ly: number;
  if (a.kind === 'turn') {
    const [cx, cy] = px(v, a.from[0], a.from[1]);
    const r = (a.radius ?? 0.08) * v.h;
    const a0 = -Math.PI * 0.85;
    const a1 = Math.PI * 0.35;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r * 0.45, 0, a0, a1);
    ctx.stroke();
    const ex = cx + r * Math.cos(a1);
    const ey = cy + r * 0.45 * Math.sin(a1);
    head(ex, ey, a1 + Math.PI / 2 - 0.2);
    lx = cx + r + 6 * v.dpr;
    ly = cy - r * 0.45;
  } else {
    const [x0, y0] = px(v, a.from[0], a.from[1]);
    const [x1, y1] = px(v, a.to[0], a.to[1]);
    const ang = Math.atan2(y1 - y0, x1 - x0);
    // a small ring where the correction starts, then the shaft and head
    ctx.lineWidth = 1.5 * v.dpr;
    ctx.beginPath();
    ctx.arc(x0, y0, 7 * v.dpr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0 + 9 * v.dpr * Math.cos(ang), y0 + 9 * v.dpr * Math.sin(ang));
    ctx.lineTo(x1 - 6 * v.dpr * Math.cos(ang), y1 - 6 * v.dpr * Math.sin(ang));
    ctx.stroke();
    head(x1, y1, ang);
    lx = x1 + 8 * v.dpr;
    ly = y1 - 6 * v.dpr;
  }
  ctx.restore();
  tag(ctx, v, lx, ly, a.label, color, 11);
}
