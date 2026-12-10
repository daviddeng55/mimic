/// <reference lib="webworker" />
/**
 * Hand tracking off the main thread: MediaPipe HandLandmarker (+ the rod bend detector and a
 * luma probe when asked) on camera frames, results posted back to the coach.
 *
 * Frames arrive either as a ReadableStream<VideoFrame> straight from the camera track (Chrome's
 * MediaStreamTrackProcessor: ~1 ms after capture, versus ~12 ms for requestVideoFrameCallback)
 * or one at a time from the main thread. Either way detection always runs on the newest frame:
 * frames that arrive while it is busy replace each other and only the last one is processed, so
 * latency never builds up behind a slow detector.
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { RawHand } from '../core/handAssign';
import type { HandObs, Side } from '../core/types';
import { handPrior, measureBend, toGray } from './rodDetector';
import type { DetectResult, FrameExtras, FromWorker, ToWorker, WorkerBend } from './workerProtocol';

declare const self: DedicatedWorkerGlobalScope & { import?: (url: string) => Promise<void>; ModuleFactory?: unknown };

// MediaPipe loads its wasm glue with importScripts, which module workers lack; it then falls back
// to `self.import(url)`. The glue is a classic script that declares `var ModuleFactory`, which an
// ES import would keep module-local, so evaluate it as a script and publish the factory.
self.import = async (url: string) => {
  const code = await (await fetch(url)).text();
  self.ModuleFactory = new Function(`${code}\n;return ModuleFactory;`)();
};

let lm: HandLandmarker | null = null;
let toMain = (t: number) => t;
let fromMain = (t: number) => t;
let lastTs = -1;
let gen = 0;
let extras: FrameExtras = { rod: false, luma: false };
const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

// latest-wins slot
type Pending = { frame: VideoFrame | ImageBitmap; captured: number; gen: number };
let pending: Pending | null = null;
let busy = false;

function offer(p: Pending): void {
  if (pending) pending.frame.close();
  pending = p;
  if (!busy) queueMicrotask(drain);
}

function drain(): void {
  if (busy) return;
  busy = true;
  try {
    while (pending) {
      const p = pending;
      pending = null;
      try {
        if (p.gen === gen && lm) post(run(p));
      } catch (e) {
        post({ type: 'error', message: (e as Error).message ?? String(e), fatal: false });
      } finally {
        p.frame.close();
      }
    }
  } finally {
    busy = false;
  }
}

function dims(f: VideoFrame | ImageBitmap): [number, number] {
  return 'displayWidth' in f ? [f.displayWidth, f.displayHeight] : [f.width, f.height];
}

function run(p: Pending): DetectResult {
  const [w, h] = dims(p.frame);
  const t0 = performance.now();
  const ts = Math.max(Math.round(t0), lastTs + 1);
  lastTs = ts;
  const r = lm!.detectForVideo(p.frame, ts);
  const hands: RawHand[] = [];
  r.landmarks.forEach((pts, i) => {
    const cat = (r.handedness ?? r.handednesses)?.[i]?.[0];
    const side: Side = cat?.categoryName === 'Left' ? 'Left' : 'Right';
    const out = new Array<number>(63);
    pts.forEach((q, k) => {
      out[k * 3] = q.x;
      out[k * 3 + 1] = q.y;
      out[k * 3 + 2] = q.z;
    });
    hands.push({ side, score: cat?.score ?? 1, lm: out });
  });
  const t1 = performance.now();
  const res: DetectResult = { type: 'result', gen: p.gen, captured: toMain(p.captured), detStart: toMain(t0), detEnd: toMain(t1), hands, width: w, height: h };
  if (extras.rod) res.bend = bend(p.frame, w, h, hands);
  if (extras.luma) res.luma = luma(p.frame);
  return res;
}

let grayCanvas: OffscreenCanvas | null = null;
function bend(frame: VideoFrame | ImageBitmap, w: number, h: number, hands: RawHand[]): WorkerBend | null {
  const gw = 320;
  const gh = Math.max(1, Math.round((gw * h) / Math.max(1, w)));
  if (!grayCanvas || grayCanvas.width !== gw || grayCanvas.height !== gh) grayCanvas = new OffscreenCanvas(gw, gh);
  const c = grayCanvas.getContext('2d', { willReadFrequently: true })!;
  c.drawImage(frame, 0, 0, gw, gh);
  const img = toGray(c.getImageData(0, 0, gw, gh).data, gw, gh);
  const seen: HandObs[] = hands.filter((x) => x.score >= 0.5);
  const m = measureBend(img, handPrior(seen, gw, gh));
  if (!m) return null;
  const n = (q: [number, number]): [number, number] => [q[0] / gw, q[1] / gh];
  return { angle: m.angle, confidence: m.confidence, vertex: n(m.vertex), endA: n(m.endA), endB: n(m.endB) };
}

let lumaCanvas: OffscreenCanvas | null = null;
function luma(frame: VideoFrame | ImageBitmap): number | undefined {
  lumaCanvas ??= new OffscreenCanvas(32, 24);
  const c = lumaCanvas.getContext('2d', { willReadFrequently: true })!;
  c.drawImage(frame, 0, 0, 32, 24);
  const d = c.getImageData(0, 0, 32, 24).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (d.length / 4);
}

async function pump(readable: ReadableStream<VideoFrame>, g: number): Promise<void> {
  const reader = readable.getReader();
  // VideoFrame.timestamp is the capture time on the browser's own clock (µs). Its offset from
  // performance.now() is constant; arrival ≥ capture, so the largest (timestamp − arrival) seen
  // is the offset to within the delivery delay (~1 ms).
  let offset = -Infinity;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      if (g !== gen) {
        value.close();
        break;
      }
      const arrived = performance.now();
      const ts = value.timestamp / 1000;
      if (ts - arrived > offset) offset = ts - arrived;
      offer({ frame: value, captured: Math.min(arrived, ts - offset), gen: g });
    }
  } catch (e) {
    if (g === gen) post({ type: 'error', message: `camera stream: ${(e as Error).message}`, fatal: false });
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  switch (m.type) {
    case 'init': {
      toMain = (t) => t + performance.timeOrigin - m.mainOrigin;
      fromMain = (t) => t - performance.timeOrigin + m.mainOrigin;
      try {
        const fileset = await FilesetResolver.forVisionTasks(m.wasmBase);
        let lastErr: unknown;
        for (const delegate of m.delegates) {
          try {
            lm = await HandLandmarker.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: m.modelUrl, delegate },
              runningMode: 'VIDEO',
              numHands: m.numHands,
              minHandDetectionConfidence: m.minConfidence,
              minHandPresenceConfidence: m.minConfidence,
              minTrackingConfidence: m.minConfidence,
            });
            post({ type: 'ready', delegate });
            return;
          } catch (e) {
            lastErr = e;
          }
        }
        throw lastErr ?? new Error('no delegate');
      } catch (e) {
        post({ type: 'error', message: (e as Error).message ?? String(e), fatal: true });
      }
      return;
    }
    case 'stream':
      gen = m.gen;
      void pump(m.readable, m.gen);
      return;
    case 'frame':
      if (m.gen < gen) {
        m.frame.close(); // posted before a stop
        return;
      }
      gen = m.gen;
      offer({ frame: m.frame, captured: fromMain(m.captured), gen: m.gen });
      return;
    case 'extras':
      extras = m.extras;
      return;
    case 'stop':
      if (m.gen >= gen) gen = m.gen + 1;
      if (pending) {
        pending.frame.close();
        pending = null;
      }
      return;
    case 'close':
      lm?.close();
      lm = null;
      self.close();
  }
};
