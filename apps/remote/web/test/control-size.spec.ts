// SPDX-License-Identifier: Apache-2.0
// "This device controls the size" against the fake host: turning it on
// asserts the cols × rows that fit this phone's panel (never the host's
// own 80 × 24) and renders them unfitted; turning it off leaves the
// fitted size on the host, and leaving the view while owning does the
// same. The slider narrows the width with a Fit button as the one-tap
// way back. The host's resized frame then either moves a follower's
// terminal in place or, for an owner whose size another device replaced,
// turns the toggle off without fighting back.
import { expect, test } from "@playwright/test";

interface TermState {
  cols: number;
  rows: number;
  owner: boolean;
}

async function termState(page: import("@playwright/test").Page): Promise<TermState | null> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as
      | (HTMLElement & { __xterm?: { cols: number; rows: number } })
      | null;
    const term = host?.__xterm;
    if (!term) {
      return null;
    }
    return {
      cols: term.cols,
      rows: term.rows,
      owner: document.querySelector(".term-pane")?.hasAttribute("data-size-owner") ?? false,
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

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
  await expect(page.locator(".term-fit")).toHaveAttribute("data-row-height", /\d/);
});

test("asserts the size that fits the phone's panel and renders it unfitted", async ({ page }) => {
  expect(await resizesSent(page)).toEqual([]);
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [asserted] = await resizesSent(page);
  // A 390 px phone holds far fewer than the host's 80 columns.
  expect(asserted!.cols).toBeGreaterThanOrEqual(20);
  expect(asserted!.cols).toBeLessThan(80);
  expect(asserted!.rows).toBeGreaterThanOrEqual(5);
  // The local terminal took that grid and owns it, and it fits the pane.
  await expect.poll(() => termState(page)).toEqual({ ...asserted!, owner: true });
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
  // Zooming in magnifies the rendering but never moves the asserted size.
  await page.locator("#term-zoom-in").click();
  await expect(page.locator(".term-fit")).not.toHaveAttribute("data-scale", "1");
  await page.waitForTimeout(400);
  expect(await resizesSent(page)).toHaveLength(1);
  // The remembered toggle re-asserts after a reload.
  await page.reload();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-control-size")).toBeChecked();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBeGreaterThan(0);
  await expect.poll(() => termState(page).then((state) => state?.owner)).toBe(true);
});

test("follows a host resize in place while not the size owner", async ({ page }) => {
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(100, 30));
  await expect.poll(() => termState(page)).toEqual({ cols: 100, rows: 30, owner: false });
  // Fitted to the width again at the new grid: no sideways scroll.
  const paneOverflow = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    return pane.scrollWidth - pane.clientWidth;
  });
  expect(paneOverflow).toBeLessThanOrEqual(1);
  expect(await resizesSent(page)).toEqual([]);
});

