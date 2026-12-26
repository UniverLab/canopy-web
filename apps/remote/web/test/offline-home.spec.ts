// SPDX-License-Identifier: Apache-2.0
// Offline home E2E: going offline and reloading renders the tactile hive
// (.hive-loading[data-mode="offline"]) with zero spinners/progressbars,
// retains cached shelf rows from localStorage, and destroys the hive when
// returning online.

import { expect, test } from "@playwright/test";

test("offline home renders tactile hive with cached shelf and tears down on online", async ({
  context,
  page,
}) => {
  await page.goto("/fake.html");
  await expect(page.locator('[data-tab="files"]')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("canopy.remote.offline-shelf.v1");
        return raw !== null && raw.includes("file_id");
      }),
    )
    .toBe(true);

  // Wait for the offline Service Worker to activate and cache the dev shell
  // modules across one controlled reload before cutting the network.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(page.locator('[data-tab="files"]')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);

  await context.setOffline(true);
  await page.reload();

  const hive = page.locator('.hive-loading[data-mode="offline"]');
  await expect(hive).toBeVisible();
  await expect(hive.locator(".hive-status")).toHaveText("offline · cached shelf available");
  await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
  await expect(page.locator(".spinner")).toHaveCount(0);

  // The tabs wait for the first session list, which an offline reload never
  // gets: the stage keeps the hive and one Files tab, and that tab opens the
  // cached shelf. Sessions and Graphs stay hidden, and the cache stays stored.
  await expect(page.locator('[data-tab="files"]')).toBeVisible();
  await expect(page.locator('[data-tab="sessions"]')).toHaveCount(0);
  await page.locator('[data-tab="files"]').click();
  await expect(page.locator(".shelf-item").first()).toBeVisible();
  await page.locator('[data-tab="files"]').click();
  await expect(hive).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("canopy.remote.offline-shelf.v1");
        return raw !== null && raw.includes("file_id");
      }),
    )
    .toBe(true);

  await context.setOffline(false);
  await expect(hive).toHaveCount(0);
});

test("offline home without cached files shows the hive alone", async ({ context, page }) => {
  await page.goto("/fake.html");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);

  await page.evaluate(() => localStorage.removeItem("canopy.remote.offline-shelf.v1"));
  await context.setOffline(true);
  await page.reload();

  const hive = page.locator('.hive-loading[data-mode="offline"]');
  await expect(hive).toBeVisible();
  await expect(hive.locator(".hive-status")).toHaveText("offline · waiting for network");
  await expect(page.locator('[data-tab]')).toHaveCount(0);

  await context.setOffline(false);
  await expect(hive).toHaveCount(0);
});
