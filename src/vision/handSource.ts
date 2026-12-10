/**
 * Main-thread side of the hand-tracking worker (see handWorker.ts).
 *
 *  - Chrome/Edge: the camera track's frames go straight to the worker as a transferred
 *    ReadableStream (MediaStreamTrackProcessor). The main thread never touches a frame.
 *  - Elsewhere: requestVideoFrameCallback grabs a VideoFrame (or ImageBitmap) and posts it,
 *    skipping frames while the worker is still busy with the previous one.
 *
 * `create()` rejects when a worker cannot run MediaPipe here; the coach then falls back to the
 * main-thread HandTracker.
 */
import { modelUrl } from './handTracker';
import type { Delegate, DetectResult, FrameExtras, FromWorker, ToWorker } from './workerProtocol';

export type SourcePath = 'worker-stream' | 'worker-push';

interface TrackProcessorCtor {
  new (init: { track: MediaStreamTrack; maxBufferSize?: number }): { readable: ReadableStream<VideoFrame> };
}

export class HandSource {
  private gen = 0;
  private track: MediaStreamTrack | null = null;
  private video: HTMLVideoElement | null = null;
  private vfc = 0;
  private raf = 0;
  private inFlight = 0;
  private onResult: ((r: DetectResult) => void) | null = null;
  private extras: FrameExtras = { rod: false, luma: false };
  path: SourcePath | null = null;
  /** last non-fatal worker error, for the HUD / console */
  lastError = '';

  private constructor(
    private worker: Worker,
    readonly delegate: Delegate,
  ) {
    worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      if (m.type === 'result') {
        if (m.gen !== this.gen) return;
        this.inFlight = 0;
        this.onResult?.(m);
      } else if (m.type === 'error') {
        this.lastError = m.message;
        this.inFlight = 0;
        console.warn('[mimic] hand worker:', m.message);
      }
    };
  }

  static async create(opts: { delegates?: Delegate[]; numHands?: number; minConfidence?: number; timeoutMs?: number } = {}): Promise<HandSource> {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new Error('no worker canvas here');
    const worker = new Worker(new URL('./handWorker.ts', import.meta.url), { type: 'module', name: 'mimic-hands' });
    const base = import.meta.env.BASE_URL;
    const init: ToWorker = {
      type: 'init',
      wasmBase: new URL(`${base}mediapipe/wasm`, location.href).href,
      modelUrl: new URL(await modelUrl(), location.href).href,
      delegates: opts.delegates ?? ['GPU', 'CPU'],
      numHands: opts.numHands ?? 2,
      minConfidence: opts.minConfidence ?? 0.5,
      mainOrigin: performance.timeOrigin,
    };
    try {
      const delegate = await new Promise<Delegate>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('hand worker did not start')), opts.timeoutMs ?? 30000);
        worker.onerror = (e) => {
          clearTimeout(timer);
          reject(new Error(e.message || 'hand worker failed to load'));
        };
        worker.onmessage = (ev: MessageEvent<FromWorker>) => {
          if (ev.data.type === 'ready') {
            clearTimeout(timer);
            resolve(ev.data.delegate);
          } else if (ev.data.type === 'error' && ev.data.fatal) {
            clearTimeout(timer);
            reject(new Error(ev.data.message));
          }
        };
        worker.postMessage(init);
      });
      worker.onerror = null;
      return new HandSource(worker, delegate);
    } catch (e) {
      worker.terminate();
      throw e;
    }
  }

  /** Starts feeding frames of `stream` (shown in `video`); results go to `onResult`. */
  start(video: HTMLVideoElement, stream: MediaStream, onResult: (r: DetectResult) => void): void {
    this.stop();
    const g = ++this.gen;
    this.onResult = onResult;
    this.video = video;
    this.send({ type: 'extras', extras: this.extras });
    const Proc = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor }).MediaStreamTrackProcessor;
    const src = stream.getVideoTracks()[0];
    if (Proc && src) {
      try {
        // a clone, so stopping our reader never stops the camera the <video> shows
        const track = src.clone();
        const readable = new Proc({ track, maxBufferSize: 1 }).readable;
        this.worker.postMessage({ type: 'stream', gen: g, readable } satisfies ToWorker, [readable as unknown as Transferable]);
        this.track = track;
        this.path = 'worker-stream';
        return;
      } catch (e) {
        console.warn('[mimic] camera stream transfer failed; grabbing frames instead', e);
        this.track?.stop();
        this.track = null;
      }
    }
    this.path = 'worker-push';
    this.send({ type: 'stop', gen: g - 1 });
    this.schedule(g);
  }

  private schedule(g: number): void {
    const v = this.video;
    if (!v || g !== this.gen) return;
    if ('requestVideoFrameCallback' in v) this.vfc = v.requestVideoFrameCallback((now, meta) => this.grab(g, meta.captureTime ?? meta.presentationTime ?? now));
    else this.raf = requestAnimationFrame((now) => this.grab(g, now));
  }

  private lastGrab = -1;
  private async grab(g: number, captured: number): Promise<void> {
    const v = this.video;
    if (!v || g !== this.gen) return;
    this.schedule(g);
    const now = performance.now();
    // one frame in flight at a time (a lost reply frees the slot after 1 s)
    if (this.inFlight && now - this.inFlight < 1000) return;
    if (v.readyState < 2 || !v.videoWidth || v.currentTime === this.lastGrab) return;
    this.lastGrab = v.currentTime;
    this.inFlight = now;
    try {
      const frame = typeof VideoFrame !== 'undefined' ? new VideoFrame(v, { timestamp: Math.round(captured * 1000) }) : await createImageBitmap(v);
      if (g !== this.gen) return frame.close();
      this.worker.postMessage({ type: 'frame', gen: g, frame, captured } satisfies ToWorker, [frame as unknown as Transferable]);
    } catch (e) {
      this.inFlight = 0;
      this.lastError = (e as Error).message;
    }
  }

  setExtras(extras: FrameExtras): void {
    if (extras.rod === this.extras.rod && extras.luma === this.extras.luma) return;
    this.extras = { ...extras };
    this.send({ type: 'extras', extras: this.extras });
  }

  /** Stops feeding frames; results still in flight are dropped. */
  stop(): void {
    this.send({ type: 'stop', gen: this.gen });
    this.gen++;
    this.inFlight = 0;
    this.track?.stop();
    this.track = null;
    if (this.video && this.vfc && 'cancelVideoFrameCallback' in this.video) this.video.cancelVideoFrameCallback(this.vfc);
    cancelAnimationFrame(this.raf);
    this.vfc = 0;
    this.raf = 0;
    this.video = null;
    this.onResult = null;
    this.path = null;
  }

  close(): void {
    this.stop();
    this.send({ type: 'close' });
    setTimeout(() => this.worker.terminate(), 500);
  }

  private send(m: ToWorker): void {
    this.worker.postMessage(m);
  }
}
