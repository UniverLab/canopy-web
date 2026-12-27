// SPDX-License-Identifier: Apache-2.0
// The terminal's own scrollbar on a phone: whatever the width in columns,
// it stays on the terminal's right edge and never over the text.
import { expect, test } from "@playwright/test";

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test("the terminal scrollbar stays on the right edge at every width", async ({ page }) => {
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await page.locator("#swipe-tutorial").tap();
  await expect(page.locator("#swipe-tutorial")).toHaveCount(0);
  const gap = (): Promise<number> =>
    page.evaluate(() => {
      const right = (sel: string): number => {
        const el = document.querySelector(sel);
        if (el === null) {
          throw new Error(`missing ${sel}`);
        }
        return el.getBoundingClientRect().right;
      };
      return Math.abs(right("#term-pane .xterm-screen") - right("#term-pane .scrollbar.vertical"));
    });
  await expect.poll(gap).toBeLessThanOrEqual(1);
  for (let press = 0; press < 3; press += 1) {
    await page.locator("#term-zoom-out").tap();
    await expect.poll(gap).toBeLessThanOrEqual(1);
  }
});
