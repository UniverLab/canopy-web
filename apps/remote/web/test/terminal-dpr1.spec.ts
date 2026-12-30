// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// Audit finding U5 (2026-11-01, second pass): at devicePixelRatio 1
// (common desktop monitors) the 14 px face rasterised a hyphen as a
// single ~1 device-px row and the composited terminal showed a whisper
// of it: VIA-TECLADO read as "VIA TECLADO". The fix draws the computer
// layout at its final size — 16 px, no transform — with xterm's DOM
// renderer instead of WebGL, over an opaque background, so the operating
// system smooths the glyphs and the mouse maps unscaled cells.
//
// The pixels are read from the composited screenshot, not from a canvas
// backing store: a canvas readback would show the stroke either way,
// while what U5 broke is what reaches the screen after the composite —
// and a screenshot IS the composited web page.
//
// Known headless limitation, out of scope like the DPR-3 case: WebGL
// canvas screenshots composite black at DPR 2+ inside this suite, so the
// pixel truth lives at DPR 1, the affected density. DPR 2+ keeps the
// WebGL renderer (the unit tests pin the gate's constants).

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

// VIA-TECLADO sits at a known 80×24 cell: the line is cursor-addressed to
// 1-based row 12, col 25 — 0-based row 11, col 24 — on a cleared screen.
const LINE_ROW = 11;
// The V of the line: a letter cell for the ink-height reference. Three
// cells right (col 27) is the hyphen.
const V_COL = 24;
const HYPHEN_COL = 27;
// A full-block band below the line: customGlyphs draws U+2588
// full-bleed, so those cells hold nothing but true foreground ink
// grounded in the same palette the terminal paints with.
const BLOCK_ROW = 14;
const BLOCK_COL = 40;

interface Ink {
  /** Pixels at or past the foreground reference floor. */
  wrtForeground: number;
  /** The brightest pixel of the cell. */
  max: number;
}

interface Replay {
  imgW: number;
  imgH: number;
  cellW: number;
  cellH: number;
  background: number;
  block: number;
  vLetter: Ink;
  hyphen: Ink;
}

async function openSmoke(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await page.waitForFunction(() => (window.__fake.terminalText() || "").includes("hello from the host"));
  // This suite renders at DPR 1; the browser must agree.
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);
  // The DOM renderer stays at DPR 1 on the computer layout: no WebGL
  // canvas, so the operating system smooths the glyphs.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelectorAll(".term-host canvas:not(.xterm-link-layer)").length,
      ),
    )
    .toBe(0);
  // Cells measured on a fallback face would be meaningless: demand the
  // real face at the size the terminal opens with.
  expect(await page.evaluate(() => document.fonts.check('16px "JetBrains Mono"'))).toBe(true);
  // Opaque: the DOM renderer paints over the theme background, which keeps
  // box drawing continuous and lets the OS smooth the glyphs.
  expect(
    await page.evaluate(() => {
      const host = document.querySelector(".term-host") as (HTMLElement & {
        __xterm?: { options?: Record<string, unknown> };
      }) | null;
      return host?.__xterm?.options?.["allowTransparency"] ?? null;
    }),
  ).toBe(false);
}

async function gridOf(page: import("@playwright/test").Page): Promise<{ cols: number; rows: number }> {
  const grid = await page.evaluate(() => {
    const host = document.querySelector(".term-host") as (HTMLElement & {
      __xterm?: { cols: number; rows: number };
    }) | null;
    const term = host?.__xterm;
    return { cols: term?.cols ?? 80, rows: term?.rows ?? 24 };
  });
  expect(grid.cols).toBeGreaterThanOrEqual(50);
  expect(grid.rows).toBeGreaterThanOrEqual(10);
  return grid;
}

async function settledScale(page: import("@playwright/test").Page): Promise<void> {
  // The computer layout fits by columns, never by scale: the dataset
  // still reports the scale so the settle below is observable.
  await expect
    .poll(() =>
      page.evaluate(() => Number((document.querySelector(".term-fit") as HTMLElement).dataset.scale)),
    )
    .toBe(1);
}

