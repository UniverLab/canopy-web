// SPDX-License-Identifier: Apache-2.0
// The phone's owned size against the fake host: opening a session asserts
// the phone width (60 columns) with the rows that fill the panel, a
// rotation re-sends the refitted rows, and leaving releases the size. The
// host's resized frame is followed in place with no answer back; the next
// tap, key or button press takes the phone's size back. A guest never
// sends a size at all.
import { expect, test } from "@playwright/test";

interface TermState {
  cols: number;
  rows: number;
  scale: number;
}

async function termState(page: import("@playwright/test").Page): Promise<TermState | null> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as
      | (HTMLElement & { __xterm?: { cols: number; rows: number } })
      | null;
    const fit = document.querySelector(".term-fit") as HTMLElement | null;
    const term = host?.__xterm;
    if (!term || !fit) {
      return null;
    }
    return {
      cols: term.cols,
      rows: term.rows,
      scale: Number(fit.dataset.scale ?? "0"),
    };
  });
}

async function resizesSent(page: import("@playwright/test").Page): Promise<{ cols: number; rows: number }[]> {
  return page.evaluate(() =>
    window.__fake
      .sent()
      .filter((frame) => (frame as { t?: string }).t === "resize")
      .map((frame) => {
        const { cols, rows } = frame as { cols: number; rows: number };
        return { cols, rows };
      }),
  );
}

async function releasesSent(page: import("@playwright/test").Page): Promise<unknown[]> {
  return page.evaluate(() =>
    window.__fake.sent().filter((frame) => (frame as { t?: string }).t === "resize_release"),
  );
}

// How far the last control (the last box shown) ends above the viewport's
// bottom, and how far the page scrolls past it: both near zero means the
// terminal pane took all the free height with no empty band below it.
async function bottomGap(page: import("@playwright/test").Page): Promise<{ gap: number; pageOverflow: number }> {
  return page.evaluate(() => {
    // The last control actually on screen: the key bar is hidden under a
    // fine pointer, so the terminal controls end the view.
    const shown = [...document.querySelectorAll(".session-view > *")].filter(
      (el) => el.getBoundingClientRect().height > 0,
    );
    const last = shown[shown.length - 1] as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    return {
      gap: window.innerHeight - last.getBoundingClientRect().bottom,
      pageOverflow: doc.scrollHeight - doc.clientHeight,
    };
  });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
  await expect(page.locator(".term-fit")).toHaveAttribute("data-row-height", /\d/);
});

test("asserts the phone width with the fitted rows on open", async ({ page }) => {
  // No switch, no note, no size row: the width lives in the +/− buttons.
  await expect(page.locator("#term-control-size")).toHaveCount(0);
  await expect(page.locator(".term-size")).toHaveCount(0);
  await expect(page.locator("#term-size-scale")).toHaveCount(0);
  await expect(page.locator(".term-size-toggle")).toHaveCount(0);
  await expect(page.locator(".term-size-note")).toHaveCount(0);
  // + narrows for bigger text, − widens for smaller text; at the phone
  // default both have room to step, so neither shows as disabled.
  await expect(page.locator("#term-zoom-in")).toHaveAttribute("aria-label", "Show larger text");
  await expect(page.locator("#term-zoom-out")).toHaveAttribute(
    "aria-label",
    "Show smaller text",
  );
  await expect(page.locator("#term-zoom-in")).toBeEnabled();
  await expect(page.locator("#term-zoom-out")).toBeEnabled();
  // Opening sends the phone width with the rows that fill the panel.
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [asserted] = await resizesSent(page);
  expect(asserted!.cols).toBe(60);
  expect(asserted!.rows).toBeGreaterThanOrEqual(5);
  // The local terminal took that grid at the fitted scale: no sideways
  // scroll on the pane or the page.
  await expect.poll(() => termState(page)).toEqual({ ...asserted!, scale: expect.any(Number) });
  const fits = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    return {
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      pageOverflow: doc.scrollWidth - doc.clientWidth,
    };
  });
  expect(fits.paneOverflow).toBeLessThanOrEqual(1);
  expect(fits.pageOverflow).toBeLessThanOrEqual(1);
  // The terminal fills the phone: the last control ends at the viewport's
  // bottom, with no empty band below the last control.
  await expect.poll(() => bottomGap(page).then(({ gap }) => gap)).toBeLessThanOrEqual(2);
  // Legible without pinch-zoom: at the 60-column default the 390 px
  // viewport leaves at most 6.5 px per column, so the floor is 5 px; the
  // resize buttons keep 44 px tall touch targets while sharing their row
  // with every other tool (icon-only, no sideways scroll), so only the
  // height floor applies.
  const glyphWidth = await page.evaluate(() => {
    const fit = document.querySelector(".term-fit") as HTMLElement;
    const host = document.querySelector(".term-host") as HTMLElement & {
      __xterm?: { cols: number };
    };
    return fit.clientWidth / (host.__xterm?.cols ?? 0);
  });
  expect(glyphWidth).toBeGreaterThanOrEqual(5);
  for (const id of ["#term-zoom-in", "#term-zoom-out"]) {
    const box = await page.locator(id).boundingBox();
    expect(box?.width).toBeGreaterThan(0);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }
  // The − button widens the PTY instead of scaling: a resize frame goes
  // out, the local terminal takes the new grid, and the page still does
  // not scroll sideways.
  await page.locator("#term-zoom-out").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  const widened = await resizesSent(page).then((sent) => sent.at(-1));
  expect(widened!.cols).toBe(70);
  expect(widened!.rows).toBeGreaterThanOrEqual(5);
  await expect.poll(() => termState(page)).toMatchObject({ ...widened! });
  const refit = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    return {
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      pageOverflow: doc.scrollWidth - doc.clientWidth,
    };
  });
  expect(refit.paneOverflow).toBeLessThanOrEqual(1);
  expect(refit.pageOverflow).toBeLessThanOrEqual(1);
  // …and the + button narrows it back to the phone default (60), where +
  // still has room to step.
  await page.locator("#term-zoom-in").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(3);
  expect(await resizesSent(page).then((sent) => sent.at(-1))).toMatchObject({ cols: 60 });
  await expect(page.locator("#term-zoom-in")).toBeEnabled();
  // A reload mounts and asserts again with the remembered width.
  await page.reload();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBeGreaterThan(0);
  expect(await resizesSent(page).then((sent) => sent.at(-1))).toMatchObject({ cols: 60 });
});

