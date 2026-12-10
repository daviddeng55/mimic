// A rep survives a phone drop. Synthetic hands (the fixture's good learner) stand in for
// MediaPipe, so the coach really progresses through the steps on the phone's stream.
import { pair, phoneStep, reps, SYNTHETIC_TRACKER } from './phoneKit.mjs';

export async function run(t) {
  const { lp, ph } = await pair(t, {
    laptopInit: [() => localStorage.setItem('mimic.consent.v1', 'yes')],
    setup: (lp) => lp.route('*/src/vision/handTracker.ts*', SYNTHETIC_TRACKER),
  });
  await t.until(async () => /^[2-4]\//.test(await phoneStep(ph)), { what: 'the learner past step 1', timeout: 45000 });
  const before = await phoneStep(ph);
  t.check(true, `mid-rep at "${before}"`);

  // the video drops mid-rep
  await ph.eval(() => window.__pcs.at(-1).getSenders()[0].replaceTrack(null));
  await t.until(() => lp.eval(() => !document.querySelector('.co-qr').hidden), { what: 'the laptop losing the phone', timeout: 8000 });
  const note = await lp.eval(() => [...document.querySelectorAll('.co-qr .note')].map((n) => n.textContent).join(' '));
  t.check(/paused/.test(note), 'the QR panel says the rep is paused');
  await t.until(() => lp.eval(() => document.querySelector('.co-qr').hidden), { what: 'the phone back', timeout: 15000 });
  await t.sleep(1200);
  const after = await phoneStep(ph);
  t.check(parseInt(after) >= parseInt(before), `the same rep continues at "${after}" (not back to step 1)`);

  await t.until(async () => /Rep complete/.test(await phoneStep(ph)), { what: 'the rep completing', timeout: 60000 });
  await t.sleep(800);
  const r = await reps(lp);
  const len = await lp.eval(() => window.__fixtureLen);
  t.check(r.length === 1 && r[0].done && r[0].steps.length === 5, `one complete 5-step rep saved (${JSON.stringify(r)})`);
  t.check(r[0] && r[0].d < len + 4, `its time (${r[0]?.d} s) leaves out the outage (learner motion ${len.toFixed(1)} s)`);
  t.check(r[0] && r[0].total >= 75, `a good learner still scores well across the drop (${r[0]?.total})`);
}
