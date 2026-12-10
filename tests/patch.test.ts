import { describe, expect, it } from 'vitest';
import { setHidden, setStyle, setText } from '../src/ui/patch';

describe('write-if-changed helpers', () => {
  it('setText writes only when the text differs', () => {
    let writes = 0;
    let v: string | null = 'a';
    const el = {
      get textContent() {
        return v;
      },
      set textContent(x: string | null) {
        writes++;
        v = x;
      },
    };
    expect(setText(el, 'a')).toBe(false);
    expect(setText(el, 'b')).toBe(true);
    expect(setText(el, 'b')).toBe(false);
    expect(writes).toBe(1);
    expect(v).toBe('b');
  });

  it('setStyle and setHidden skip identical values', () => {
    const el = { style: { width: '10%' } as Record<string, string>, hidden: false };
    expect(setStyle(el, 'width', '10%')).toBe(false);
    expect(setStyle(el, 'width', '20%')).toBe(true);
    expect(el.style.width).toBe('20%');
    expect(setHidden(el, false)).toBe(false);
    expect(setHidden(el, true)).toBe(true);
    expect(el.hidden).toBe(true);
  });
});
