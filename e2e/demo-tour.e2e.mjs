// The 60-second demo runs by itself: a mistake named and fixed on the knot, the rod bend,
// then the end card, all inside the minute; "Close" leaves the knot active and the stage idle.
export async function run(t) {
  const p = await t.device('tour');
  const t0 = Date.now();
  await p.goto(`${t.url}/#/coach?demo=tour`);
  const title = () => p.eval(() => document.querySelector('.co-tour-title')?.textContent ?? '');
  await t.until(async () => /what went wrong/.test(await title()), { what: 'a named mistake', timeout: 30000 });
  const named = await p.eval(() => document.querySelector('.co-tour-text').textContent);
  t.check(/“.+”/.test(named), `mistake named at ${((Date.now() - t0) / 1000).toFixed(0)} s: ${named.slice(0, 90)}…`);
  await t.until(async () => /fixed/.test(await title()), { what: 'the fix', timeout: 20000 });
  t.check(true, `fixed at ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await t.until(async () => /Second skill/.test(await title()), { what: 'the rod chapter', timeout: 40000 });
  t.check(true, `rod chapter at ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await t.until(() => p.eval(() => !!document.querySelector('.co-tour.done')), { what: 'the end card', timeout: 40000 });
  const end = (Date.now() - t0) / 1000;
  t.check(end <= 64, `end card at ${end.toFixed(0)} s (page load included)`);
  t.check(await p.eval(() => document.querySelector('.co-result').hidden), 'the end card is not stacked on the rep panel');
  await p.click('Close');
  await t.sleep(600);
  const st = await p.eval(() => ({ tour: !!document.querySelector('.co-tour'), pack: document.querySelector('select[aria-label="Skill pack"]').value, hud: document.querySelector('.stage-hud span').textContent }));
  t.check(!st.tour && st.pack === 'demo-square-knot' && /IDLE/.test(st.hud), `closed: back to the knot, idle (${JSON.stringify(st)})`);
  await leaving(t, p);
}

// Leaving mid-demo (during the rod chapter) leaves the knot active, not the rod.
async function leaving(t, first) {
  await first.close();
  const p = await t.device('leaver');
  await p.goto(`${t.url}/#/coach?demo=tour`);
  await t.until(async () => /Second skill/.test(await p.eval(() => document.querySelector('.co-tour-title')?.textContent ?? '')), { what: 'the rod chapter', timeout: 60000 });
  await p.eval(() => (location.hash = '#/history'));
  await t.sleep(500);
  await p.eval(() => (location.hash = '#/coach'));
  await t.sleep(1200);
  const pack = await p.eval(() => document.querySelector('select[aria-label="Skill pack"]').value);
  t.check(pack === 'demo-square-knot', `back on the coach after leaving the demo: ${pack}`);

  // closing the tab during the rod chapter (no cleanup runs): a new tab opens on the knot
  await p.close(); // (a third open tab would be hidden, and hidden tabs get no animation frames)
  const q = await t.device('closer');
  await q.goto(`${t.url}/#/coach?demo=tour`);
  await t.until(async () => /Second skill/.test(await q.eval(() => document.querySelector('.co-tour-title')?.textContent ?? '')), { what: 'the rod chapter', timeout: 60000 });
  await t.sleep(800);
  const stored = await q.eval(() => localStorage.getItem('mimic.activePack'));
  t.check(!/rod/.test(String(stored)), `stored active pack during the rod chapter: ${stored}`);
}
