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

/** Every non-empty input frame the page sent, decoded, in order. */
async function typedInputs(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const frames = window.__fake.sent() as { t?: string; data?: string }[];
    return frames
      .filter((frame) => frame.t === "input" && frame.data !== undefined)
      .map((frame) => atob(frame.data ?? ""))
      .filter((text) => text !== "");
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
  // A session-pane upload writes itself into the open session: no chip,
  // one text per file, in the order chosen, with a trailing space.
  await expect(page.locator("#session-pane .upload-attach")).toHaveCount(0);
  const written = async (): Promise<string[]> => (await typedInputs(page)).filter((text) => text.startsWith("Attachment: "));
  await expect.poll(written).toHaveLength(fixtures.length);
  // A second write would land after the first count matched: let it arrive, then check the exact list.
  await page.waitForTimeout(300);
  const texts = await written();
  expect(texts).toHaveLength(fixtures.length);
  fixtures.forEach((fixture, index) => {
    expect(texts[index]).toMatch(new RegExp(`^Attachment: \\S*${fixture.name.replace(".", "\\.")} $`));
  });

  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#files-pane .shelf-section-title").first()).toHaveText("From agent");
  await expect(page.locator("#files-pane .shelf-section-title").nth(1)).toHaveText("Yours");
  const yours = page.locator("#files-pane .shelf-section", { hasText: "Yours" });

  for (const fixture of fixtures) {
    const cell = yours.locator(`.shelf-cell[title="${fixture.name}"]`);
    await expect(cell).toBeVisible();
  }
  // The rows carry no Download: it lives in the viewer.
  await expect(yours.locator(".shelf-download")).toHaveCount(0);
  // Each file opens in the viewer, where Download saves the same bytes.
  for (const fixture of fixtures) {
    const cell = yours.locator(`.shelf-cell[title="${fixture.name}"]`);
    await cell.click();
    const download = page.locator("#shelf-viewer #shelf-download");
    await expect(download).toBeVisible();
    const event = page.waitForEvent("download");
    await download.click();
    const saved = await event;
    const path = await saved.path();
    expect(path).not.toBeNull();
    expect(readFileSync(path as string).equals(fixture.buffer)).toBe(true);
    await expect(download).toHaveAttribute("href", /^blob:/);
    await page.locator("#shelf-viewer-close").click();
    await expect(page.locator("#shelf-viewer")).toHaveCount(0);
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

test("attaches a shelved file from its Files viewer and types its Attachment chip with no upload", async ({
  page,
}) => {
  await openSession(page);
  await expect(page.locator("#term-attach-shelf")).toHaveCount(0);

  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#pane-tab-files").click();
  await page.locator('#files-pane .shelf-cell[title="host-mark.png"]').click();
  const attach = page.locator("#shelf-viewer #shelf-attach");
  await expect(attach).toHaveText("Attach to session");
  await attach.click();

  // The viewer closes, the session pane shows, and the reference is typed
  // with no newline: nothing is submitted and no upload starts.
  await expect(page.locator("#shelf-viewer")).toHaveCount(0);
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect.poll(() => typedInputs(page)).toContain("\x1b[200~/home/u/shelf/host-mark.png\x1b[201~");
  // Typed once, the path alone in its own bracketed paste: nothing is submitted.
  expect(await typedInputs(page)).toEqual(["\x1b[200~/home/u/shelf/host-mark.png\x1b[201~"]);
  expect((await frameTypes(page)).filter((type) => type.startsWith("shelf_put"))).toEqual([]);
});

test("at 360 px the toolbar keeps only the paperclip and the viewer offers Attach to session", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openSession(page);
  await expect(page.locator("#term-attach")).toBeVisible();
  await expect(page.locator("#term-attach-shelf")).toHaveCount(0);

  await page.locator("#pane-tab-files").click();
  await page.locator('#files-pane .shelf-cell[title="host-mark.png"]').click();
  const download = page.locator("#shelf-viewer #shelf-download");
  const attach = page.locator("#shelf-viewer #shelf-attach");
  await expect(attach).toBeVisible();
  // At 360 px the bar may wrap, so the check is the order in the bar:
  // Attach is the element right after Download.
  const nextId = await download.evaluate((el) => el.nextElementSibling?.id ?? "");
  expect(nextId).toBe("shelf-attach");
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

/** Every typed attachment text the page sent, in order. */
async function typedAttachments(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const frames = window.__fake.sent() as { t?: string; data?: string }[];
    return frames
      .filter((frame) => frame.t === "input" && frame.data !== undefined)
      .map((frame) => atob(frame.data ?? ""))
      .filter((text) => text.startsWith("Attachment: "));
  });
}

test("a session-pane upload writes itself into the session once, with no chip", async ({ page }) => {
  await openSession(page);
  await page.locator("#upload-input").setInputFiles([textFixture()]);
  await expect.poll(() => typedAttachments(page)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(await typedAttachments(page)).toEqual(["Attachment: /home/u/demo/notes.txt "]);
  await expect(page.locator("#session-pane .upload-attach")).toHaveCount(0);
});

test("a Files-pane upload shows a chip; tapping it shows the session and writes once", async ({ page }) => {
  await openSession(page);
  await page.locator("#pane-tab-files").click();
  await page.locator('#files-pane input[aria-label="Choose files to upload"]').setInputFiles([textFixture()]);
  const chip = page.locator("#files-pane .upload-attach", { hasText: "notes.txt" });
  await expect(chip).toBeVisible();
  // Nothing is written until the chip is tapped: the Files pane only stores.
  expect(await typedAttachments(page)).toEqual([]);

  await chip.click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect.poll(() => typedAttachments(page)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(await typedAttachments(page)).toEqual(["Attachment: /home/u/demo/notes.txt "]);
  await expect(page.locator("#files-pane .upload-attach")).toHaveCount(0);
});

test("an upload that finishes while the person is in the Files pane writes nothing until the session shows", async ({
  page,
}) => {
  await openSession(page, "?upload=hold");
  await page.locator("#upload-input").setInputFiles([textFixture()]);
  // The upload is fully sent; the host holds its completion back.
  await expect
    .poll(() =>
      page.evaluate(
        () => (window.__fake.sent() as { t?: string }[]).filter((frame) => frame.t === "shelf_put_end").length,
      ),
    )
    .toBe(1);
  await page.locator("#pane-tab-files").click();
  await page.evaluate(() => window.__fakeUploadRelease?.());
  // The file reaches the shelf while the Files pane is showing: nothing is typed.
  await expect(page.locator('#files-pane .shelf-cell[title="notes.txt"]')).toBeVisible();
  expect(await typedAttachments(page)).toEqual([]);

  // Back in the session, the waiting text is written once, with no chip.
  await page.locator("#pane-tab-session").click();
  await expect(page.locator("#session-pane")).toBeVisible();
  await expect.poll(() => typedAttachments(page)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(await typedAttachments(page)).toEqual(["Attachment: /home/u/demo/notes.txt "]);
  await expect(page.locator("#session-pane .upload-attach")).toHaveCount(0);
});