test("leaves the fitted size on the host when the toggle turns off", async ({ page }) => {
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [asserted] = await resizesSent(page);
  // Move the width off the fitted cols first: turning the toggle off must
  // still return the host to the panel's fitted cols × rows.
  await page.evaluate(() => {
    const input = document.querySelector("#term-size-scale") as HTMLInputElement;
    input.value = "80";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator(".term-size-toggle").click();
  await expect(page.locator("#term-control-size")).not.toBeChecked();
  // One fitted resize goes out so the host matches the panel at once, and
  // no release: the terminal keeps the fitted grid and stops owning it.
  await expect.poll(() => resizesSent(page)).toEqual([asserted]);
  expect(await releasesSent(page)).toEqual([]);
  await expect.poll(() => termState(page)).toEqual({ ...asserted!, owner: false });
});

test("fit returns the slider-narrowed width to the fitted size", async ({ page }) => {
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [fitted] = await resizesSent(page);
  const slider = page.locator("#term-size-scale");
  await expect(slider).toBeVisible();
  // Move the width off the fitted cols through the slider: a resize with
  // the named width goes out.
  const narrowed = fitted!.cols === 40 ? 60 : 40;
  await page.evaluate((value) => {
    const input = document.querySelector("#term-size-scale") as HTMLInputElement;
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, narrowed);
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  expect(await resizesSent(page).then((sent) => sent.at(-1))).toEqual({ cols: narrowed, rows: fitted!.rows });
  // Fit taps back to the cols that fit the panel (inside the slider range)
  // and moves the slider there.
  await page.locator("#term-size-fit").click();
  const expected = { cols: Math.min(500, Math.max(20, fitted!.cols)), rows: fitted!.rows };
  await expect.poll(() => resizesSent(page).then((sent) => sent.at(-1))).toEqual(expected);
  await expect(slider).toHaveValue(String(expected.cols));
  await expect(page.locator("#term-size-value")).toHaveText(`${expected.cols} × ${expected.rows}`);
});

test("sends the fitted size when leaving the session while owning", async ({ page }) => {
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  const [fitted] = await resizesSent(page);
  await page.evaluate(() => {
    const input = document.querySelector("#term-size-scale") as HTMLInputElement;
    input.value = "80";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  await page.evaluate(() => window.__fake.clearSent());
  // Leaving the session view with the switch on sends the fitted size
  // once before detaching, so the host keeps the panel's size; nothing is
  // released.
  await page.locator("#session-back").click();
  await expect.poll(() => resizesSent(page)).toEqual([fitted]);
  expect(await releasesSent(page)).toEqual([]);
  const frameTypes = await page.evaluate(() =>
    window.__fake.sent().map((frame) => (frame as { t?: string }).t),
  );
  expect(frameTypes.indexOf("resize")).toBeLessThan(frameTypes.indexOf("detach"));
});

/** The fitted scale and the xterm/pane tail gaps: how far either scroller sits off its bottom. */
async function fitAndTail(page: import("@playwright/test").Page): Promise<{
  scale: number;
  fit: number;
  paneOverflow: number;
  tailGap: number;
  paneGap: number;
}> {
  return page.evaluate(() => {
    const pane = document.querySelector("#term-pane") as HTMLElement;
    const fit = document.querySelector(".term-fit") as HTMLElement;
    const host = document.querySelector(".term-host") as HTMLElement;
    const screen = host.querySelector(".xterm-screen") as HTMLElement | null;
    const content = screen && screen.scrollWidth > 0 ? screen.scrollWidth : host.scrollWidth;
    const viewport = host.querySelector(".xterm-viewport") as HTMLElement | null;
    return {
      scale: Number(fit.dataset.scale ?? "0"),
      // The view fits .term-fit (width 100% of the pane content box), not
      // the pane itself: the pane's 8px padding would overestimate the fit
      // by ~4% and the clamped scale could never reach it.
      fit: fit.clientWidth / content,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      tailGap: viewport ? viewport.scrollHeight - (viewport.scrollTop + viewport.clientHeight) : 0,
      paneGap: pane.scrollHeight - (pane.scrollTop + pane.clientHeight),
    };
  });
}

test("zooming out stops at the fitted width with the last row visible", async ({ page }) => {
  // Zoom in first, then zoom out past the old floor: scale returns to
  // the fit and never drops below it, so columns fill the panel with no
  // tiny text surrounded by black.
  await page.locator("#term-zoom-in").click();
  await expect.poll(() => fitAndTail(page).then((state) => state.scale > state.fit + 0.01)).toBe(true);
  for (let i = 0; i < 5; i += 1) {
    await page.locator("#term-zoom-out").click();
  }
  const state = await fitAndTail(page);
  expect(state.scale).toBeGreaterThanOrEqual(state.fit - 1e-9);
  expect(state.scale).toBeLessThanOrEqual(state.fit + 1e-6);
  expect(state.paneOverflow).toBeLessThanOrEqual(1);
  // The tail never leaves: both scrollers sit at the bottom within 2 px and
  // the host's last greeting is still in the buffer.
  expect(state.tailGap).toBeLessThanOrEqual(2);
  expect(state.paneGap).toBeLessThanOrEqual(2);
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
});

test("a slider-narrowed resize keeps the last line visible", async ({ page }) => {
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  // Narrow the width through the slider: a resize with the named width goes out.
  await page.evaluate(() => {
    const input = document.querySelector("#term-size-scale") as HTMLInputElement;
    input.value = "20";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(2);
  expect(await resizesSent(page).then((sent) => sent.at(-1))).toMatchObject({ cols: 20 });
  // At 390x844 right after the slider resize, the last row stays visible.
  await expect.poll(() => fitAndTail(page).then((state) => Math.max(state.tailGap, state.paneGap))).toBeLessThanOrEqual(2);
  // A panel resize re-asserts the rows; the last line stays visible.
  await page.setViewportSize({ width: 360, height: 640 });
  await expect.poll(() => fitAndTail(page).then((state) => Math.max(state.tailGap, state.paneGap))).toBeLessThanOrEqual(2);
  await expect.poll(() => page.evaluate(() => window.__fake.terminalText())).toContain("hello from the host");
});

test("lets another device take the size over without fighting", async ({ page }) => {
  await page.locator(".term-size-toggle").click();
  await expect.poll(() => resizesSent(page).then((sent) => sent.length)).toBe(1);
  await page.evaluate(() => window.__fake.resizeFromElsewhere?.(120, 40));
  await expect(page.locator("#term-control-size")).not.toBeChecked();
  await expect(page.locator(".term-size-note")).toHaveText("Size taken over by another device.");
  await expect.poll(() => termState(page)).toEqual({ cols: 120, rows: 40, owner: false });
  // Nothing goes back: the other device keeps the size.
  await page.setViewportSize({ width: 360, height: 640 });
  await page.waitForTimeout(400);
  expect(await resizesSent(page)).toHaveLength(1);
  // And the choice is remembered off.
  expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.controlSize.smoke"))).toBe("0");
});
