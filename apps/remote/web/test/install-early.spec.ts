// SPDX-License-Identifier: Apache-2.0
// The install entry survives a prompt that fires while the identity request
// is still pending: the browser's beforeinstallprompt lands before the owner
// is known, and the header account menu still offers Install app once the
// identity arrives.
import { expect, test } from "@playwright/test";

test("a prompt fired while the identity is pending still shows the menu entry", async ({
  page,
}) => {
  let releaseIdentity: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    releaseIdentity = resolve;
  });
  await page.route("**/auth/me", async (route) => {
    await released;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ login: "owner", uid: 1 }),
    });
  });

  // A session hint makes the page ask /auth/me at all; without it the
  // signed-out landing paints and no identity request is made.
  await page.addInitScript(() => {
    window.localStorage.setItem("canopy.remote.session", "1");
  });
  await page.goto("/");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("beforeinstallprompt", { cancelable: true }));
  });
  releaseIdentity();

  await expect(page.locator("#install-menu")).toHaveCount(1);
});
