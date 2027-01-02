// SPDX-License-Identifier: Apache-2.0
// The viewer fits media larger than its stage: a 2000 px image and a
// 1920 px video keep their aspect ratio inside the stage with no
// scrollbar, on computer and on phone. The files on the fake host are
// small, so the test swaps in generated media larger than the viewport
// and measures the real boxes: the fit lives in the classes, which is
// what the viewer paints on every file.
import { expect, test, type Page } from "@playwright/test";

/** Opens the smoke session's Files page and the named file's viewer. */
async function openViewer(page: Page, name: string): Promise<void> {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  // The computer layout hides the phone tabs: the bar carries its own.
  if (await page.locator("#bar-tab-files").isVisible()) {
    await page.locator("#bar-tab-files").click();
  } else {
    await expect(page.locator("#pane-tab-files")).toBeVisible();
    await page.locator("#pane-tab-files").click();
  }
  await page.locator(`.shelf-cell[title="${name}"]`).first().click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
}

/** The Delete button draws its trash icon. */
async function expectTrashDelete(page: Page): Promise<void> {
  const del = page.locator("#shelf-delete");
  await expect(del).toBeVisible();
  await expect(del.locator("svg")).toBeVisible();
}

/** Swaps a generated 2000x1250 still into the viewer's image element. */
async function showLargeImage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2000;
    canvas.height = 1250;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("no 2d context");
    }
    ctx.fillStyle = "#123456";
    ctx.fillRect(0, 0, 2000, 1250);
    const img = document.querySelector<HTMLImageElement>("#shelf-viewer-img");
    if (!img) {
      throw new Error("no viewer image");
    }
    img.src = canvas.toDataURL("image/png");
  });
  await expect
    .poll(() => page.evaluate(() => document.querySelector<HTMLImageElement>("#shelf-viewer-img")?.naturalWidth))
    .toBe(2000);
}

/** Records a 1920x1080 clip off a canvas and swaps it into the viewer.
 * The frame changes while recording so the encoder emits real frames even
 * when the suite loads the machine, and the wait covers a slow decode. */
async function showLargeVideo(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("no 2d context");
    }
    let frame = 0;
    let alive = true;
    const draw = (): void => {
      if (!alive) {
        return;
      }
      frame += 1;
      ctx.fillStyle = "#654321";
      ctx.fillRect(0, 0, 1920, 1080);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 100 + frame * 20, 40);
      requestAnimationFrame(draw);
    };
    draw();
    const stream = canvas.captureStream(30);
    const candidates = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    const mime = candidates.find((m) => {
      try {
        return MediaRecorder.isTypeSupported(m);
      } catch {
        return false;
      }
    });
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start(100);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    recorder.stop();
    await stopped;
    alive = false;
    for (const track of stream.getTracks()) {
      track.stop();
    }
    if (chunks.length === 0) {
      throw new Error("the recorder emitted no data");
    }
    const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
    if (!video) {
      throw new Error("no viewer video");
    }
    video.hidden = false;
    document.querySelector<HTMLImageElement>("#shelf-viewer-img")?.setAttribute("hidden", "");
    video.muted = true;
    video.src = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
    video.load();
  });
  await expect
    .poll(
      () => page.evaluate(() => document.querySelector<HTMLVideoElement>("#shelf-viewer-video")?.videoWidth),
      { timeout: 15000 },
    )
    .toBe(1920);
}

interface Fit {
  stageW: number;
  stageH: number;
  scrollW: number;
  scrollH: number;
  boxW: number;
  boxH: number;
  natW: number;
  natH: number;
}

async function measureImage(page: Page): Promise<Fit> {
  return page.evaluate(() => {
    const stage = document.querySelector(".viewer-stage") as HTMLElement;
    const img = document.querySelector<HTMLImageElement>("#shelf-viewer-img");
    if (!stage || !img) {
      throw new Error("no viewer stage");
    }
    const box = img.getBoundingClientRect();
    return {
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      scrollW: stage.scrollWidth,
      scrollH: stage.scrollHeight,
      boxW: box.width,
      boxH: box.height,
      natW: img.naturalWidth,
      natH: img.naturalHeight,
    };
  });
}

async function measureVideo(page: Page): Promise<Fit> {
  return page.evaluate(() => {
    const stage = document.querySelector(".viewer-stage") as HTMLElement;
    const video = document.querySelector<HTMLVideoElement>("#shelf-viewer-video");
    if (!stage || !video) {
      throw new Error("no viewer stage");
    }
    const box = video.getBoundingClientRect();
    return {
      stageW: stage.clientWidth,
      stageH: stage.clientHeight,
      scrollW: stage.scrollWidth,
      scrollH: stage.scrollHeight,
      boxW: box.width,
      boxH: box.height,
      natW: video.videoWidth,
      natH: video.videoHeight,
    };
  });
}

/** The media fits the free stage, keeping its ratio, with no scrollbar. */
function expectFit(fit: Fit): void {
  expect(fit.scrollW).toBeLessThanOrEqual(fit.stageW);
  expect(fit.scrollH).toBeLessThanOrEqual(fit.stageH);
  expect(fit.boxW).toBeLessThanOrEqual(fit.stageW + 1);
  expect(fit.boxH).toBeLessThanOrEqual(fit.stageH + 1);
  expect(fit.boxW).toBeGreaterThan(0);
  expect(fit.boxH).toBeGreaterThan(0);
  expect(Math.abs(fit.boxW / fit.boxH - fit.natW / fit.natH)).toBeLessThan(0.02);
}

test("a 2000 px image and a 1920 px video fit the viewer at 1280x900", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openViewer(page, "gradient.png");
  await expectTrashDelete(page);

  await showLargeImage(page);
  expectFit(await measureImage(page));

  await showLargeVideo(page);
  expectFit(await measureVideo(page));
});

test("a 2000 px image and a 1920 px video fit the viewer at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openViewer(page, "gradient.png");
  await expectTrashDelete(page);

  await showLargeImage(page);
  expectFit(await measureImage(page));

  await showLargeVideo(page);
  expectFit(await measureVideo(page));
});
