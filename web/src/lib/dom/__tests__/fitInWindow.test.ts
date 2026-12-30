// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitInWindow, fitInWindowAbove } from '../fitInWindow';

describe('fitInWindow (#10790)', () => {
  const menu = document.createElement('div');
  const setHeight = (height: number) => { vi.stubGlobal('innerHeight', height); window.dispatchEvent(new Event('resize')); };

  beforeEach(() => { vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({ top: 30, bottom: 300 } as DOMRect); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('ends the menu inside the window, also after the window changed, until it is closed', () => {
    vi.stubGlobal('innerHeight', 600);
    const close = fitInWindow(menu);
    expect(menu.style).toMatchObject({ maxHeight: '562px', overflowY: 'auto' });
    setHeight(400);
    expect(menu.style.maxHeight).toBe('362px');
    close?.();
    setHeight(800);
    expect(menu.style.maxHeight).toBe('362px');
  });

  it('leaves room for a few entries at the very bottom', () => {
    vi.stubGlobal('innerHeight', 60);
    fitInWindow(menu)?.();
    expect(menu.style.maxHeight).toBe('96px');
  });

  it('ends a menu that opens upwards below the upper edge', () => {
    fitInWindowAbove(menu)?.();
    expect(menu.style.maxHeight).toBe('292px');
  });

  it('takes the null that a ref gets', () => {
    expect(fitInWindow(null)).toBeUndefined();
  });
});