test("terminal_hyphens_visible_at_dpr1", async ({ page }) => {
  await openSmoke(page);
  // Clear, place VIA-TECLADO at the known cell, then a full-block band at
  // row 15 (1-based) for the foreground reference. The grid is the owned
  // size for this viewport (never a fixed 80×24): the cells below exist in
  // every owned grid the suite produces.
  await page.evaluate(() => window.__fake.pushOut("\x1b[2J\x1b[12;25HVIA-TECLADO\x1b[15;41H██████"));
  await settledScale(page);

  const grid = await gridOf(page);

  const box = await page.evaluate(() => {
    const screen = document.querySelector(".xterm-screen") as HTMLElement;
    const r = screen.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const shot = await page.screenshot({
    clip: { x: box.x, y: box.y, width: box.w, height: box.h },
  });

  const view = await page.evaluate(
    ({ dataUrl, lineRow, vCol, hyphenCol, blockRow, blockCol, cols, rows }) => {
      const img = new Image();
      const load = new Promise((ok, bad) => {
        img.onload = () => ok(null);
        img.onerror = () => bad(new Error("screenshot did not decode"));
      });
      img.src = dataUrl;
      return load.then(() => {
        const cv = document.createElement("canvas");
        cv.width = img.width;
        cv.height = img.height;
        const ctx = cv.getContext("2d") as CanvasRenderingContext2D;
        ctx.drawImage(img, 0, 0);
        const cellW = img.width / cols;
        const cellH = img.height / rows;
        // Luminance scan of one cell; `floor` turns it into a counter of
        // pixels at or past that brightness.
        const scan = (col: number, row: number, floor?: number): Ink => {
          const w = Math.round(cellW);
          const h = Math.round(cellH);
          const data = ctx.getImageData(Math.round(col * cellW), Math.round(row * cellH), w, h).data;
          let max = 0;
          let wrtForeground = 0;
          for (let p = 0; p < data.length; p += 4) {
            const lum = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
            if (lum > max) {
              max = lum;
            }
            if (floor !== undefined && lum >= floor) {
              wrtForeground += 1;
            }
          }
          return { wrtForeground, max };
        };
        // The background ceiling: the max over several empty cells of the
        // cleared screen, so stray antialiasing never fakes a floor.
        const bgMax = Math.max(
          scan(10, lineRow).max,
          scan(45, lineRow - 2).max,
          scan(45, lineRow + 5).max,
        );
        // The foreground reference: true ink straight from the renderer's
        // own block elements, in the palette the terminal paints with.
        const blockMax = Math.max(
          scan(blockCol, blockRow).max,
          scan(blockCol + 1, blockRow).max,
          scan(blockCol + 2, blockRow).max,
        );
        // Foreground beyond background within a +-10% window: a pixel
        // counts when it comes within 10% of true ink, measured from the
        // real background the cell sits on.
        const floor = Math.round(bgMax + (blockMax - bgMax) * 0.9);
        return {
          imgW: img.width,
          imgH: img.height,
          cellW: Math.round(cellW * 100) / 100,
          cellH: Math.round(cellH * 100) / 100,
          background: bgMax,
          block: blockMax,
          vLetter: scan(vCol, lineRow),
          hyphen: scan(hyphenCol, lineRow, floor),
        };
      });
    },
    {
      dataUrl: "data:image/png;base64," + shot.toString("base64"),
      lineRow: LINE_ROW,
      vCol: V_COL,
      hyphenCol: HYPHEN_COL,
      blockRow: BLOCK_ROW,
      blockCol: BLOCK_COL,
      cols: grid.cols,
      rows: grid.rows,
    },
  ) as Replay;

  // Grid sanity: the composited screenshot is genuinely the terminal screen
  // box (clamp the 1 px rounding of a fractional clip).
  expect(Math.abs(view.imgW - box.w)).toBeLessThanOrEqual(1);
  expect(Math.abs(view.imgH - box.h)).toBeLessThanOrEqual(1);

  // A clean background and true ink for the reference window.
  expect(view.background).toBeLessThanOrEqual(60);
  expect(view.block).toBeGreaterThanOrEqual(200);

  // The letter ink is real — a letter that failed the pipeline would make
  // a passing hyphen meaningless.
  expect(view.vLetter.max).toBeGreaterThan(view.background + (view.block - view.background) / 2);

  // THE U5 assertion: the hyphen's own cell contains foreground pixels
  // beyond the background, with the +-10% tolerance window: a stroke that
  // reads on screen instead of blending into the background. The audit's
  // vanished case left nothing past the floor.
  expect(view.hyphen.max).toBeGreaterThanOrEqual(
    view.background + (view.block - view.background) * 0.9,
  );
  expect(view.hyphen.wrtForeground).toBeGreaterThanOrEqual(3);
  // …and it is a stroke, not a cell-sized wall: a full block lights the
  // whole cell, while the hyphen's ink is its middle band only.
  expect(view.hyphen.wrtForeground).toBeLessThan(Math.round(view.cellW * view.cellH) * 0.35);
});

test("terminal_box_frame_has_no_gaps_at_dpr1", async ({ page }) => {
  await openSmoke(page);
  // No transform anywhere on the computer layout: the host and every
  // ancestor up through the pane draw at their final size.
  const transformed = await page.evaluate(() => {
    const host = document.querySelector(".term-host") as HTMLElement | null;
    const found: string[] = [];
    for (let el: HTMLElement | null = host; el; el = el.parentElement) {
      if (getComputedStyle(el).transform !== "none") {
        found.push(el.className || el.tagName);
      }
      if (el.classList.contains("term-pane")) {
        break;
      }
    }
    return found;
  });
  expect(transformed).toEqual([]);
  // A frame top edge — corners plus four dashes — and a block band for
  // the foreground reference, on a cleared screen.
  await page.evaluate(() => window.__fake.pushOut("\x1b[2J\x1b[6;11H┌────┐\x1b[15;41H██████"));
  await settledScale(page);
  const grid = await gridOf(page);

  const box = await page.evaluate(() => {
    const screen = document.querySelector(".xterm-screen") as HTMLElement;
    const r = screen.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const shot = await page.screenshot({
    clip: { x: box.x, y: box.y, width: box.w, height: box.h },
  });

  // Every seam between two adjacent dash cells (0-based cols 12, 13, 14
  // on row 5) must carry ink: the single device column at the boundary
  // never drops to the background.
  const seams = await page.evaluate(
    ({ dataUrl, row, seamCols, blockCol, cols, rows }) => {
      const img = new Image();
      const load = new Promise((ok, bad) => {
        img.onload = () => ok(null);
        img.onerror = () => bad(new Error("screenshot did not decode"));
      });
      img.src = dataUrl;
      return load.then(() => {
        const cv = document.createElement("canvas");
        cv.width = img.width;
        cv.height = img.height;
        const ctx = cv.getContext("2d") as CanvasRenderingContext2D;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, img.width, img.height).data;
        const lumAt = (x: number, y: number): number => {
          const p = (y * img.width + x) * 4;
          return 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
        };
        const cellW = img.width / cols;
        const cellH = img.height / rows;
        const rowTop = Math.round(row * cellH);
        const rowBottom = Math.round((row + 1) * cellH);
        const bgMax = Math.max(
          ...[10, 45, 60].map((col) => {
            let m = 0;
            for (let y = rowTop; y < rowBottom; y += 1) {
              m = Math.max(m, lumAt(Math.round(col * cellW), y));
            }
            return m;
          }),
        );
        let blockMax = 0;
        for (let c = 0; c < 6; c += 1) {
          for (let y = Math.round(14 * cellH); y < Math.round(15 * cellH); y += 1) {
            blockMax = Math.max(blockMax, lumAt(Math.round((blockCol + c) * cellW), y));
          }
        }
        const floor = Math.round(bgMax + (blockMax - bgMax) * 0.9);
        return {
          floor,
          background: bgMax,
          seams: seamCols.map((col: number) => {
            const x = Math.round(col * cellW);
            let m = 0;
            for (let y = rowTop; y < rowBottom; y += 1) {
              m = Math.max(m, lumAt(x, y));
            }
            return m;
          }) as number[],
        };
      });
    },
    {
      dataUrl: "data:image/png;base64," + shot.toString("base64"),
      row: 5,
      seamCols: [12, 13, 14],
      blockCol: BLOCK_COL,
      cols: grid.cols,
      rows: grid.rows,
    },
  ) as { floor: number; background: number; seams: number[] };
  expect(seams.background).toBeLessThanOrEqual(60);
  for (const max of seams.seams) {
    expect(max).toBeGreaterThanOrEqual(seams.floor);
  }
});

for (const width of [1024, 1280, 1600]) {
  test(`terminal_mouse_selects_exact_cells_at_${width}`, async ({ page }) => {
    await openSmoke(page);
    await page.setViewportSize({ width, height: 800 });
    // A known digit run at 1-based row 6, cols 21–30, on a cleared
    // screen: dragging cols 22–25 must select exactly "2345".
    await settledScale(page);
    await page.evaluate(() => window.__fake.pushOut("\x1b[2J\x1b[6;21H0123456789"));
    await page.waitForFunction(
      () => (window.__fake.bufferState?.()?.rows.join("\n") ?? "").includes("0123456789"),
    );
    const geometry = await page.evaluate(() => {
      const screen = document.querySelector(".xterm-screen") as HTMLElement;
      const host = document.querySelector(".term-host") as (HTMLElement & {
        __xterm?: { cols: number; rows: number };
      }) | null;
      const r = screen.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        cols: host?.__xterm?.cols ?? 0,
        rows: host?.__xterm?.rows ?? 0,
      };
    });
    expect(geometry.cols).toBeGreaterThanOrEqual(50);
    const cellW = geometry.w / geometry.cols;
    const cellH = geometry.h / geometry.rows;
    // 0-based row 5, drag from the middle of col 22 to col 26: xterm's
    // selection end is exclusive, so ending inside col 26 selects exactly
    // cols 22–25.
    const y = geometry.y + (5 + 0.5) * cellH;
    await page.mouse.move(geometry.x + (22 + 0.5) * cellW, y);
    await page.mouse.down();
    await page.mouse.move(geometry.x + (26 + 0.5) * cellW, y, { steps: 5 });
    await page.mouse.up();
    const selection = await page.evaluate(() => {
      const host = document.querySelector(".term-host") as (HTMLElement & {
        __xterm?: { getSelection: () => string };
      }) | null;
      return host?.__xterm?.getSelection() ?? "";
    });
    expect(selection).toBe("2345");
  });
}
