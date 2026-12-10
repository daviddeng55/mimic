// A minimal Chrome DevTools Protocol driver with no dependencies (Node ≥ 22: global WebSocket).
// Launches headless Chrome with a fake camera, opens isolated browser contexts (one per
// "device"), and drives pages: navigate, evaluate, click, stub a URL, reload, close.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export function findChrome() {
  return process.env.CHROME_PATH || CANDIDATES.find((p) => existsSync(p));
}

/** Messages from Chrome itself (GPU, MediaPipe internals) that say nothing about the app. */
const NOISE = /gl_context|landmark_projection|OpenGL|GroupMarkerNotSet|WebGL|swiftshader|Created TensorFlow Lite/i;

export class Browser {
  static async launch({ args = [], chrome = findChrome(), verbose = false } = {}) {
    if (!chrome) throw new Error('No Chrome found: set CHROME_PATH to a Chrome or Chromium binary.');
    const dir = mkdtempSync(join(tmpdir(), 'mimic-e2e-'));
    const proc = spawn(chrome, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-unsafe-swiftshader',
      ...args,
      'about:blank',
    ]);
    const ws = await new Promise((res, rej) => {
      let err = '';
      const to = setTimeout(() => rej(new Error(`Chrome did not start:\n${err}`)), 20000);
      proc.stderr.on('data', (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) {
          clearTimeout(to);
          res(m[1]);
        }
      });
      proc.on('exit', (c) => rej(new Error(`Chrome exited (${c}):\n${err}`)));
    });
    const b = new Browser(proc, dir, verbose);
    await b.connect(ws);
    return b;
  }

  constructor(proc, dir, verbose) {
    this.proc = proc;
    this.dir = dir;
    this.verbose = verbose;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect(url) {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => res();
      this.ws.onerror = (e) => rej(e.error ?? new Error('CDP socket error'));
      this.ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) p?.rej(new Error(`${p.method}: ${msg.error.message}`));
          else p?.res(msg.result);
          return;
        }
        for (const fn of this.listeners.get(`${msg.sessionId ?? ''}|${msg.method}`) ?? []) fn(msg.params);
      };
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej, method }));
  }

  on(method, sessionId, fn) {
    const k = `${sessionId ?? ''}|${method}`;
    if (!this.listeners.has(k)) this.listeners.set(k, new Set());
    this.listeners.get(k).add(fn);
    return () => this.listeners.get(k)?.delete(fn);
  }

  once(method, sessionId, timeout = 30000) {
    return new Promise((res, rej) => {
      const to = setTimeout(() => {
        off();
        rej(new Error(`timed out waiting for ${method}`));
      }, timeout);
      const off = this.on(method, sessionId, (p) => {
        clearTimeout(to);
        off();
        res(p);
      });
    });
  }

  /** An isolated context: its own storage, cache and permissions, like a separate device. */
  async newContext() {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: true });
    return new Context(this, browserContextId);
  }

  async close() {
    try {
      await Promise.race([this.send('Browser.close'), new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      /* already gone */
    }
    this.ws?.close();
    this.proc.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch {
      /* Chrome may still hold files */
    }
  }
}

class Context {
  constructor(browser, id) {
    this.browser = browser;
    this.id = id;
  }

  /**
   * Opens a page. `init` scripts run before any page script on every navigation; `mobile`
   * emulates a phone-sized touch screen.
   */
  async newPage({ name = 'page', init = [], mobile = false } = {}) {
    const b = this.browser;
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId: this.id });
    const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(b, targetId, sessionId, name);
    await b.send('Page.enable', {}, sessionId);
    await b.send('Runtime.enable', {}, sessionId);
    b.on('Runtime.exceptionThrown', sessionId, (p) => console.log(`  [${name} error] ${p.exceptionDetails.exception?.description?.split('\n')[0] ?? p.exceptionDetails.text}`));
    b.on('Runtime.consoleAPICalled', sessionId, (p) => {
      const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if ((p.type === 'error' || p.type === 'warning' || b.verbose) && !NOISE.test(text)) console.log(`  [${name} ${p.type}] ${text}`);
    });
    for (const src of init) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: typeof src === 'function' ? `(${src})()` : src }, sessionId);
    if (mobile) {
      await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, sessionId);
      await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
    }
    return page;
  }
}

class Page {
  constructor(browser, targetId, sessionId, name) {
    this.b = browser;
    this.targetId = targetId;
    this.sid = sessionId;
    this.name = name;
    this.routes = [];
  }

  async goto(url) {
    const loaded = this.b.once('Page.loadEventFired', this.sid);
    const r = await this.b.send('Page.navigate', { url }, this.sid);
    if (r.errorText) throw new Error(`${this.name}: navigation to ${url} failed: ${r.errorText}`);
    await loaded;
  }

  async reload() {
    const loaded = this.b.once('Page.loadEventFired', this.sid);
    await this.b.send('Page.reload', {}, this.sid);
    await loaded;
  }

  /** Runs `fn(...args)` in the page (awaiting a returned promise) and returns its JSON value. */
  async eval(fn, ...args) {
    const expression = `(${fn})(...${JSON.stringify(args)})`;
    const r = await this.b.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, this.sid);
    if (r.exceptionDetails) throw new Error(`${this.name}: ${r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text}`);
    return r.result.value;
  }

  /**
   * Clicks the first visible, enabled element matching `selector` whose text is `text` (exact,
   * trimmed), waiting up to `timeout` ms for it to appear (pages mount asynchronously).
   */
  async click(text, selector = 'button, a.btn', timeout = 10000) {
    const end = Date.now() + timeout;
    for (;;) {
      const ok = await this.eval(
        (text, selector) => {
          const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.trim() === text && !e.disabled && e.offsetParent !== null);
          if (!el) return false;
          el.click();
          return true;
        },
        text,
        selector,
      );
      if (ok) return;
      if (Date.now() > end) throw new Error(`${this.name}: no clickable "${text}"`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** Answers every request matching `urlPattern` (CDP wildcards * and ?) with `body`. */
  async route(urlPattern, body, contentType = 'application/javascript') {
    this.routes.push({ urlPattern, body, contentType });
    if (this.routes.length === 1)
      this.b.on('Fetch.requestPaused', this.sid, (p) => {
        const r = this.routes.find((x) => new RegExp(`^${x.urlPattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(p.request.url));
        if (!r) return void this.b.send('Fetch.continueRequest', { requestId: p.requestId }, this.sid);
        void this.b.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: r.contentType }], body: Buffer.from(r.body).toString('base64') }, this.sid);
      });
    await this.b.send('Fetch.enable', { patterns: this.routes.map((r) => ({ urlPattern: r.urlPattern, requestStage: 'Request' })) }, this.sid);
  }

  /** Closes the tab the way a person does (pagehide runs). */
  async close() {
    await this.b.send('Target.closeTarget', { targetId: this.targetId });
  }
}
