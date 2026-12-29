// SPDX-License-Identifier: Apache-2.0
// A computer's scrollbars take up room, so a pane that shows one while the
// terminal fits its width changes that width, refits, hides it and starts
// again: the terminal shook on every frame after a window resize. Chromium
// hides scrollbars in headless runs, so this file asks for real ones.
import { expect, test, type Page } from "@playwright/test";

test.use({
  viewport: { width: 1396, height: 942 },
  launchOptions: {
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

/** How many times the terminal's width changes, frame by frame, in `ms`. */
async function widthChanges(page: Page, ms: number): Promise<number> {
  return page.evaluate(
    (span: number) =>
      new Promise<number>((resolve) => {
        const fit = document.querySelector("#term-pane .term-fit") as HTMLElement;
        const end = performance.now() + span;
        let last = fit.clientWidth;
        let changes = 0;
        const tick = (): void => {
          if (fit.clientWidth !== last) {
            last = fit.clientWidth;
            changes += 1;
          }
          if (performance.now() < end) {
            requestAnimationFrame(tick);
          } else {
            resolve(changes);
          }
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

test("the terminal settles at once after a window resize", async ({ page }) => {
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  // The fight needs the old grid to be a few pixels taller than the new pane,
  // less than what the bar's own width takes off its height: shrink the
  // window by a little more each time, one text row in all.
  for (let shrink = 3; shrink <= 24; shrink += 3) {
    await page.setViewportSize({ width: 1396, height: 942 });
    await widthChanges(page, 400);
    await page.setViewportSize({ width: 1396, height: 942 - shrink });
    expect(await widthChanges(page, 500), `${shrink} px shorter`).toBe(0);
  }
});
