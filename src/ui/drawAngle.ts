/**
 * Blueprint protractor for angle steps: the measured rod arms, the straight-line reference,
 * the target ray with its tolerance wedge (the "ghost" of an angle skill) and the reading.
 */
import { COLORS, MONO, px, tag, type View } from './draw';

export interface BendDrawing {
  /** image-normalised points */
  vertex: [number, number];
  endA: [number, number];
  endB: [number, number];
  /** filtered bend, degrees */
  angle: number;
  target: number;
  tol: number;
  within: boolean;
  /** 0..1 hold progress */
  hold: number;
}

const D2R = Math.PI / 180;

export function drawBend(ctx: CanvasRenderingContext2D, v: View, d: BendDrawing): void {
  const V = px(v, d.vertex[0], d.vertex[1]);
  const A = px(v, d.endA[0], d.endA[1]);
  const B = px(v, d.endB[0], d.endB[1]);
  const aA = Math.atan2(A[1] - V[1], A[0] - V[0]);
  const ref = aA + Math.PI; // the straight continuation of arm A
  const aB = Math.atan2(B[1] - V[1], B[0] - V[0]);
  let delta = aB - ref;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  const sgn = delta < 0 ? -1 : 1;
  const R = Math.min(v.w, v.h) * 0.2;
  const dpr = v.dpr;
  const at = (ang: number, r: number): [number, number] => [V[0] + Math.cos(ang) * r, V[1] + Math.sin(ang) * r];
  ctx.save();
  ctx.lineCap = 'round';

  // reference: arm A's extension through the vertex
  ctx.strokeStyle = COLORS.ink3;
  ctx.lineWidth = 1 * dpr;
  ctx.setLineDash([4 * dpr, 4 * dpr]);
  ctx.beginPath();
  ctx.moveTo(V[0], V[1]);
  ctx.lineTo(...at(ref, R * 1.35));
  ctx.stroke();
  ctx.setLineDash([]);

  // protractor scale 0..150° on the bending side
  ctx.strokeStyle = 'rgba(205,225,248,0.55)';
  ctx.fillStyle = 'rgba(205,225,248,0.7)';
  ctx.font = `${9 * dpr}px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.beginPath();
  ctx.arc(V[0], V[1], R, Math.min(ref, ref + sgn * 150 * D2R), Math.max(ref, ref + sgn * 150 * D2R));
  ctx.stroke();
  for (let deg = 0; deg <= 150; deg += 5) {
    const a = ref + sgn * deg * D2R;
    const len = (deg % 30 === 0 ? 10 : deg % 15 === 0 ? 7 : 4) * dpr;
    ctx.beginPath();
    ctx.moveTo(...at(a, R));
    ctx.lineTo(...at(a, R - len));
    ctx.stroke();
    if (deg % 30 === 0) ctx.fillText(String(deg), ...at(a, R + 11 * dpr));
  }

  // target ray and tolerance wedge (the expert's "ghost" for an angle step)
  const t0 = ref + sgn * (d.target - d.tol) * D2R;
  const t1 = ref + sgn * (d.target + d.tol) * D2R;
  ctx.fillStyle = 'rgba(95,208,255,0.18)';
  ctx.beginPath();
  ctx.moveTo(V[0], V[1]);
  ctx.arc(V[0], V[1], R * 1.25, Math.min(t0, t1), Math.max(t0, t1));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = COLORS.expert;
  ctx.lineWidth = 1.5 * dpr;
  ctx.setLineDash([6 * dpr, 4 * dpr]);
  ctx.beginPath();
  ctx.moveTo(V[0], V[1]);
  const tEnd = at(ref + sgn * d.target * D2R, R * 1.45);
  ctx.lineTo(...tEnd);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  tag(ctx, v, tEnd[0] + 6 * dpr, tEnd[1], `TARGET ${d.target}° ±${d.tol}`, COLORS.expert, 10);
  ctx.save();

  // measured bend: arc + arms
  const col = d.within ? COLORS.good : COLORS.attn;
  if (Number.isFinite(d.angle)) {
    const m = ref + sgn * d.angle * D2R;
    ctx.fillStyle = d.within ? 'rgba(127,224,166,0.22)' : 'rgba(255,193,94,0.22)';
    ctx.beginPath();
    ctx.moveTo(V[0], V[1]);
    ctx.arc(V[0], V[1], R * 0.62, Math.min(ref, m), Math.max(ref, m));
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.arc(V[0], V[1], R * 0.62, Math.min(ref, m), Math.max(ref, m));
    ctx.stroke();
  }
  ctx.strokeStyle = COLORS.ink;
  ctx.lineWidth = 3 * dpr;
  ctx.beginPath();
  ctx.moveTo(...A);
  ctx.lineTo(...V);
  ctx.lineTo(...B);
  ctx.stroke();
  // end ticks
  for (const [P, a] of [
    [A, aA],
    [B, aB],
  ] as const) {
    const nx = Math.cos(a + Math.PI / 2) * 7 * dpr;
    const ny = Math.sin(a + Math.PI / 2) * 7 * dpr;
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(P[0] - nx, P[1] - ny);
    ctx.lineTo(P[0] + nx, P[1] + ny);
    ctx.stroke();
  }
  // vertex: circle + crosshair
  ctx.lineWidth = 1.2 * dpr;
  ctx.strokeStyle = col;
  ctx.beginPath();
  ctx.arc(V[0], V[1], 6 * dpr, 0, Math.PI * 2);
  ctx.moveTo(V[0] - 11 * dpr, V[1]);
  ctx.lineTo(V[0] + 11 * dpr, V[1]);
  ctx.moveTo(V[0], V[1] - 11 * dpr);
  ctx.lineTo(V[0], V[1] + 11 * dpr);
  ctx.stroke();
  // hold progress ring
  if (d.within && d.hold > 0) {
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = COLORS.good;
    ctx.beginPath();
    ctx.arc(V[0], V[1], 15 * dpr, -Math.PI / 2, -Math.PI / 2 + d.hold * Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
  // the correction, like a pose step's arrow: along the scale from the arm to the target ray
  const miss = d.target - d.angle;
  if (Number.isFinite(d.angle) && !d.within && Math.abs(miss) > d.tol) {
    const r = R * 1.12;
    const a0 = ref + sgn * d.angle * D2R;
    const a1 = ref + sgn * (d.target - Math.sign(miss) * Math.min(d.tol, Math.abs(miss) / 3)) * D2R;
    const dir = Math.sign(a1 - a0) || 1;
    ctx.save();
    ctx.strokeStyle = COLORS.attn;
    ctx.fillStyle = COLORS.attn;
    ctx.lineWidth = 2.5 * dpr;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(V[0], V[1], r, a0, a1, dir < 0);
    ctx.stroke();
    // head, tangent to the arc at its end
    const tip = at(a1, r);
    const tan = a1 + (dir * Math.PI) / 2;
    const hl = 11 * dpr;
    ctx.beginPath();
    ctx.moveTo(tip[0] + Math.cos(tan) * 3 * dpr, tip[1] + Math.sin(tan) * 3 * dpr);
    ctx.lineTo(tip[0] - Math.cos(tan - 0.45) * hl, tip[1] - Math.sin(tan - 0.45) * hl);
    ctx.lineTo(tip[0] - Math.cos(tan + 0.45) * hl, tip[1] - Math.sin(tan + 0.45) * hl);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    const mid = at((a0 + a1) / 2, r + 16 * dpr);
    tag(ctx, v, mid[0] - 30 * dpr, mid[1], miss > 0 ? `BEND +${Math.round(miss)}°` : `EASE BACK ${Math.round(-miss)}°`, COLORS.attn, 11);
  }
  if (Number.isFinite(d.angle)) {
    const bis = ref + sgn * (d.angle / 2) * D2R;
    const p = at(bis, R * 0.62 + 30 * dpr);
    tag(ctx, v, p[0] - 22 * dpr, p[1] + 5 * dpr, `${d.angle.toFixed(1)}°`, col, 14);
  }
}

/** Static schematic of a bend target for the expert inset: straight reference, target arm, tolerance wedge. */
export function drawBendTarget(ctx: CanvasRenderingContext2D, v: View, target: number, tol: number, holdSec: number): void {
  const V: [number, number] = [v.w * 0.42, v.h * 0.68];
  const L = Math.min(v.w, v.h) * 0.42;
  const ref = 0; // pointing right
  const aB = ref - target * D2R; // bend upwards
  const dpr = v.dpr;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.fillStyle = 'rgba(95,208,255,0.16)';
  ctx.beginPath();
  ctx.moveTo(V[0], V[1]);
  ctx.arc(V[0], V[1], L * 0.9, ref - (target + tol) * D2R, ref - (target - tol) * D2R);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = COLORS.ink3;
  ctx.setLineDash([4 * dpr, 4 * dpr]);
  ctx.lineWidth = 1 * dpr;
  ctx.beginPath();
  ctx.moveTo(V[0], V[1]);
  ctx.lineTo(V[0] + L, V[1]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = COLORS.expert;
  ctx.lineWidth = 3 * dpr;
  ctx.beginPath();
  ctx.moveTo(V[0] - L * 0.8, V[1]);
  ctx.lineTo(V[0], V[1]);
  ctx.lineTo(V[0] + Math.cos(aB) * L, V[1] + Math.sin(aB) * L);
  ctx.stroke();
  ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath();
  ctx.arc(V[0], V[1], L * 0.32, Math.min(ref, aB), Math.max(ref, aB));
  ctx.stroke();
  ctx.restore();
  tag(ctx, v, V[0] + L * 0.36, V[1] - 8 * dpr, target ? `${target}° ±${tol}` : `STRAIGHT ±${tol}°`, COLORS.expert, 11);
  tag(ctx, v, 8 * dpr, v.h - 10 * dpr, `HOLD ${holdSec.toFixed(1)} S`, COLORS.ink2, 9);
}
