/** Tiny DOM helpers (no framework). */

type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function $<T extends Element = HTMLElement>(root: ParentNode, sel: string): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

let toastHost: HTMLElement | null = null;
export function toast(msg: string, kind: 'info' | 'err' = 'info', ms = 3600): void {
  if (!toastHost) {
    toastHost = h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const t = h('div', { class: `toast ${kind === 'err' ? 'err' : ''}` }, msg);
  toastHost.append(t);
  setTimeout(() => t.remove(), ms);
}

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec)) return '–';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

export function fmtPct(x: number): string {
  return Number.isFinite(x) ? `${Math.round(x)}` : '–';
}

export function scoreColor(x: number): string {
  if (!Number.isFinite(x)) return 'var(--ink-4)';
  if (x >= 75) return 'var(--good)';
  if (x >= 50) return 'var(--attn)';
  return 'var(--bad)';
}

export function download(name: string, data: string, type = 'application/json'): void {
  downloadBlob(name, new Blob([data], { type }));
}

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  // a large file takes a while to hand over to the download
  setTimeout(() => URL.revokeObjectURL(url), blob.size > 50e6 ? 120_000 : 5_000);
}

/** Segmented toggle (radio-like buttons). */
export function segButtons(values: string[], initial: string, onChange: (v: string) => void): { el: HTMLElement; set: (v: string) => void } {
  const btns = values.map((v) =>
    h('button', { type: 'button', 'aria-pressed': v === initial ? 'true' : 'false', onclick: () => (set(v), onChange(v)) }, v),
  );
  function set(v: string): void {
    btns.forEach((b) => b.setAttribute('aria-pressed', b.textContent === v ? 'true' : 'false'));
  }
  return { el: h('div', { class: 'seg', role: 'group' }, ...btns), set };
}
