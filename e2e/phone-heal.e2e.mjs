// The phone link heals itself: frozen video, laptop Stop and Start again, laptop reload, screen
// lock, a closed phone tab, and a new code.
import { coaching, pair, pcCount, phonePage, phoneState, qrRoom } from './phoneKit.mjs';

export async function run(t) {
  const { lp, ph, room } = await pair(t);
  t.check(true, `paired on ${room}`);
  await t.sleep(2000);

  // frames stop while the link stays up (camera frozen) → laptop watchdog → phone offers again
  let t0 = Date.now();
  await ph.eval(() => window.__pcs.at(-1).getSenders()[0].replaceTrack(null));
  await t.until(async () => (await qrRoom(lp)) === room, { what: 'the laptop waiting on the same code', timeout: 8000 });
  t.check(Date.now() - t0 < 6000, `frozen video noticed in ${((Date.now() - t0) / 1000).toFixed(1)} s; the laptop waits on the same code`);
  await t.until(() => coaching(lp), { what: 'coaching again', timeout: 15000 });
  t.check((await pcCount(ph)) === 2, `the phone offered again by itself: coaching ${((Date.now() - t0) / 1000).toFixed(1)} s after the freeze`);
  await t.sleep(1000);

  // laptop Stop: the phone's camera goes off and it offers Start again
  await lp.click('Stop');
  await t.until(async () => /ended/i.test(await phoneState(ph)), { what: 'the phone session ending', timeout: 5000 });
  const off = await ph.eval(() => ({ cam: document.querySelector('.ph-video').srcObject === null, btn: document.querySelector('.ph-row .btn.primary').hidden ? '' : document.querySelector('.ph-row .btn.primary').textContent }));
  t.check(off.cam && off.btn === 'Start again', `Stop turns the phone camera off and offers "${off.btn}"`);

  // Use phone camera again keeps the code; Start again connects
  await lp.click('Use phone camera');
  const room2 = await t.until(() => qrRoom(lp), { what: 'the QR again' });
  t.check(room2 === room, 'the tab keeps its code after Stop');
  await ph.click('Start again');
  await t.until(() => coaching(lp), { what: 'coaching after Start again', timeout: 20000 });
  t.check(true, 'Start again reconnects without a new scan');
  await t.sleep(1000);

  // laptop reload: it goes back to waiting on the same code and the phone heals
  t0 = Date.now();
  await lp.reload();
  t.check((await t.until(() => qrRoom(lp), { what: 'the QR after reload', timeout: 10000 })) === room, 'after a reload the laptop waits on the same code');
  await t.until(() => coaching(lp), { what: 'coaching after the laptop reload', timeout: 20000 });
  t.check(true, `the phone is back ${((Date.now() - t0) / 1000).toFixed(1)} s after the laptop reloaded`);
  await t.sleep(1000);

  // screen lock: hidden page, the system stops the camera and the link dies with no events;
  // when the page is shown again the phone reopens the camera and offers again
  await ph.eval(() => {
    window.__vis = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
    document.dispatchEvent(new Event('visibilitychange'));
    const tr = document.querySelector('.ph-video').srcObject.getVideoTracks()[0];
    tr.stop();
    tr.dispatchEvent(new Event('ended'));
    const ch = window.__chs.at(-1);
    ch.onclose = ch.onmessage = null;
    const pc = window.__pcs.at(-1);
    pc.onconnectionstatechange = null;
    pc.close();
  });
  await t.until(async () => (await qrRoom(lp)) === room, { what: 'the laptop waiting after the lock', timeout: 8000 });
  await t.sleep(1000);
  const n0 = await pcCount(ph);
  const stale = await phoneState(ph);
  await ph.eval(() => {
    window.__vis = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await t.until(() => coaching(lp), { what: 'coaching after unlock', timeout: 20000 });
  const cam = await ph.eval(() => document.querySelector('.ph-video').srcObject?.getVideoTracks()[0]?.readyState);
  t.check(cam === 'live' && (await pcCount(ph)) === n0 + 1, `back from a lock ("${stale}" meanwhile): camera reopened, offered again`);
  await t.sleep(1000);

  // the phone tab closes: the laptop notices at once; a new tab on the same code connects
  t0 = Date.now();
  await ph.close();
  await t.until(async () => (await qrRoom(lp)) === room, { what: 'the laptop waiting after the tab closed', timeout: 6000 });
  t.check(Date.now() - t0 < 3000, `a closed phone tab is noticed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const ph2 = await phonePage(t, room, 'phone-2');
  await ph2.click('Start camera');
  await t.until(() => coaching(lp), { what: 'coaching with the new tab', timeout: 20000 });
  t.check(true, 'a new phone tab on the same code connects');

  // New code: a fresh code, which works
  await lp.click('Stop');
  await lp.click('Use phone camera');
  await t.until(() => qrRoom(lp), { what: 'the QR' });
  await lp.click('New code');
  const room4 = await t.until(async () => {
    const x = await qrRoom(lp);
    return x && x !== room ? x : null;
  }, { what: 'a new code' });
  const ph3 = await phonePage(t, room4, 'phone-3');
  await ph3.click('Start camera');
  await t.until(() => coaching(lp), { what: 'coaching on the new code', timeout: 20000 });
  t.check(true, `New code (${room4}) replaces the old one and connects`);
}
