// Shared steps for the phone-camera checks: a laptop on the coach sheet and a phone page,
// two separate browser contexts streaming over real WebRTC through the local signalling server.

/** Records the phone page's peer connections and data channels so a test can break them. */
export function recordPeers() {
  const Orig = window.RTCPeerConnection;
  window.__pcs = [];
  window.__chs = [];
  window.RTCPeerConnection = class extends Orig {
    constructor(...a) {
      super(...a);
      window.__pcs.push(this);
    }
    createDataChannel(...b) {
      const ch = super.createDataChannel(...b);
      window.__chs.push(ch);
      return ch;
    }
  };
}

/** The code the laptop's QR panel shows ('' while the panel is hidden). */
export const qrRoom = (lp) => lp.eval(() => (document.querySelector('.co-qr')?.hidden ? '' : (document.querySelector('.co-qr-url')?.textContent ?? '').split('room=')[1] ?? ''));

/** The laptop is coaching from the phone right now: QR gone, frames flowing into the coach. */
export const coaching = (lp) =>
  lp.eval(async () => {
    const v = document.querySelector('.co-video');
    if (!document.querySelector('.co-qr').hidden || !v.srcObject || !/● PHONE/.test(document.querySelector('.stage-hud span').textContent)) return false;
    const t0 = v.currentTime;
    await new Promise((r) => setTimeout(r, 250));
    return v.currentTime > t0;
  });

export const phoneState = (ph) => ph.eval(() => document.querySelector('.ph-state').textContent);
export const phoneStep = (ph) => ph.eval(() => document.querySelector('.ph-step').textContent);
export const pcCount = (ph) => ph.eval(() => window.__pcs.length);

export async function phonePage(t, room, name = 'phone') {
  const ph = await t.device(name, { mobile: true, init: [recordPeers] });
  await ph.goto(`${t.url}/#/phone?room=${room}`);
  return ph;
}

/**
 * Laptop on Coach → Use phone camera, phone scans (opens the URL) and taps Start camera.
 * `setup(lp)` runs on the laptop page before it loads (to stub a module, say).
 */
export async function pair(t, { laptopInit = [], setup } = {}) {
  const lp = await t.device('laptop', { init: laptopInit });
  if (setup) await setup(lp);
  await lp.goto(`${t.url}/#/coach?start=phone`);
  const room = await t.until(() => qrRoom(lp), { what: 'the QR code' });
  const ph = await phonePage(t, room);
  await ph.click('Start camera');
  await t.until(() => coaching(lp), { what: 'the laptop coaching from the phone', timeout: 40000 });
  return { lp, ph, room };
}

/** Reps stored in this device's IndexedDB. */
export const reps = (lp) =>
  lp.eval(
    () =>
      new Promise((res, rej) => {
        const r = indexedDB.open('mimic');
        r.onsuccess = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('reps')) return res([]);
          const q = db.transaction('reps').objectStore('reps').getAll();
          q.onsuccess = () => res(q.result.map((x) => ({ d: x.durationSec, done: x.completed, total: Math.round(x.total), steps: x.steps.map((s) => Math.round(s.score)), src: x.source })));
          q.onerror = () => rej(q.error);
        };
        r.onerror = () => rej(r.error);
      }),
  );

/**
 * Stands in for MediaPipe: plays the fixture's good learner (rendered at 16:9, the phone's
 * shape) in "detect time", so it pauses while no frames arrive, like a learner waiting.
 */
export const SYNTHETIC_TRACKER = `
import { learnerFixture } from '/src/core/fixture.ts';
const seq = learnerFixture('good', 5, { aspect: 16 / 9 }).frames;
window.__fixtureLen = seq[seq.length - 1].t;
export class HandTracker {
  static async create() { return new HandTracker(); }
  constructor() { this.t = 0; this.last = null; }
  detect(_src, tsMs) {
    if (this.last !== null) this.t += Math.min(0.1, Math.max(0, (tsMs - this.last) / 1000));
    this.last = tsMs;
    window.__fixtureT = this.t;
    let lo = 0, hi = seq.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (seq[m].t <= this.t) lo = m; else hi = m; }
    return seq[lo].hands.map((h) => ({ side: h.side, score: h.score, lm: h.lm.slice() }));
  }
  close() {}
}
export async function modelUrl() { return '/mediapipe/hand_landmarker.task'; }`;

/** The hand-tracking worker is unavailable: the coach falls back to the main-thread tracker (stubbed above). */
export const NO_WORKER = `
export class HandSource {
  static async create() { throw new Error('worker disabled by the e2e stub'); }
}`;

/** Synthetic hands instead of MediaPipe on the laptop page (call before it loads). */
export async function stubTracking(lp) {
  await lp.route('*/src/vision/handTracker.ts*', SYNTHETIC_TRACKER);
  await lp.route('*/src/vision/handSource.ts*', NO_WORKER);
}
