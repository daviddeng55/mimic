// Screenshots of the main screens, for the visual review passes.
//
//   node scripts/shots.mjs [outDir] [scene …]
//
// Starts the dev server on a free port, drives headless Chrome (fake camera) through each
// scene and writes <outDir>/<scene>.png (default outDir: docs/screenshots/night).
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser } from '../e2e/cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = process.argv[2] ?? join(root, 'docs/screenshots/night');
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function startVite() {
  const port = await freePort();
  const proc = spawn(join(root, 'node_modules/.bin/vite'), ['--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, env: { ...process.env, NO_COLOR: '1' } });
  let log = '';
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error(`vite did not start:\n${log}`)), 60000);
    const on = (d) => {
      log += d;
      if (/localhost:\d+/.test(log)) {
        clearTimeout(to);
        res();
      }
    };
    proc.stdout.on('data', on);
    proc.stderr.on('data', on);
  });
  const url = `http://localhost:${port}`;
  // warm up: the first request makes vite pre-bundle dependencies
  for (const path of ['/', '/src/main.ts']) await fetch(url + path).catch(() => {});
  return { url, stop: () => proc.kill('SIGTERM') };
}

const onboarded = () => {
  localStorage.setItem('mimic.onboarded', '1');
};

/** Waits until fn() (in the page) is truthy. */
async function until(page, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await page.eval(fn)) return true;
    await sleep(150);
  }
  return false;
}

const SCENES = {
  async home(p, url) {
    await p.goto(`${url}/#/`);
    await sleep(1500);
  },
  async onboarding(p, url) {
    await p.goto(`${url}/#/`);
    await p.eval(() => localStorage.removeItem('mimic.onboarded'));
    await p.eval(() => setTimeout(() => location.reload(), 10));
    await sleep(2500);
  },
  /** the demo learner making mistakes: waits for a named mistake with its arrow */
  async 'coach-mistake'(p, url) {
    await p.goto(`${url}/#/coach`);
    await sleep(1200);
    await p.click('wrong', 'button');
    await p.click('Run demo learner');
    await until(p, () => /[A-Za-z]/.test(document.querySelector('.co-tip-text')?.textContent ?? '') && document.querySelector('.co-tip.hot'), 30000);
    await sleep(700);
  },
  /** the closed-loop mistakes demo: waits for the first named mistake (arrow + ghost replay) */
  async 'coach-mistakes'(p, url) {
    await p.goto(`${url}/#/coach`);
    await sleep(1200);
    await p.click('mistakes', 'button');
    await p.click('Run demo learner');
    await until(p, () => /Close your|Turn your|Keep going|Other way|Swap roles|Move your|Wrong fingers|next step|step before|not this step|Start the move/.test(document.querySelector('.co-tip-text')?.textContent ?? ''), 40000);
    await sleep(900);
  },
  /** the 60-second demo, mid-way: a named mistake with its caption */
  async 'tour-mistake'(p, url) {
    await p.goto(`${url}/#/coach?demo=tour`);
    await until(p, () => /what went wrong/.test(document.querySelector('.co-tour-title')?.textContent ?? ''), 40000);
    await sleep(700);
  },
  /** the 60-second demo, the rod chapter */
  async 'tour-rod'(p, url) {
    await p.goto(`${url}/#/coach?demo=tour`);
    await until(p, () => /Second skill/.test(document.querySelector('.co-tour-title')?.textContent ?? ''), 70000);
    await sleep(5000);
  },
  /** the rod chapter mid-bend: the amber correction arrow toward the target */
  async 'rod-arrow'(p, url) {
    await p.goto(`${url}/#/coach?demo=tour`);
    await until(p, () => /Second skill/.test(document.querySelector('.co-tour-title')?.textContent ?? ''), 70000);
    await until(p, () => {
      const v = parseFloat(document.querySelector('.co-angle-val')?.textContent ?? '');
      return v > 12 && v < 35;
    }, 15000);
  },
  /** the 60-second demo's end card */
  async 'tour-end'(p, url) {
    await p.goto(`${url}/#/coach?demo=tour`);
    await until(p, () => !!document.querySelector('.co-tour.done'), 90000);
    await sleep(500);
  },
  async 'coach-good'(p, url) {
    await p.goto(`${url}/#/coach`);
    await sleep(1200);
    await p.click('Run demo learner');
    await sleep(5000);
  },
  async 'coach-camera'(p, url) {
    await p.goto(`${url}/#/coach`);
    await sleep(1000);
    await p.click('Start camera');
    await sleep(6000);
  },
  async instructor(p, url) {
    await p.goto(`${url}/#/instructor`);
    await sleep(2500);
  },
  async extract(p, url) {
    await p.goto(`${url}/#/extract`);
    await sleep(1500);
  },
};

const vite = await startVite();
const browser = await Browser.launch({});
try {
  const ctx = await browser.newContext();
  const names = only.length ? only : Object.keys(SCENES);
  for (const name of names) {
    const page = await ctx.newPage({ name, init: name === 'onboarding' ? [] : [onboarded] });
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, page.sid);
    try {
      await SCENES[name](page, vite.url);
      const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, page.sid);
      writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'));
      console.log(`✓ ${name}`);
    } catch (e) {
      console.log(`✗ ${name}: ${e.message}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  vite.stop();
}
