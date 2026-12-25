// SPDX-License-Identifier: Apache-2.0
// The settings view's AI-chats section against the fake host: shown only
// when the computer announced its MCP tokens (?mcp=on), absent without it.
// At 320 and 390 px in both colour schemes the section fits (no horizontal
// scroll) and each copy button is at least 44 px tall. A copy the browser
// accepts says Copied; a copy it refuses leaves the text selected.

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const SCHEMES = ["light", "dark"] as const;
const WIDTHS = [320, 390] as const;

async function openSettings(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("main.sessions")).toBeVisible();
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-view")).toBeVisible();
}

/** Makes the clipboard refuse: no async API, and execCommand says no. */
async function refuseClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    document.execCommand = () => false;
  });
}

for (const width of WIDTHS) {
  for (const colorScheme of SCHEMES) {
    test(`the AI-chats section fits at ${width} px in ${colorScheme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      await page.emulateMedia({ colorScheme });
      await openSettings(page, "/fake.html?mcp=on");
      const section = page.locator('section[aria-label="AI chats"]');
      await expect(section).toBeVisible();
      await page.locator("details.ai-where summary").click();
      const buttons = page.locator("button.ai-copy");
      await expect(buttons).toHaveCount(3);
      for (let i = 0; i < 3; i += 1) {
        const box = await buttons.nth(i).boundingBox();
        expect(box, `copy button ${i}`).not.toBeNull();
        expect(box!.height, `copy button ${i} height`).toBeGreaterThanOrEqual(44);
        expect(box!.x, `copy button ${i} left`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `copy button ${i} right`).toBeLessThanOrEqual(width);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

test("the section is absent without the computer's MCP tokens", async ({ page }) => {
  await openSettings(page, "/fake.html");
  await expect(page.locator("#settings-view")).toBeVisible();
  await expect(page.locator('section[aria-label="AI chats"]')).toHaveCount(0);
});

test("a copy the browser accepts says Copied and copies the command", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __copied: string[] }).__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copied: string[] }).__copied.push(text);
        },
      },
      configurable: true,
    });
  });
  await openSettings(page, "/fake.html?mcp=on");
  const button = page.locator('button.ai-copy[data-ai-step="0"]');
  await button.click();
  await expect(button).toHaveText("Copied");
  await expect(page.locator('[data-ai-status="0"]')).toHaveText("Copied");
  const copied = await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
  expect(copied).toEqual(["canopy remote mcp oauth read"]);
  await expect(button).toHaveText("Copy the command", { timeout: 5000 });
});

test("a refused copy leaves the text selected for a hand copy", async ({ page }) => {
  await refuseClipboard(page);
  await openSettings(page, "/fake.html?mcp=on");
  await page.locator('button.ai-copy[data-ai-step="1"]').click();
  await expect(page.locator('[data-ai-status="1"]')).toContainText("Could not copy");
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
  expect(selected).toBe("https://remote.univerlab.org/mcp");
});
