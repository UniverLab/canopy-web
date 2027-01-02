// SPDX-License-Identifier: Apache-2.0
// The pending-update overlay must never take height from the live terminal
// on phone (390 px) or desktop (1280 px): shifting the pane would change
// the PTY rows while a session is connected.
import { expect, test } from "@playwright/test";

for (const viewport of [
  { label: "phone 390", width: 390, height: 844 },
  { label: "desktop 1280", width: 1280, height: 800 },
]) {
  test(`update notice keeps terminal height and PTY rows unchanged at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await page.locator('[data-session="smoke"]').click();
    await expect(page.locator("#term-pane")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__fake.terminalText()))
      .toContain("hello from the host");

    const measure = () =>
      page.evaluate(() => {
        const pane = document.querySelector("#term-pane") as HTMLElement;
        const host = document.querySelector(".term-host") as HTMLElement & {
          __xterm?: { rows: number };
        };
        return {
          height: pane.getBoundingClientRect().height,
          rows: host.__xterm?.rows ?? 0,
        };
      });

    await expect.poll(async () => (await measure()).rows).toBeGreaterThan(0);
    const before = await measure();
    expect(before.height).toBeGreaterThan(100);
    expect(before.rows).toBeGreaterThan(0);

    await page.evaluate(async () => {
      const url = "/src/app-update.ts";
      const mod = (await import(url)) as {
        showUpdateNotice: (root: HTMLElement, reason: "session" | "draft" | null) => void;
      };
      const root = document.getElementById("app");
      if (root) {
        mod.showUpdateNotice(root, "session");
      }
    });

    const notice = page.locator("#update-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText("Update ready. The app reloads when you leave the session.");

    const withNotice = await measure();
    expect(withNotice.height).toBe(before.height);
    expect(withNotice.rows).toBe(before.rows);

    // The notice covers the key bar on a phone: it must leave on its own.
    await expect(notice).toBeHidden({ timeout: 12_000 });

    await page.evaluate(async () => {
      const url = "/src/app-update.ts";
      const mod = (await import(url)) as {
        showUpdateNotice: (root: HTMLElement, reason: "session" | "draft" | null) => void;
      };
      const root = document.getElementById("app");
      if (root) {
        mod.showUpdateNotice(root, null);
      }
    });
    await expect(notice).toHaveCount(0);

    const after = await measure();
    expect(after.height).toBe(before.height);
    expect(after.rows).toBe(before.rows);
  });
}
