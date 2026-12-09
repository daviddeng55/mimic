/**
 * Calibration overlay for the coach stage: a guide zone drawn on the canvas, a live checklist,
 * and a measurement schedule when done.
 */
import { CAL_MESSAGES, Calibrator, calibrationNotes, type CalIssue, type Calibration } from '../core/calibration';
import { boneRatios, medianRatios } from '../core/retarget';
import type { HandObs, SkillPack } from '../core/types';
import { h } from './dom';
import { COLORS, MONO, tag, type View } from './draw';

const CHECKS: { key: string; label: string; issues: CalIssue[] }[] = [
  { key: 'hands', label: 'Both hands in view', issues: ['no-hands', 'one-hand'] },
  { key: 'open', label: 'Hands open, fingers spread', issues: ['closed'] },
  { key: 'frame', label: 'Framed: centred, not too near or far', issues: ['too-far', 'too-close', 'off-centre'] },
  { key: 'still', label: 'Holding still', issues: ['moving'] },
  { key: 'light', label: 'Enough light', issues: ['dark'] },
];

/** Index-finger length (sum of its 3 bones, palm units) — a readable summary of proportions. */
function fingerLen(r: number[]): number {
  return r[5] + r[6] + r[7];
}

export class CalibrationPanel {
  readonly el: HTMLElement;
  private cal = new Calibrator();
  private items = new Map<string, HTMLElement>();
  private meter: HTMLElement;
  private msg: HTMLElement;
  private body: HTMLElement;
  private result: Calibration | null = null;
  private lastSeenHands = false;

  constructor(
    private readonly opts: {
      pack: SkillPack;
      onUse: (c: Calibration) => void;
      onCancel: () => void;
      source: 'camera' | 'demo';
    },
  ) {
    this.meter = h('div', { class: 'meter expert' }, h('i'));
    this.msg = h('div', { class: 'cal-msg', 'aria-live': 'polite' }, 'Hold both hands up, open, palms towards the camera.');
    const list = h(
      'ul',
      { class: 'cal-list' },
      ...CHECKS.map((c) => {
        const li = h('li', { 'data-state': 'wait' }, h('i'), c.label);
        this.items.set(c.key, li);
        return li;
      }),
    );
    this.body = h('div', {}, list, this.meter, this.msg);
    this.el = h(
      'section',
      { class: 'cal-panel frame', role: 'dialog', 'aria-label': 'Calibration' },
      h('div', { class: 'frame-head' }, h('span', { class: 'label' }, 'CALIBRATION — ', h('b', {}, opts.source === 'demo' ? 'synthetic hands' : '3 seconds')), h('button', { class: 'btn small', onclick: () => opts.onCancel() }, 'Cancel')),
      this.body,
    );
  }

  get done(): boolean {
    return this.result !== null;
  }

  push(hands: HandObs[], t: number, aspect: number, brightness?: number): void {
    if (this.result) return;
    this.lastSeenHands = hands.length > 0;
    const st = this.cal.push({ t, hands }, aspect, brightness);
    (this.meter.firstElementChild as HTMLElement).style.width = `${st.progress * 100}%`;
    for (const c of CHECKS) {
      const bad = st.issues.some((i) => c.issues.includes(i));
      const li = this.items.get(c.key)!;
      li.dataset.state = st.done || (!bad && hands.length === 2) ? 'ok' : bad ? 'bad' : 'wait';
    }
    if (brightness === undefined) this.items.get('light')!.dataset.state = 'na';
    this.msg.textContent = st.issues.length ? CAL_MESSAGES[st.issues[0]] : st.progress > 0 ? `Hold it… ${Math.ceil((1 - st.progress) * this.cal.opts.needSec)} s` : 'Hold both hands up, open, palms towards the camera.';
    if (st.done) this.finish();
  }

  private finish(): void {
    const r = this.cal.result();
    if (!r) return;
    this.result = r;
    const { notes } = calibrationNotes(r);
    // compare the learner's index finger with the expert's
    const exp = this.opts.pack.frames.flatMap((f) => f.hands).slice(0, 400);
    const aspect = this.opts.pack.source.width / this.opts.pack.source.height;
    const expRatios = medianRatios(exp.map((hd) => boneRatios(hd.lm, aspect)));
    const mine = r.bones.Right ?? r.bones.Left;
    const diff = expRatios && mine ? (fingerLen(mine) / fingerLen(expRatios) - 1) * 100 : NaN;
    const row = (k: string, v: string) => h('tr', {}, h('td', {}, k), h('td', { class: 'n mono' }, v));
    this.body.replaceChildren(
      h(
        'table',
        { class: 'spec cal-table' },
        h(
          'tbody',
          {},
          row('Hand size (palm / frame height)', `${(r.handSize * 100).toFixed(1)} %`),
          row('Fingers vs expert (index)', Number.isFinite(diff) ? `${diff >= 0 ? '+' : ''}${diff.toFixed(0)} %` : '—'),
          row('Jitter at rest', `${(r.jitter * 100).toFixed(1)} % palm`),
          row('Left/right labels', r.swapped ? 'mirrored' : 'as expected'),
          row('Both hands detected', `${Math.round(r.detectRate * 100)} %`),
          row('Light (mean luma)', r.brightness === null ? 'n/a' : `${r.brightness} / 255`),
        ),
      ),
      h('p', { class: 'cal-note' }, Number.isFinite(diff) && Math.abs(diff) >= 4 ? `The expert's hands will be redrawn with your proportions, so you are scored on the pose, not your anatomy.` : 'Your proportions are close to the expert’s.'),
      ...notes.map((n) => h('p', { class: 'cal-note warn' }, n)),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => this.opts.onUse(r) }, 'Use calibration'), h('button', { class: 'btn', onclick: () => this.redo() }, 'Redo')),
    );
  }

  private redo(): void {
    this.cal = new Calibrator();
    this.result = null;
    for (const li of this.items.values()) li.dataset.state = 'wait';
    (this.meter.firstElementChild as HTMLElement).style.width = '0%';
    this.body.replaceChildren(h('ul', { class: 'cal-list' }, ...this.items.values()), this.meter, this.msg);
  }

  /** Guide zone with corner marks; filled green while the still window is collecting. */
  draw(ctx: CanvasRenderingContext2D, v: View): void {
    const st = this.cal.status();
    const x0 = 0.15 * v.w;
    const x1 = 0.85 * v.w;
    const y0 = 0.12 * v.h;
    const y1 = 0.88 * v.h;
    const col = this.result || st.progress > 0 ? COLORS.good : this.lastSeenHands ? COLORS.attn : COLORS.ink2;
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = 1 * v.dpr;
    ctx.setLineDash([6 * v.dpr, 6 * v.dpr]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
    ctx.lineWidth = 2 * v.dpr;
    const t = 16 * v.dpr;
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
    // progress along the bottom edge of the zone
    ctx.fillStyle = COLORS.good;
    ctx.fillRect(x0, y1 + 4 * v.dpr, (x1 - x0) * (this.result ? 1 : st.progress), 3 * v.dpr);
    ctx.restore();
    ctx.save();
    ctx.font = `500 ${10 * v.dpr}px ${MONO}`;
    tag(ctx, v, x0 + 4 * v.dpr, y0 - 6 * v.dpr, this.result ? 'CALIBRATED' : 'CALIBRATION ZONE · BOTH HANDS OPEN, PALMS TO CAMERA', col, 10);
    ctx.restore();
  }
}
