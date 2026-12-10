/**
 * Profiles the live coach in headless Chrome with a fake camera.
 *
 *   npm run dev                                   # in another terminal
 *   node scripts/profile-coach.mjs [--url http://localhost:5173] [--secs 15] [--cpu 4] [--no-bench] [--cpu-delegate] [--push] [--headed]
 *
 * Reads `window.__mimicPerf()` from the coach page:
 *  - latency: frame-to-feedback, camera capture → overlay + HUD drawn in a rendering update (ms)
 *  - detect:  MediaPipe HandLandmarker time per frame (ms)
 *  - fps:     frames processed per second
 * plus main-thread long tasks (> 50 ms) seen by a PerformanceObserver.
 *
 * Chrome's fake camera shows a test pattern, not hands, so MediaPipe runs its palm detector on
 * every frame (the path it takes when fewer than two hands are tracked). With `bench=hands` (the
 * default) the dev build feeds a synthetic two-handed learner to the rest of the pipeline when
 * MediaPipe finds nothing, so tracking, both handedness engines, the ghost and the labels all run.
 * `--cpu-delegate` forces MediaPipe's CPU delegate (a laptop without a usable GPU).
 * `--push` hides MediaStreamTrackProcessor, as in Safari/Firefox: frames are grabbed on the main
 *   thread with requestVideoFrameCallback and posted to the worker.
 * `--cpu N` slows the page's CPU N× (DevTools throttling) to stand in for a slower laptop.
 */
import { launch, sleep } from './cdp.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const url = String(arg('url', 'http://localhost:5173')).replace(/\/$/, '');
const secs = Number(arg('secs', 15));
const cpu = Number(arg('cpu', 1));
const bench = !arg('no-bench', false);
const headed = !!arg('headed', false);
const hands = String(arg('hands', 'auto'));
const delegate = arg('cpu-delegate', false) ? '&delegate=cpu' : '';

const b = await launch({ headless: !headed });
try {
  const p = await b.newPage();
  await p.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `${arg('push', false) ? 'delete window.MediaStreamTrackProcessor;' : ''}window.__longTasks = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true }); } catch {}`,
  });
  await p.goto(`${url}/`);
  await p.eval(`localStorage.setItem('mimic.onboarded', '1'); localStorage.setItem('mimic.prefs', JSON.stringify({ ...(JSON.parse(localStorage.getItem('mimic.prefs') || '{}')), handedness: ${JSON.stringify(hands)} })); true`);
  await p.goto(`${url}/#/coach?start=camera${bench ? '&bench=hands' : ''}${delegate}`);
  if (cpu > 1) await p.send('Emulation.setCPUThrottlingRate', { rate: cpu });

  // wait for the camera + MediaPipe to come up
  let st = null;
  for (let i = 0; i < 300; i++) {
    st = await p.eval(`window.__mimicPerf ? JSON.parse(JSON.stringify(window.__mimicPerf())) : null`).catch(() => null);
    if (st && st.mode === 'camera' && st.latency.n > 10) break;
    await sleep(200);
  }
  if (!st || st.mode !== 'camera') throw new Error(`coach did not start the camera: ${JSON.stringify(st)}`);
  await sleep(2000); // warm-up
  await p.eval(`window.__mimicPerf().reset(); window.__longTasks.length = 0; true`);
  await sleep(secs * 1000);
  const out = await p.eval(`(() => { const s = window.__mimicPerf(); return JSON.parse(JSON.stringify({ ...s, longTasks: window.__longTasks.slice() })); })()`);
  const f = (x) => (Number.isFinite(x) ? x.toFixed(1) : '—');
  const row = (name, s) => `${name.padEnd(22)} n=${String(s.n).padStart(4)}  p50 ${f(s.p50).padStart(6)}  p95 ${f(s.p95).padStart(6)}  max ${f(s.max).padStart(6)}  mean ${f(s.mean).padStart(6)} ms`;
  console.log(`\ncoach · path ${out.path}${out.delegate ? ` · ${out.delegate}` : ''} · cpu ×${cpu} · ${bench ? 'synthetic hands' : 'no hands'} · ${secs}s`);
  console.log(row('frame→feedback', out.latency));
  console.log(row('detect (MediaPipe)', out.detect));
  if (out.wait) console.log(row('capture→detect start', out.wait));
  if (out.main) console.log(row('main: result handling', out.main));
  if (out.paint) console.log(row('main: paint', out.paint));
  console.log(`fps ${f(out.fps)} · match ${f(out.match)} ms · long tasks ${out.longTasks.length}${out.longTasks.length ? ` (max ${Math.max(...out.longTasks)} ms)` : ''}`);
  if (arg('json', false)) console.log(JSON.stringify(out));
} finally {
  await b.close();
}
