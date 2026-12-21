// SPDX-License-Identifier: Apache-2.0
// The in-app PWA install row on the sessions home: it appears only while
// the browser keeps a deferred prompt (or on iOS, where it opens the
// home-screen steps sheet), never when installed or after two dismisses.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function fireInstallPrompt(page: Page, outcome: "accepted" | "dismissed"): Promise<void> {
  await page.evaluate((choice) => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    (event as unknown as Record<string, unknown>).prompt = async () => {
      (window as unknown as Record<string, unknown>).__prompted = true;
    };
    (event as unknown as Record<string, unknown>).userChoice = Promise.resolve({
      outcome: choice,
    });
    window.dispatchEvent(event);
  }, outcome);
}

async function stubStandalone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = ((query: string) => {
      if (query === "(display-mode: standalone)") {
        return {
          matches: true,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
      }
      return original(query);
    }) as typeof window.matchMedia;
  });
}

async function stubDismissedTwice(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem("canopy.install-dismiss-count", "2");
  });
}

async function stubIPhone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148",
      configurable: true,
    });
  });
}

test("the install row appears on the prompt event and hides on accept", async ({
  page,
}) => {
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await expect(page.locator(".install-banner")).toHaveCount(0);
  await fireInstallPrompt(page, "accepted");
  const row = page.locator(".install-banner");
  await expect(row).toBeVisible();
  await expect(page.locator("#install-banner-install")).toHaveText("Install app");
  await page.locator("#install-banner-install").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as Record<string, unknown>).__prompted)).toBe(true);
  await expect(row).toHaveCount(0);
});

test("the install row mutes after two dismisses and stays muted on reload", async ({
  page,
}) => {
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await fireInstallPrompt(page, "accepted");
  const row = page.locator(".install-banner");
  await expect(row).toBeVisible();
  await page.locator("#install-banner-dismiss").click();
  await expect(row).toBeVisible();
  await page.locator("#install-banner-dismiss").click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.locator("main.sessions")).toBeVisible();
  await fireInstallPrompt(page, "accepted");
  await expect(page.locator(".install-banner")).toHaveCount(0);
});

test("the install row never shows when installed", async ({ page }) => {
  await stubStandalone(page);
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await fireInstallPrompt(page, "accepted");
  await expect(page.locator(".install-banner")).toHaveCount(0);
});

test("the install row never shows after two stored dismisses", async ({ page }) => {
  await stubDismissedTwice(page);
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  await fireInstallPrompt(page, "accepted");
  await expect(page.locator(".install-banner")).toHaveCount(0);
});

test("the install row opens the steps sheet on iOS and closes it", async ({
  page,
}) => {
  await stubIPhone(page);
  await page.goto("/fake.html");
  await expect(page.locator("main.sessions")).toBeVisible();
  const row = page.locator(".install-banner");
  await expect(row).toBeVisible();
  await page.locator("#install-banner-install").click();
  const sheet = page.locator('[data-sheet="install"]');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Add to Home Screen");
  await expect(sheet).toContainText("Share");
  await page.locator("#install-close").click();
  await expect(sheet).toHaveCount(0);
});
