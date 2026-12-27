// SPDX-License-Identifier: Apache-2.0
// The per-kind notification switches against the fake host: with pushes on
// for this device the Notifications section lists six switches, each a
// full-width control at least 44 px tall, with nothing cut or scrolling
// sideways at 320 px or 390 px, in both colour schemes. Moving one sends
// push_prefs_set with that kind alone; without the push_kinds feature the
// section shows no switches.

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function stubPushBrowser(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const subs = new Map<string, unknown>();
    const makeSub = () => ({
      endpoint: "https://push.example/endpoint",
      keys: { p256dh: "cDI1Ng", auth: "YXV0aA" },
      toJSON() {
        return { endpoint: this.endpoint, keys: this.keys };
      },
      unsubscribe: async () => true,
    });
    const worker = {
      async register(_script: string, opts?: { scope?: string }) {
        const scope = opts?.scope ?? "/";
        if (!subs.has(scope)) {
          let held: unknown = null;
          subs.set(scope, {
            scope,
            active: { state: "activated", addEventListener() {}, removeEventListener() {} },
            installing: null,
            waiting: null,
            addEventListener() {},
            removeEventListener() {},
            pushManager: {
              getSubscription: async () => held,
              subscribe: async () => {
                held = makeSub();
                return held;
              },
            },
            unregister: async () => {
              subs.delete(scope);
              return true;
            },
          });
        }
        return subs.get(scope);
      },
      async getRegistration(scope?: string) {
        return subs.get(scope ?? "");
      },
      async getRegistrations() {
        return [...subs.values()];
      },
    };
    Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
  });
}

/** Opens the settings with pushes on for this device, then waits for the switches. */
async function openWithPushOn(page: Page, path: string): Promise<void> {
  await page.context().grantPermissions(["notifications"]);
  await stubPushBrowser(page);
  await page.goto(path);
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
  await page.locator("#push-toggle").click();
  await expect(page.locator("#push-toggle")).toHaveAttribute("aria-checked", "true");
}

const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [320, 390] as const;

for (const width of WIDTHS) {
  for (const colorScheme of SCHEMES) {
    test(`the six switches fit at ${width} px in ${colorScheme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      await page.emulateMedia({ colorScheme });
      await openWithPushOn(page, "/fake.html");
      const switches = page.locator('[role="switch"][data-kind]');
      await expect(switches).toHaveCount(6);
      for (let i = 0; i < 6; i += 1) {
        const box = await switches.nth(i).boundingBox();
        expect(box, `switch ${i}`).not.toBeNull();
        expect(box!.height, `switch ${i} height`).toBeGreaterThanOrEqual(44);
        expect(box!.x, `switch ${i} left`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `switch ${i} right`).toBeLessThanOrEqual(width);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

test("moving a switch sends only that kind and shows the host's answer", async ({ page }) => {
  await openWithPushOn(page, "/fake.html");
  const failed = page.locator('[data-kind="graph_failed"]');
  await expect(failed).toHaveAttribute("aria-checked", "true");
  await failed.click();
  await expect(failed).toHaveAttribute("aria-checked", "false");
  await expect(failed.locator("em")).toHaveText("Off");
  const sent = (await page.evaluate(
    () => window.__fake.sent() as Record<string, unknown>[],
  )) as Record<string, unknown>[];
  expect(sent).toContainEqual(
    expect.objectContaining({ t: "push_prefs_set", kinds: { graph_failed: false } }),
  );
});

test("the switches hide when the host does not announce push_kinds", async ({ page }) => {
  await openWithPushOn(page, "/fake.html?push_kinds=off");
  await expect(page.locator("#push-toggle")).toBeVisible();
  await expect(page.locator('[role="switch"][data-kind]')).toHaveCount(0);
});

test("the general switch is a 44 px switch at 390 px, and off shows no kinds", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.context().grantPermissions(["notifications"]);
  await stubPushBrowser(page);
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.locator("#settings-open").click();
  const general = page.locator("#push-toggle");
  await expect(general).toHaveAttribute("role", "switch");
  await expect(general).toHaveAttribute("aria-checked", "false");
  const box = await general.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator(".pk")).toHaveCount(0);
  await expect(page.locator(".pk-sep")).toHaveCount(0);
  await expect(page.locator("hr")).toHaveCount(0);
});

test("off then on keeps the choices and sends no push_prefs_set", async ({ page }) => {
  await openWithPushOn(page, "/fake.html");
  await expect(page.locator('[data-kind="graph_failed"]')).toHaveAttribute("aria-checked", "true");
  await page.locator("#push-toggle").click();
  await expect(page.locator("#push-toggle")).toHaveAttribute("aria-checked", "false");
  await expect(page.locator(".pk")).toHaveCount(0);
  const setsBefore = await page.evaluate(
    () => (window.__fake.sent() as { t: string }[]).filter((frame) => frame.t === "push_prefs_set").length,
  );
  await page.locator("#push-toggle").click();
  await expect(page.locator("#push-toggle")).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('[data-kind="graph_failed"]')).toHaveAttribute("aria-checked", "true");
  const setsAfter = await page.evaluate(
    () => (window.__fake.sent() as { t: string }[]).filter((frame) => frame.t === "push_prefs_set").length,
  );
  expect(setsAfter).toBe(setsBefore);
});
