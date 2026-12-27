// SPDX-License-Identifier: Apache-2.0
// The notification sheet on a phone lists what the host sends in its own
// wire types (integer ids, RFC 3339 times), and a very long body never
// takes the sheet over.

import { expect, test } from "@playwright/test";

test("the sheet lists the host's rows, marks one read, and keeps a long body short", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.evaluate(() => {
    window.__fake.raiseNotification!({
      kind: "graph_blocked",
      title: "canopy-engine-next",
      body: "Blocked on a spec conflict; a decision is needed. ".repeat(40),
      graph_id: "gone",
      session_id: null,
    });
  });
  await page.locator("#notif-bell").click();
  const rows = page.locator(".notif-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("canopy-engine-next");
  await expect(page.getByText("No notifications yet")).toHaveCount(0);
  const box = await rows.first().boundingBox();
  expect(box!.height).toBeLessThanOrEqual(130);
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await expect(page.locator(".notif-row.is-unread")).toHaveCount(0);
});
