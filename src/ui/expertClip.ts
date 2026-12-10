/**
 * The expert performing one step: the tutorial's own video clip when the pack kept it, else the
 * expert's skeleton animated on graph paper. Loops (side panel) or plays once (Watch on stage).
 *
 * Landmarks are drawn from the pack *as recorded* so they sit exactly on the video's pixels;
 * `flip` mirrors video and skeleton together (selfie view, left-handed coaching).
 */
import type { HandFrame, HandObs, SkillPack } from '../core/types';
import { packAspect } from '../core/skillpack';
import { cachedLayer, COLORS, drawGrid, drawHand, fitCanvas } from './draw';
import { h } from './dom';

export interface ClipOptions {
  /** draw the expert's landmarks over the video */
  skeleton?: boolean;
  /** 1 or 0.5 */
  speed?: number;
  /** small grid cell for the inset, larger on stage */
  grid?: number;
  label?: string;
}

/** seconds the last pose is held before the loop restarts */
const HOLD = 0.6;

export class ExpertClip {
  readonly el: HTMLElement;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private pack: SkillPack | null = null;
  private url: string | null = null;
  private step = 0;
  private flip = false;
  private speed: number;
  private skeleton: boolean;
  private raf = 0;
  private mode: 'loop' | 'once' | 'idle' = 'idle';
  private onceDone: (() => void) | null = null;
  private holdUntil = 0;
  private clock0 = performance.now();
  private lastKey = '';
  private progressEl: HTMLElement;

  constructor(private readonly opts: ClipOptions = {}) {
    this.speed = opts.speed ?? 1;
    this.skeleton = opts.skeleton ?? true;
    this.video = h('video', { class: 'clip-video', muted: true, playsinline: true, preload: 'auto', 'aria-hidden': 'true' });
    this.video.muted = true;
    this.canvas = h('canvas', { class: 'clip-canvas', role: 'img', 'aria-label': opts.label ?? 'The expert performing this step' });
    this.progressEl = h('i');
    this.el = h('div', { class: 'clip' }, this.video, this.canvas, h('div', { class: 'clip-progress' }, this.progressEl));
  }

  /** The pack as recorded, and its video (object URL) if there is one. */
  setSource(pack: SkillPack, url: string | null): void {
    const same = this.pack?.id === pack.id && this.url === url;
    this.pack = pack;
    if (!same) {
      this.url = url;
      if (url) this.video.src = url;
      else {
        this.video.removeAttribute('src');
        this.video.load();
      }
      this.video.hidden = !url;
      this.el.style.aspectRatio = String(packAspect(pack));
      this.restart();
    }
  }

  get hasVideo(): boolean {
    return !!this.url;
  }

  setStep(i: number): void {
    if (i === this.step) return;
    this.step = i;
    this.restart();
  }

  setFlip(f: boolean): void {
    if (f === this.flip) return;
    this.flip = f;
    this.video.classList.toggle('mirrored', f);
  }

  setSpeed(x: number): void {
    this.speed = x;
    this.video.playbackRate = x;
  }

  setSkeleton(on: boolean): void {
    this.skeleton = on;
  }

  /** Loops the current step. */
  loop(): void {
    this.mode = 'loop';
    this.onceDone = null;
    this.restart();
    this.tick();
  }

  /** Plays the current step once from its start; `done` runs when it ends. */
  playOnce(done: () => void): void {
    this.mode = 'once';
    this.onceDone = done;
    this.restart();
    this.tick();
  }

  stop(): void {
    this.mode = 'idle';
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.video.pause();
  }

  destroy(): void {
    this.stop();
    this.video.removeAttribute('src');
    this.video.load();
  }

  /** [start, end] of the current step in source seconds. */
  private range(): [number, number] | null {
    const p = this.pack;
    if (!p) return null;
    const s = p.steps[Math.min(this.step, p.steps.length - 1)];
    if (!s || s.end <= s.start) return null;
    const a = p.frames[s.start]?.t ?? s.start / p.fps;
    const b = p.frames[s.end - 1]?.t ?? (s.end - 1) / p.fps;
    return [a, b];
  }

