// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { pdfFixture, textFixture, zipFixture } from "./fixtures/upload-files.js";
import type { UploadFixture } from "./fixtures/upload-files.js";

async function terminalText(page: Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

async function frameTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => (window.__fake.sent() as { t?: string }[]).map((frame) => frame.t ?? ""));
}

async function lastInput(page: Page): Promise<string> {
  return page.evaluate(() => {
    const frames = window.__fake.sent() as { t?: string; data?: string }[];
    const input = [...frames].reverse().find((frame) => frame.t === "input");
    return input?.data === undefined ? "" : atob(input.data);
  });
}

async function openSession(page: Page, search = ""): Promise<void> {
  await page.goto(`/fake.html${search}`);
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

function upload(page: Page, fixtures: UploadFixture[]): Promise<void> {
  return page
    .locator("#upload-input")
    .setInputFiles(fixtures.map((file) => ({ name: file.name, mimeType: file.mimeType, buffer: file.buffer })))
    .then(() => undefined);
}

test("uploads txt, pdf and zip and downloads the same bytes", async ({ page }) => {
  await openSession(page);
  await expect(page.locator("#term-attach")).toBeVisible();

  const fixtures = [textFixture(), pdfFixture(), zipFixture()];
  await upload(page, fixtures);

  await expect
    .poll(() =>
      page.evaluate(
        () => (window.__fake.sent() as { t?: string }[]).filter((frame) => frame.t === "shelf_put_end").length,
      ),
    )
    .toBe(fixtures.length);
  // The session pane paints its own tray; the hidden Files pane keeps
  // none behind it, so the visible tray holds one chip per upload.
  await expect(page.locator("#session-pane .upload-attach")).toHaveCount(fixtures.length);

  // The Attach chip types the host's path as input bytes, then goes.
  const chip = page.locator("#session-pane .upload-attach", { hasText: "notes.txt" });
  await chip.click();
  const typed = await page.evaluate(() => {
    const frames = window.__fake.sent() as { t?: string; data?: string }[];
    const input = [...frames].reverse().find((frame) => frame.t === "input");
    return input?.data === undefined ? "" : atob(input.data);
  });
  expect(typed).toBe("Attachment: /home/u/demo/notes.txt");
  await expect(chip).toHaveCount(0);

  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#files-pane .shelf-section-title").first()).toHaveText("From agent");
  await expect(page.locator("#files-pane .shelf-section-title").nth(1)).toHaveText("Yours");
  const yours = page.locator("#files-pane .shelf-section", { hasText: "Yours" });

  for (const fixture of fixtures) {
    const cell = yours.locator(`.shelf-cell[title="${fixture.name}"]`);
    await expect(cell).toBeVisible();
    const item = cell.locator("xpath=..");
    const download = item.locator(".shelf-download");
    // The bytes may still be in transit: the link fetches on the tap.
    const event = page.waitForEvent("download");
    await download.click();
    const saved = await event;
    const path = await saved.path();
    expect(path).not.toBeNull();
    expect(readFileSync(path as string).equals(fixture.buffer)).toBe(true);
    await expect(download).toHaveAttribute("href", /^blob:/);
  }
});

test("refuses a 25 MiB upload before any data flows", async ({ page }) => {
  await openSession(page);
  await upload(page, [
    { name: "huge.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(25 * 1024 * 1024) },
  ]);
  const error = page.locator("#session-pane .upload-error");
  await expect(error).toContainText("huge.bin");
  await expect(error).toContainText("too_large");
  const parts = await page.evaluate(
    () => (window.__fake.sent() as { t?: string }[]).filter((frame) => frame.t === "shelf_put_part").length,
  );
  expect(parts).toBe(0);
});

test("picks a shelved file and types its Attachment chip with no upload", async ({ page }) => {
  await openSession(page);
  await expect(page.locator("#term-attach-shelf")).toBeVisible();

  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#term-attach-shelf").click();
  const sheet = page.locator('[data-sheet="shelf"]');
  await expect(sheet).toBeVisible();

  // The union is one flat list, oldest first. The host's push lands two
  // seconds after attach; once it is here, the whole order is stable.
  // The picker sheet carries its own grid over the hidden Files page.
  await expect(page.locator('[data-sheet="shelf"] .shelf-cell[title="pushed.png"]')).toHaveCount(1);
  const titles = await page
    .locator('[data-sheet="shelf"] .shelf-cell')
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("title")));
  expect(titles).toEqual([
    "host-mark.png",
    "capture.jpg",
    "layout.svg",
    "gradient.png",
    "pushed.png",
  ]);
  // The picker attaches on metadata and starts no upload: the Files
  // page behind it may still fetch previews, so only put frames matter.
  expect((await frameTypes(page)).filter((type) => type.startsWith("shelf_put"))).toEqual([]);

  await page.locator('[data-sheet="shelf"] .shelf-cell[title="host-mark.png"]').click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => lastInput(page)).toBe("Attachment: /home/u/shelf/host-mark.png");
  expect((await frameTypes(page)).filter((type) => type.startsWith("shelf_put"))).toEqual([]);
});

test("a guest without upload sees the forbidden message", async ({ page }) => {
  await openSession(page, "?upload=denied");
  await expect(page.locator("#term-attach")).toBeVisible();
  await upload(page, [textFixture()]);
  const error = page.locator("#session-pane .upload-error");
  await expect(error).toContainText("notes.txt");
  await expect(error).toContainText("forbidden");
});

test("a hello without shelf_upload renders no paperclip and no shelf entry", async ({ page }) => {
  await openSession(page, "?upload=off");
  await expect(page.locator("#term-attach")).toHaveCount(0);
  await expect(page.locator("#term-attach-shelf")).toHaveCount(0);
  await expect(page.locator("#upload-input")).toHaveCount(0);
});
