import type { Page } from '@playwright/test';
import { E2E_TIMEOUT_DRAWN_MS } from '../constants';

export interface ViewportColours { red: number; green: number; blue: number }

/**
 * Bring the viewport to the front.
 *
 * @returns Counts how many of its pixels are clearly red, green and blue. The slow steps
 * are done once here, because the count is meant to be polled.
 */
export async function lookAtViewport(page: Page): Promise<() => Promise<ViewportColours>> {
  await page.locator('.dv-tab', { hasText: /^Scene$/ }).click({ timeout: E2E_TIMEOUT_DRAWN_MS });
  const clip = (await page.locator('#game-canvas').boundingBox())!;
  return async () => {
    const png = (await page.screenshot({ clip, timeout: E2E_TIMEOUT_DRAWN_MS })).toString('base64');
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      const count = { red: 0, green: 0, blue: 0 };
      for (let at = 0; at < pixels.length; at += 4) {
        const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
        if (r > 60 && r > 2.5 * g && r > 2.5 * b) count.red += 1;
        if (g > 60 && g > 2.5 * r && g > 2.5 * b) count.green += 1;
        if (b > 60 && b > 2.5 * r && b > 2.5 * g) count.blue += 1;
      }
      return count;
    }, png);
  };
}
