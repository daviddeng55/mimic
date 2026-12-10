// Regression: the laptop webcam still coaches with the stage at the camera's aspect, and a tab
// that never used the phone does not open the phone QR panel after a reload.
export async function run(t) {
  const lp = await t.device('laptop');
  await lp.goto(`${t.url}/#/coach`);
  await lp.click('Start camera');
  await t.until(async () => /● CAM · [1-9]/.test(await lp.eval(() => document.querySelector('.stage-hud span').textContent)), { what: 'webcam coaching', timeout: 30000 });
  const a = await lp.eval(() => {
    const v = document.querySelector('.co-video');
    return { stage: +document.querySelector('.co-stage').dataset.aspect, video: v.videoWidth / v.videoHeight };
  });
  t.check(Math.abs(a.stage - a.video) < 0.01, `webcam coaching; stage aspect ${a.stage.toFixed(3)} = video ${a.video.toFixed(3)}`);
  await lp.reload();
  await t.sleep(2500);
  t.check(!(await lp.eval(() => !document.querySelector('.co-qr').hidden)), 'no phone QR after reloading a tab that never used the phone');
}
