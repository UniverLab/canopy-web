// SPDX-License-Identifier: Apache-2.0
// Push notifications against the fake host: the sessions home offers the
// toggle while the hello carries push, turning it on sends push_key then
// push_subscribe, turning it off sends push_unsubscribe, and without the
// feature the row stays hidden. The browser side is stubbed (permission
// granted, one in-memory registration per scope); the frames on the wire
// are the real contract.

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
  await expect(toggle).toHaveText("Turn on");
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
  await expect(toggle).toHaveText("Turn off");
  await toggle.click();
  await expect.poll(() => sentTypes(page)).toContain("push_unsubscribe");
  await expect(toggle).toHaveText("Turn on");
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
