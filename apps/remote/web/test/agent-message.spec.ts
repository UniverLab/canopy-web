// SPDX-License-Identifier: Apache-2.0
// A message an agent sent with the notify action: the simulated host raises
// it as a stored row, the bell lists it, and a tap on the row opens its session,
// or the sessions home with "That session is gone." when the session is gone.
import { expect, test, type Page } from "@playwright/test";

// The fake host seeds row 1 (the file_received row); the next raised row is 2.
const RAISED_ROW = "2";

async function raiseMessage(page: Page, sessionId: string): Promise<void> {
  await page.evaluate((session) => {
    window.__fake.raiseNotification!({
      kind: "agent_message",
      title: "Build bot",
      body: "Repo · Build bot: the build is green",
      graph_id: null,
      session_id: session,
      file_id: null,
    });
  }, sessionId);
}

test("an agent message lands in the centre and its row opens the session", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await raiseMessage(page, "smoke");
  await page.locator("#notif-bell").click();
  const row = page.locator(`.notif-row.is-unread[data-notif-id="${RAISED_ROW}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText("Repo · Build bot: the build is green");
  await row.click();
  await expect(page.locator("#swipe-session-view")).toBeVisible();
  await expect(page.locator("#pane-tab-files")).toBeVisible();
});

test("a message whose session is gone opens the sessions home with the note", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await raiseMessage(page, "no-such-session");
  await page.locator("#notif-bell").click();
  await page.locator(`.notif-row.is-unread[data-notif-id="${RAISED_ROW}"]`).click();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await expect(page.locator('[role="status"]', { hasText: "That session is gone." })).toBeVisible();
});
