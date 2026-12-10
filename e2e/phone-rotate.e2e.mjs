// The laptop follows a phone turned between landscape and portrait mid-session.
import { pair } from './phoneKit.mjs';

const read = (lp) =>
  lp.eval(() => {
    const v = document.querySelector('.co-video');
    const st = document.querySelector('.co-stage');
    const r = st.getBoundingClientRect();
    return { w: v.videoWidth, h: v.videoHeight, stage: +st.dataset.aspect, box: r.width / r.height, hud: document.querySelector('.stage-hud span').textContent };
  });

export async function run(t) {
  const { lp, ph } = await pair(t);
  const a = await t.until(async () => {
    const r = await read(lp);
    return /PHONE · [1-9]/.test(r.hud) ? r : null;
  }, { what: 'coaching at > 0 fps' });
  t.check(Math.abs(a.stage - a.w / a.h) < 0.01 && Math.abs(a.box - a.w / a.h) < 0.02, `landscape: stage ${a.stage.toFixed(3)}, box ${a.box.toFixed(3)}, stream ${a.w}×${a.h}`);
  for (const [w, h] of [
    [480, 640],
    [1280, 720],
    [720, 1280],
  ]) {
    await ph.eval((w, h) => document.querySelector('.ph-video').srcObject.getVideoTracks()[0].applyConstraints({ width: w, height: h }), w, h);
    const b = await t.until(async () => {
      const r = await read(lp);
      return r.w === w && r.h === h && Math.abs(r.stage - w / h) < 0.01 ? r : null;
    }, { what: `the laptop at ${w}×${h}`, timeout: 8000 });
    t.check(Math.abs(b.box - w / h) < 0.02, `turned to ${w}×${h}: stage ${b.stage.toFixed(3)}, box ${b.box.toFixed(3)}`);
    await t.sleep(1200);
    t.check(/PHONE · [1-9]/.test((await read(lp)).hud), 'still coaching after the turn');
    const phBox = await ph.eval(() => {
      const r = document.querySelector('.ph-stage').getBoundingClientRect();
      return r.width / r.height;
    });
    t.check(Math.abs(phBox - w / h) < 0.03, `the phone preview shows the whole frame (${phBox.toFixed(3)})`);
  }
}
