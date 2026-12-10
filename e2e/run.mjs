// Headless end-to-end checks for the browser-only parts (WebRTC phone link, PWA, editor UI).
//
//   npm run e2e                 all e2e/*.e2e.mjs
//   npm run e2e -- heal rotate  only files whose name contains one of the words
//
// Each file exports `run(t)` and may export `server = { mode, preview, host }` (default: the
// dev server on localhost over HTTP, which is a secure context, like the phone's HTTPS page).
// Chrome: the installed Google Chrome, or set CHROME_PATH. Uses Chrome's fake camera.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser } from './cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A TCP port nobody is listening on right now. */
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

/** Starts `vite` (or `vite preview`, after a build) and resolves once it prints its URL. */
export async function startVite({ port, mode, preview = false, host = false } = {}) {
  port ??= await freePort();
  const bin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
  const args = [...(preview ? ['preview'] : []), '--port', String(port), '--strictPort', ...(preview ? [] : ['--bypass-lock']), ...(mode ? ['--mode', mode] : []), ...(host ? ['--host'] : [])];
  const proc = spawn(bin, args, { cwd: root, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
  let out = '';
  return await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error(`vite did not start:\n${out}`)), 60000);
    const on = (d) => {
      out += String(d).replace(/\x1b\[[0-9;]*m/g, '');
      const m = out.match(/(https?):\/\/localhost:(\d+)/);
      if (m) {
        clearTimeout(to);
        res({ url: `${m[1]}://localhost:${m[2]}`, log: () => out, stop: () => proc.kill('SIGTERM') });
      }
    };
    proc.stdout.on('data', on);
    proc.stderr.on('data', on);
    proc.on('exit', (c) => rej(new Error(`vite exited (${c}):\n${out}`)));
  });
}

function build() {
  return new Promise((res, rej) => {
    const p = spawn(join(root, 'node_modules', '.bin', 'vite'), ['build'], { cwd: root, env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (c) => (c ? rej(new Error(`build failed:\n${out}`)) : res()));
  });
}

async function until(fn, { timeout = 15000, every = 100, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

const words = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith('.e2e.mjs') && (!words.length || words.some((w) => f.includes(w))))
  .sort();
let failed = 0;
let passed = 0;
let server = null;
let serverKey = '';
let built = false;

for (const f of files) {
  const mod = await import(pathToFileURL(join(here, f)).href);
  const cfg = mod.server ?? {};
  const key = JSON.stringify(cfg);
  console.log(`\n▸ ${f}`);
  try {
    if (key !== serverKey) {
      server?.stop();
      if (cfg.preview && !built) {
        await build();
        built = true;
      }
      server = await startVite(cfg);
      serverKey = key;
    }
    const browser = await Browser.launch({ args: mod.chromeArgs ?? [], verbose: !!process.env.E2E_VERBOSE });
    const t = {
      url: server.url,
      browser,
      sleep,
      until,
      check(ok, msg) {
        console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${msg}`);
        if (ok) passed++;
        else failed++;
        return ok;
      },
      /** A separate device (own storage) with the first-run intro already done. */
      async device(name, { mobile = false, init = [] } = {}) {
        const ctx = await browser.newContext();
        return ctx.newPage({ name, mobile, init: [() => localStorage.setItem('mimic.onboarded', '1'), ...init] });
      },
    };
    try {
      await mod.run(t);
    } catch (e) {
      t.check(false, `${e.message.split('\n')[0]}`);
    } finally {
      await browser.close();
    }
  } catch (e) {
    console.log(`  FAIL  ${e.message.split('\n').slice(0, 3).join(' ')}`);
    failed++;
  }
}
server?.stop();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
