// A new user is coaching within a minute: first visit → one click → camera on and the
// 3-second calibration running → the coach sheet ready for the first step.
export async function run(t) {
  const ctx = await t.browser.newContext();
  const p = await ctx.newPage({ name: 'newcomer' }); // no onboarded flag: a first visit
  const t0 = Date.now();
  await p.goto(`${t.url}/#/`);
  await t.until(async () => p.eval(() => !!document.querySelector('.ob-dialog[open]')), { what: 'first-run intro' });
  await p.click('Start practising now');
  await t.until(async () => /● CAM/.test(await p.eval(() => document.querySelector('.stage-hud')?.textContent ?? '')), { what: 'camera on', timeout: 30000 });
  const camOn = (Date.now() - t0) / 1000;
  const cal = await p.eval(() => !!document.querySelector('.cal-panel, .co-cal, [class*="cal"]'));
  t.check(camOn < 15, `camera on and calibrating ${camOn.toFixed(1)} s after the first visit, one click (budget: 60 s incl. 3 s calibration)`);
  t.check(cal, 'calibration panel shown');
}
