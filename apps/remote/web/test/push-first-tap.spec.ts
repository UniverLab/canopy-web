// SPDX-License-Identifier: Apache-2.0
// The first tap on the Notifications switch in a fresh browser context: the real Chromium
// registers the push worker for the host's scope, and pushManager.subscribe
// must run once, only once the registration has an active worker. The
// subscribe call is replaced by a fake that records whether the registration
// it runs for was active at the call; the switch must end on aria-checked "true" (on).

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// Wraps register so each returned registration is found again from its
// pushManager, and replaces subscribe with a fake that records the
// registration's active worker at the call.
async function trackFirstTap(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const calls: boolean[] = [];
    (globalThis as unknown as { __subscribeCalls: boolean[] }).__subscribeCalls = calls;
    const tracked = new WeakMap<object, ServiceWorkerRegistration>();
    const register = ServiceWorkerContainer.prototype.register;
    ServiceWorkerContainer.prototype.register = async function (
      this: ServiceWorkerContainer,
      ...args: Parameters<ServiceWorkerContainer["register"]>
    ) {
      const reg = await register.apply(this, args);
      tracked.set(reg.pushManager, reg);
      return reg;
    };
    PushManager.prototype.subscribe = async function (this: PushManager) {
      const reg = tracked.get(this);
      if (!reg) {
        throw new Error("registration not tracked");
      }
      calls.push(reg.active !== null);
      const endpoint = "https://push.example/endpoint";
      const keys = { p256dh: "cDI1Ng", auth: "YXV0aA" };
      return {
        endpoint,
        keys,
        toJSON: () => ({ endpoint, keys }),
        unsubscribe: async () => true,
      } as unknown as PushSubscription;
    };
  });
}

test("the first tap turns notifications on: subscribe runs once, with an active worker", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    await context.grantPermissions(["notifications"]);
    const page = await context.newPage();
    await trackFirstTap(page);
    await page.goto("/fake.html");
    await expect(page.locator("main.sessions")).toBeVisible();
    await page.locator("#settings-open").click();
    const toggle = page.locator("#push-toggle");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const calls = await page.evaluate(
      () => (globalThis as unknown as { __subscribeCalls: boolean[] }).__subscribeCalls,
    );
    expect(calls).toEqual([true]);
  } finally {
    await context.close();
  }
});
