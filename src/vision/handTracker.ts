/**
 * MediaPipe HandLandmarker wrapper. Model and wasm are served from /public/mediapipe
 * (see scripts/setup-assets.mjs); if the model is missing we fall back to Google's public
 * model URL (free, no key). GPU delegate first, CPU if that fails.
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { RawHand } from '../core/handAssign';
import type { Side } from '../core/types';

const BASE = import.meta.env.BASE_URL;
const LOCAL_MODEL = `${BASE}mediapipe/hand_landmarker.task`;
const CDN_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type Delegate = 'GPU' | 'CPU';

export async function modelUrl(): Promise<string> {
  try {
    const r = await fetch(LOCAL_MODEL, { method: 'HEAD' });
    if (r.ok && (r.headers.get('content-type') ?? '').indexOf('html') < 0) return LOCAL_MODEL;
  } catch {
    /* fall through */
  }
  console.warn('[mimic] local hand model missing; run `npm run setup`. Using the public MediaPipe URL.');
  return CDN_MODEL;
}

export class HandTracker {
  private lastTs = -1;
  private constructor(
    private lm: HandLandmarker,
    readonly delegate: Delegate,
  ) {}

  static async create(opts: { numHands?: number; minConfidence?: number; delegates?: readonly Delegate[] } = {}): Promise<HandTracker> {
    const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
    const modelAssetPath = await modelUrl();
    const conf = opts.minConfidence ?? 0.5;
    let lastErr: unknown;
    for (const delegate of opts.delegates ?? (['GPU', 'CPU'] as const)) {
      try {
        const lm = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath, delegate },
          runningMode: 'VIDEO',
          numHands: opts.numHands ?? 2,
          minHandDetectionConfidence: conf,
          minHandPresenceConfidence: conf,
          minTrackingConfidence: conf,
        });
        return new HandTracker(lm, delegate);
      } catch (e) {
        lastErr = e;
        console.warn(`[mimic] ${delegate} delegate failed`, e);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Could not start MediaPipe HandLandmarker');
  }

  /** Detects hands. `tsMs` must increase; it is nudged forward if it does not. */
  detect(source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap, tsMs: number): RawHand[] {
    const ts = Math.max(Math.round(tsMs), this.lastTs + 1);
    this.lastTs = ts;
    const r = this.lm.detectForVideo(source, ts);
    const out: RawHand[] = [];
    r.landmarks.forEach((pts, i) => {
      const cat = (r.handedness ?? r.handednesses)?.[i]?.[0];
      const side: Side = cat?.categoryName === 'Left' ? 'Left' : 'Right';
      const lm = new Array<number>(63);
      pts.forEach((p, k) => {
        lm[k * 3] = p.x;
        lm[k * 3 + 1] = p.y;
        lm[k * 3 + 2] = p.z;
      });
      out.push({ side, score: cat?.score ?? 1, lm });
    });
    return out;
  }

  close(): void {
    this.lm.close();
  }
}