  private restart(): void {
    this.holdUntil = 0;
    this.clock0 = performance.now();
    this.lastKey = '';
    const r = this.range();
    if (this.url && r) {
      this.video.playbackRate = this.speed;
      this.video.currentTime = r[0];
      if (this.mode !== 'idle') void this.video.play().catch(() => undefined);
    }
  }

  /** Current position in source seconds. */
  private now(r: [number, number]): number {
    if (this.url) return this.video.currentTime;
    const el = ((performance.now() - this.clock0) / 1000) * this.speed;
    return Math.min(r[1], r[0] + el);
  }

  private tick = (): void => {
    if (this.mode === 'idle') return;
    this.raf = requestAnimationFrame(this.tick);
    const r = this.range();
    if (!r) {
      this.draw(null, 0);
      return;
    }
    const t = this.now(r);
    const atEnd = t >= r[1] - 1e-3;
    const nowMs = performance.now();
    if (atEnd) {
      if (!this.holdUntil) {
        this.holdUntil = nowMs + (HOLD * 1000) / Math.max(0.25, this.speed);
        if (this.url) this.video.pause();
      } else if (nowMs >= this.holdUntil) {
        if (this.mode === 'once') {
          const d = this.onceDone;
          this.stop();
          d?.();
          return;
        }
        this.restart();
        return;
      }
    } else if (this.url && t < r[0] - 0.25) {
      this.video.currentTime = r[0]; // seeking elsewhere (a step change racing the video)
    }
    this.draw(t, Math.max(0, Math.min(1, (t - r[0]) / Math.max(1e-3, r[1] - r[0]))));
  };

  private draw(t: number | null, prog: number): void {
    const p = this.pack;
    if (!p) return;
    const fi = t === null ? -1 : Math.max(0, Math.min(p.frames.length - 1, Math.round(t * p.fps)));
    const key = `${p.id}:${this.step}:${fi}:${this.flip}:${this.skeleton}:${this.canvas.clientWidth}x${this.canvas.clientHeight}`;
    this.progressEl.style.width = `${prog * 100}%`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const a = packAspect(p);
    const v = fitCanvas(this.canvas, a, this.flip);
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, v.w, v.h);
    if (!this.url) {
      ctx.drawImage(
        cachedLayer(`clip-paper-${this.opts.grid ?? 16}`, v.w, v.h, (c) => {
          c.fillStyle = COLORS.paper;
          c.fillRect(0, 0, v.w, v.h);
          drawGrid(c, v, this.opts.grid ?? 16);
        }),
        0,
        0,
      );
    }
    const f = fi >= 0 ? p.frames[fi] : undefined;
    if (!f) return;
    if (this.url) {
      if (this.skeleton) for (const hd of f.hands) drawHand(ctx, hd.lm, v, { color: COLORS.expert, width: 1.4, alpha: 0.85, joints: false });
      return;
    }
    // no video: crop to the step's hands so the motion is readable
    const s = p.steps[Math.min(this.step, p.steps.length - 1)];
    const box = handsBox(p.frames.slice(s.start, s.end));
    const map = (hd: HandObs) => {
      const lm = hd.lm.slice();
      for (let j = 0; j < 21; j++) {
        lm[j * 3] = (lm[j * 3] - box.cx) * box.zoom + 0.5;
        lm[j * 3 + 1] = (lm[j * 3 + 1] - box.cy) * box.zoom + 0.5;
      }
      return lm;
    };
    for (const hd of f.hands) drawHand(ctx, map(hd), v, { color: COLORS.expert, width: 1.6, fill: true });
  }
}

/** Centre and zoom that frame every hand of a step inside the clip. */
export function handsBox(frames: readonly HandFrame[]): { cx: number; cy: number; zoom: number } {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const f of frames)
    for (const hd of f.hands)
      for (let j = 0; j < 21; j++) {
        x0 = Math.min(x0, hd.lm[j * 3]);
        x1 = Math.max(x1, hd.lm[j * 3]);
        y0 = Math.min(y0, hd.lm[j * 3 + 1]);
        y1 = Math.max(y1, hd.lm[j * 3 + 1]);
      }
  if (x1 <= x0) return { cx: 0.5, cy: 0.5, zoom: 1 };
  const zoom = Math.min(3, 0.82 / Math.max(x1 - x0, y1 - y0));
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, zoom };
}
