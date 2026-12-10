/**
 * Minimal Chrome DevTools Protocol client (no dependencies; Node 22+ has a global WebSocket).
 * Launches Chrome/Chromium headless with a fake camera, for the profiling scripts.
 *
 *   CHROME_PATH=/path/to/chrome node scripts/profile-coach.mjs
 *
 * Without CHROME_PATH it looks for Google Chrome, then Playwright's cached "Chrome for Testing".
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const pw = join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      candidates.push(join(pw, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
      candidates.push(join(pw, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'));
    }
  }
  const pwLinux = join(homedir(), '.cache/ms-playwright');
  if (existsSync(pwLinux)) {
    for (const d of readdirSync(pwLinux).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) candidates.push(join(pwLinux, d, 'chrome-linux/chrome'));
  }
  const hit = candidates.find((c) => existsSync(c));
  if (!hit) throw new Error('No Chrome found. Set CHROME_PATH.');
  return hit;
}

/** Launches Chrome and returns a connected browser-level CDP session. */
export async function launch({ headless = true, args = [] } = {}) {
  const userDir = mkdtempSync(join(tmpdir(), 'mimic-cdp-'));
  const port = 9300 + Math.floor(Math.random() * 500);
  const proc = spawn(
    findChrome(),
    [
      ...(headless ? ['--headless=new'] : []),
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--window-size=1400,1000',
      ...args,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d));
  let wsUrl = '';
  for (let i = 0; i < 100 && !wsUrl; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error(`Chrome did not start:\n${stderr.slice(-2000)}`);
  }
  const conn = await connect(wsUrl);
  return {
    conn,
    async newPage() {
      const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
      const page = conn.session(sessionId);
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      return page;
    },
    async close() {
      try {
        await conn.send('Browser.close');
      } catch {
        /* already gone */
      }
      conn.ws.close();
      proc.kill();
      await new Promise((r) => setTimeout(r, 200));
      rmSync(userDir, { recursive: true, force: true });
    },
  };
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
      else res(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return {
    ws,
    send,
    session(sessionId) {
      return {
        send: (method, params) => send(method, params, sessionId),
        on(method, fn) {
          const l = (msg) => msg.sessionId === sessionId && msg.method === method && fn(msg.params);
          listeners.add(l);
          return () => listeners.delete(l);
        },
        /** Evaluates an expression (awaiting promises) and returns its JSON value. */
        async eval(expression) {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value;
        },
        async goto(url) {
          await send('Page.navigate', { url }, sessionId);
          await new Promise((r) => setTimeout(r, 300));
          for (let i = 0; i < 100; i++) {
            const st = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId).catch(() => null);
            if (st?.result?.value === 'complete') return;
            await new Promise((r) => setTimeout(r, 100));
          }
        },
      };
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
