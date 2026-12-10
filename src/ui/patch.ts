/**
 * Write-if-changed DOM helpers for per-frame UI. Setting textContent or a style to the value it
 * already has still replaces the text node / invalidates style and layout; these skip the write.
 * They take minimal structural types so they can be unit-tested without a DOM.
 */
interface TextLike {
  textContent: string | null;
}
interface StyleLike {
  style: Record<string, string> | CSSStyleDeclaration;
}
interface HiddenLike {
  hidden: boolean | string;
}

/** Sets textContent; returns true when it changed. */
export function setText(el: TextLike, text: string): boolean {
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}

/** Sets one inline style property (camelCase); returns true when it changed. */
export function setStyle(el: StyleLike, prop: string, value: string): boolean {
  const st = el.style as unknown as Record<string, string>;
  if (st[prop] === value) return false;
  st[prop] = value;
  return true;
}

export function setHidden(el: HiddenLike, hidden: boolean): boolean {
  if (el.hidden === hidden) return false;
  el.hidden = hidden;
  return true;
}

/**
 * Tracks an element's CSS box size through ResizeObserver so per-frame drawing never reads
 * layout (clientWidth / clientHeight force a synchronous layout when the DOM is dirty).
 */
export class SizeCache {
  private sizes = new WeakMap<Element, { w: number; h: number }>();
  private ro: ResizeObserver | null;

  constructor() {
    this.ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const e of entries) {
              const b = e.contentBoxSize?.[0];
              this.sizes.set(e.target, b ? { w: b.inlineSize, h: b.blockSize } : { w: e.contentRect.width, h: e.contentRect.height });
            }
          });
  }

  observe(el: Element): void {
    this.ro?.observe(el);
  }

  /** The last observed size, or a one-off layout read before the first observation. */
  get(el: HTMLElement): { w: number; h: number } {
    const s = this.sizes.get(el);
    if (s && s.w > 0) return s;
    const r = { w: el.clientWidth, h: el.clientHeight };
    if (this.ro && r.w > 0) this.sizes.set(el, r);
    return r;
  }

  disconnect(): void {
    this.ro?.disconnect();
  }
}
