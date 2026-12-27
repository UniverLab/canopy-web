// SPDX-License-Identifier: Apache-2.0
// Push notifications against the fake host: the sessions home offers the
// toggle while the hello carries push, turning it on sends push_key then
// push_subscribe, turning it off sends push_unsubscribe, and without the
// feature the row stays hidden. The browser side is stubbed (permission
// granted, one in-memory registration per scope); the frames on the wire
// are the real contract.

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * The browser's push stub. With `keepAcrossReload` the one subscribed scope
 * is remembered in sessionStorage, as a real browser keeps its subscription
 * across a reload of the same tab.
 */
async function stubPushBrowser(page: Page, keepAcrossReload = false): Promise<void> {
  await page.addInitScript((keep: boolean) => {
    const subs = new Map<string, unknown>();
    const SCOPE_KEY = "push-spec-subscribed-scope";
    const makeSub = () => ({
      endpoint: "https://push.example/endpoint",
      keys: { p256dh: "cDI1Ng", auth: "YXV0aA" },
      toJSON() {
        return { endpoint: this.endpoint, keys: this.keys };
      },
      unsubscribe: async () => true,
    });
    const remembered = (scope: string): boolean =>
      keep && sessionStorage.getItem(SCOPE_KEY) === scope;
    const create = (scope: string) => {
      let held: unknown = remembered(scope) ? makeSub() : null;
      subs.set(scope, {
        scope,
        // An active worker, as waitActive requires before a subscribe.
        active: { state: "activated" },
        pushManager: {
          getSubscription: async () => held,
          subscribe: async () => {
            held = makeSub();
            if (keep) {
              sessionStorage.setItem(SCOPE_KEY, scope);
            }
            return held;
          },
        },
        unregister: async () => {
          subs.delete(scope);
          if (keep) {
            sessionStorage.removeItem(SCOPE_KEY);
          }
          return true;
        },
      });
      return subs.get(scope);
    };
    if (keep) {
      // Headless Chromium reads Notification.permission as "denied" even
      // with the grant in place (permissions.query says granted), so the
      // kept-subscription scenario pins the reading the spec starts from.
      Object.defineProperty(Notification, "permission", { get: () => "granted", configurable: true });
    }
    const worker = {
      async register(_script: string, opts?: { scope?: string }) {
        const scope = opts?.scope ?? "/";
        return subs.get(scope) ?? create(scope);
      },
      async getRegistration(scope?: string) {
        const key = scope ?? "";
        if (!subs.has(key) && remembered(key)) {
          return create(key);
        }
        return subs.get(key);
      },
      async getRegistrations() {
        return [...subs.values()];
      },
    };
    Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
  }, keepAcrossReload);
}

const sentTypes = (page: Page) =>
  page.evaluate(() => window.__fake.sent().map((frame) => (frame as { t?: string }).t));

test("the settings view toggles notifications and sends the push frames", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await stubPushBrowser(page);
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
  const toggle = page.locator("#push-toggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect.poll(() => sentTypes(page)).toContain("push_subscribe");
  const sent = (await page.evaluate(
    () => window.__fake.sent() as Record<string, unknown>[],
  )) as Record<string, unknown>[];
  expect(sent).toContainEqual(
    expect.objectContaining({ t: "push_key", req: expect.any(String) }),
  );
  const sub = sent.find((frame) => frame.t === "push_subscribe");
  expect(sub).toMatchObject({
    endpoint: "https://push.example/endpoint",
    p256dh: "cDI1Ng",
    auth: "YXV0aA",
  });
  // The control shows the answered state: off until the host's ok lands.
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect.poll(() => sentTypes(page)).toContain("push_unsubscribe");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

// After a reload the browser still holds the subscription: the reconnect's
// hello restores the control to on and re-sends the same endpoint once.
test("a reload restores notifications as on and re-sends the same subscription", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    // The origin is named: an origin-less grant does not hold across a reload.
    const origin = new URL(String(testInfo.project.use.baseURL)).origin;
    await context.grantPermissions(["notifications"], { origin });
    const page = await context.newPage();
    await stubPushBrowser(page, true);
    await page.goto("/fake.html");
    await expect(page.locator("main.sessions")).toBeVisible();
    await page.locator("#settings-open").click();
    const toggle = page.locator("#push-toggle");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const first = (await page.evaluate(
      () => window.__fake.sent() as Record<string, unknown>[],
    )).find((frame) => frame.t === "push_subscribe");
    expect(first).toBeDefined();

    await page.reload();
    await expect(page.locator("main.sessions")).toBeVisible();
    await expect.poll(() => sentTypes(page)).toContain("push_subscribe");
    await page.locator("#settings-open").click();
    await expect(page.locator("#push-toggle")).toHaveAttribute("aria-checked", "true");
    const again = (await page.evaluate(
      () => window.__fake.sent() as Record<string, unknown>[],
    )).filter((frame) => frame.t === "push_subscribe");
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ endpoint: first?.endpoint });
  } finally {
    await context.close();
  }
});

test("the toggle hides without the push feature", async ({ page, context }) => {
  await context.grantPermissions(["notifications"]);
  await stubPushBrowser(page);
  await page.goto("/fake.html?push=off");
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
  await expect(page.locator(".push-row")).toHaveCount(0);
  await expect(page.locator("#push-toggle")).toHaveCount(0);
});

// The header bell (FR1, FR8): an owner sees it on the home at a 360 px
// phone, sharing one header row with the host chip, and at least 44 px
// square; a guest gets no bell at all.
test("the notification bell shares the header row at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  const bell = page.locator(".topbar #notif-bell");
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAttribute("aria-label", /^Notifications/);
  const boxes = await page.evaluate(() => {
    const read = (sel: string) => {
      const el = document.querySelector(sel);
      return el === null ? null : el.getBoundingClientRect();
    };
    const bellBox = read(".topbar #notif-bell");
    const hostBox = read(".topbar .host");
    return {
      bell: bellBox === null ? null : { top: bellBox.top, width: bellBox.width, height: bellBox.height },
      host: hostBox === null ? null : { top: hostBox.top, height: hostBox.height },
    };
  });
  expect(boxes.bell).not.toBeNull();
  expect(boxes.bell!.width).toBeGreaterThanOrEqual(44);
  expect(boxes.bell!.height).toBeGreaterThanOrEqual(44);
  // One row: the bell and the host chip share the header's line, centred on each other.
  expect(boxes.host).not.toBeNull();
  const bellCentre = boxes.bell!.top + boxes.bell!.height / 2;
  const hostCentre = boxes.host!.top + boxes.host!.height / 2;
  expect(Math.abs(bellCentre - hostCentre)).toBeLessThanOrEqual(8);
});

test("a guest gets no notification bell", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator("#notif-bell")).toHaveCount(0);
});
