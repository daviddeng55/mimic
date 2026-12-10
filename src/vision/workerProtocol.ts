/** Messages between the coach (main thread) and the hand-tracking worker. */
import type { RawHand } from '../core/handAssign';

export type Delegate = 'GPU' | 'CPU';

/** What the worker measures besides hands, for the frame it is given. */
export interface FrameExtras {
  /** run the bend detector (angle steps) */
  rod: boolean;
  /** mean luma of the frame (calibration's light check) */
  luma: boolean;
}

export type ToWorker =
  | { type: 'init'; wasmBase: string; modelUrl: string; delegates: Delegate[]; numHands: number; minConfidence: number; mainOrigin: number }
  /** Chrome: frames straight from the camera track (MediaStreamTrackProcessor), no main-thread hop */
  | { type: 'stream'; gen: number; readable: ReadableStream<VideoFrame> }
  /** other browsers: one frame grabbed on the main thread */
  | { type: 'frame'; gen: number; frame: VideoFrame | ImageBitmap; captured: number }
  | { type: 'extras'; extras: FrameExtras }
  | { type: 'stop'; gen: number }
  | { type: 'close' };

export interface WorkerBend {
  angle: number;
  confidence: number;
  /** image-normalised (0..1) */
  vertex: [number, number];
  endA: [number, number];
  endB: [number, number];
}

export interface DetectResult {
  type: 'result';
  gen: number;
  /** capture time of the frame, main-thread performance.now() clock (ms) */
  captured: number;
  /** when detection started / ended, main-thread clock (ms) */
  detStart: number;
  detEnd: number;
  hands: RawHand[];
  width: number;
  height: number;
  /** present when extras.rod was on: null = no rod found */
  bend?: WorkerBend | null;
  luma?: number;
}

export type FromWorker =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'error'; message: string; fatal: boolean }
  | DetectResult;