test("a rotation resends the refitted rows at the phone width", async ({ page }) => {
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [before] = await resizesSent(page);
  await page.evaluate(() => window.__fake.clearSent());
  await page.setViewportSize({ width: 390, height: 640 });
  // The keyboard-height panel change re-asserts: same width, new rows.
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [after] = await resizesSent(page);
  expect(after!.cols).toBe(before!.cols);
  expect(after!.rows).not.toBe(before!.rows);
  await expect.poll(() => termState(page)).toMatchObject({ ...after! });
  // The last row stays visible at the shorter height.
  const tailGap = await page.evaluate(() => {
    const pane = document.querySelector("#term-pane") as HTMLElement;
    return pane.scrollHeight - (pane.scrollTop + pane.clientHeight);
  });
  expect(tailGap).toBeLessThanOrEqual(2);
  // The shorter panel still fills: no band below the keybar.
  await expect.poll(() => bottomGap(page).then(({ gap }) => gap)).toBeLessThanOrEqual(2);
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
});

test("follows a foreign resize without answering, then takes it back", async ({ page }) => {
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [asserted] = await resizesSent(page);
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(100, 30));
  // Followed in place at the fitted scale: the terminal shows the foreign
  // grid with no sideways scroll, and nothing goes back.
  await expect.poll(() => termState(page)).toMatchObject({ cols: 100, rows: 30 });
  const paneOverflow = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    return pane.scrollWidth - pane.clientWidth;
  });
  expect(paneOverflow).toBeLessThanOrEqual(1);
  expect(await resizesSent(page)).toHaveLength(1);
  // The next tap on the terminal sends the phone's size again.
  await page.locator("#term-pane").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  expect(await resizesSent(page).then((sent) => sent.at(-1))).toEqual(asserted);
  await expect.poll(() => termState(page)).toMatchObject({ ...asserted! });
  // The echo of the re-assert is followed no further.
  await page.evaluate(
    (size: { cols: number; rows: number }) => window.__fake.resizeFromElsewhere?.(size.cols, size.rows),
    asserted!,
  );
  await page.waitForTimeout(400);
  expect(await resizesSent(page)).toHaveLength(2);
  // And the − button takes it back at a wider width instead.
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(100, 30));
  await expect.poll(() => termState(page)).toMatchObject({ cols: 100, rows: 30 });
  await page.locator("#term-zoom-out").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(3);
  // More columns mean smaller glyphs, so the same panel holds more rows.
  const widened = await resizesSent(page).then((sent) => sent.at(-1));
  expect(widened!.cols).toBe(70);
  expect(widened!.rows).toBeGreaterThan(asserted!.rows);
});

test("leaving the session sends resize_release", async ({ page }) => {
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  await page.evaluate(() => window.__fake.clearSent());
  // Leaving the session view releases the size before detaching, so the
  // host is not left on this panel's grid.
  await page.locator("#session-back").click();
  await expect.poll(() => releasesSent(page).then((sent) => sent.length)).toBe(1);
  expect(await resizesSent(page)).toEqual([]);
  const frameTypes = await page.evaluate(() =>
    window.__fake.sent().map((frame) => (frame as { t?: string }).t),
  );
  expect(frameTypes.indexOf("resize_release")).toBeLessThan(frameTypes.indexOf("detach"));
});

test("a guest follows the host without ever sending a size", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
  // The guest holds the owner's control row, but its zoom only changes its
  // own text size: the grid stays the host's and no size is ever sent.
  await expect(page.locator(".term-controls")).toHaveCount(1);
  await expect(page.locator("#term-zoom-in")).toHaveCount(1);
  await page.evaluate(() => window.__fake.clearSent());
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(100, 30));
  await expect.poll(() => termState(page)).toMatchObject({ cols: 100, rows: 30 });
  // Zooming changes only the guest's font size: still no size goes out.
  await page.locator("#term-zoom-in").click();
  await page.waitForTimeout(400);
  // Tapping and typing move no size: the guest only follows.
  await page.locator("#term-pane").click();
  await page.locator(".xterm-helper-textarea").press("l");
  await page.waitForTimeout(400);
  const kinds = await page.evaluate(() =>
    window.__fake.sent().map((frame) => (frame as { t?: string }).t),
  );
  expect(kinds).not.toContain("resize");
  expect(kinds).not.toContain("resize_release");
});
