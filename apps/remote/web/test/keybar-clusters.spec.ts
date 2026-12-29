// SPDX-License-Identifier: Apache-2.0
// The phone key bar's two rows of six keys at 360x640 and 390x844 against
// the fake host: the bar screenshots, every key keeps a 44 px touch target
// and stays wholly inside the bar and viewport without clipping, Home and
// End sit on the two sides of Up, Backspace sits above Enter in the last column, Paste sits beside Copy in
// the toolbar row without horizontal scroll, the page never scrolls
// sideways outside the terminal pane, and a watch-only guest sees no key
// bar.
import { expect, test } from "@playwright/test";

async function ownerOpen(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/fake.html");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane")).toBeVisible();
  if (!(await page.locator("#keybar").isVisible())) {
    await page.locator("#term-keys").click();
  }
  await expect(page.locator("#keybar")).toBeVisible();
}

for (const viewport of [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
] as const) {
  test(`keybar rows fit ${viewport.width}px with 44px targets`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await ownerOpen(page);
    const bar = page.locator("#keybar");
    await bar.scrollIntoViewIfNeeded();
    await expect(bar).toBeVisible();
    await bar.screenshot({ path: testInfo.outputPath(`keybar-clusters-${viewport.width}.png`) });

    // Row 1 sits above row 2: 6 + 6 keys, Paste moved to the toolbar.
    const rowClasses = await page.evaluate(() =>
      [...(document.querySelector("#keybar")?.children ?? [])].map((el) => el.className),
    );
    expect(rowClasses).toEqual(["kc-row1", "kc-row2"]);
    const row1Keys = await page.evaluate(() =>
      [...document.querySelectorAll("#keybar .kc-row1 .key")].map(
        (el) => el.getAttribute("data-key"),
      ),
    );
    expect(row1Keys).toEqual(["esc", "tab", "home", "up", "end", "backspace"]);
    const row2Keys = await page.evaluate(() =>
      [...document.querySelectorAll("#keybar .kc-row2 .key")].map(
        (el) => el.getAttribute("data-key"),
      ),
    );
    expect(row2Keys).toEqual(["shift", "ctrl", "left", "down", "right", "enter"]);
    await expect(page.locator('#keybar .key[data-key="paste"]')).toHaveCount(0);

    // Every key keeps its 44 px touch target, stays inside the bar and
    // viewport, and does not clip its own contents.
    const measured = await bar.evaluate((barEl) => {
      const barBox = barEl.getBoundingClientRect();
      const keys = [...barEl.querySelectorAll<HTMLElement>(".key")].map((el) => {
        const box = el.getBoundingClientRect();
        return {
          key: el.getAttribute("data-key"),
          width: box.width,
          height: box.height,
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        };
      });
      const row1 = barEl.querySelector(".kc-row1")?.getBoundingClientRect() ?? null;
      const row2 = barEl.querySelector(".kc-row2")?.getBoundingClientRect() ?? null;
      return { barRight: barBox.right, keys, row1, row2 };
    });

    expect(measured.keys).toHaveLength(12);
    expect(measured.row1).not.toBeNull();
    expect(measured.row2).not.toBeNull();
    expect(measured.row1!.bottom).toBeLessThanOrEqual(measured.row2!.top + 1);
    const byKey = new Map(measured.keys.map((k) => [k.key, k]));
    expect(byKey.get("home")!.right).toBeLessThanOrEqual(byKey.get("up")!.left + 1);
    expect(byKey.get("up")!.right).toBeLessThanOrEqual(byKey.get("end")!.left + 1);
    expect(byKey.get("end")!.right).toBeLessThanOrEqual(byKey.get("backspace")!.left + 1);
    // Backspace sits above Enter: the same last column in the two rows.
    expect(Math.abs(byKey.get("backspace")!.left - byKey.get("enter")!.left)).toBeLessThanOrEqual(1);
    for (const keyBox of measured.keys) {
      expect(keyBox.width, `${keyBox.key} width`).toBeGreaterThanOrEqual(44);
      expect(keyBox.height, `${keyBox.key} height`).toBeGreaterThanOrEqual(44);
      expect(keyBox.left, `${keyBox.key} left`).toBeGreaterThanOrEqual(0);
      expect(keyBox.right, `${keyBox.key} right <= bar`).toBeLessThanOrEqual(measured.barRight + 0.5);
      expect(keyBox.right, `${keyBox.key} right <= viewport`).toBeLessThanOrEqual(viewport.width);
      expect(keyBox.scrollWidth, `${keyBox.key} scrollWidth`).toBeLessThanOrEqual(keyBox.clientWidth + 1);
      expect(keyBox.scrollHeight, `${keyBox.key} scrollHeight`).toBeLessThanOrEqual(keyBox.clientHeight + 1);
    }

    // Paste sits after Copy in the toolbar row (Dictate may sit between
    // them), whole and reachable without sliding the row.
    const toolbar = await page.evaluate(() => {
      const controls = document.querySelector(".term-controls") as HTMLElement;
      const copy = document.querySelector("#term-copy");
      const paste = document.querySelector("#term-paste");
      const rowBox = controls.getBoundingClientRect();
      const afterCopy =
        copy?.nextElementSibling?.id === "term-dictate"
          ? copy.nextElementSibling.nextElementSibling
          : copy?.nextElementSibling;
      return {
        pasteAfterCopy: afterCopy === paste,
        scrollWidth: controls.scrollWidth,
        clientWidth: controls.clientWidth,
        rowRight: rowBox.right,
        pasteRight: paste?.getBoundingClientRect().right ?? Infinity,
        pasteHeight: paste?.getBoundingClientRect().height ?? 0,
      };
    });
    expect(toolbar.pasteAfterCopy).toBe(true);
    expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth + 1);
    expect(toolbar.pasteRight).toBeLessThanOrEqual(toolbar.rowRight + 0.5);
    expect(toolbar.pasteRight).toBeLessThanOrEqual(viewport.width);
    expect(toolbar.pasteHeight).toBeGreaterThanOrEqual(44);

    // No horizontal page scroll outside the terminal pane.
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);
    const scrollWidth = await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0);
    expect(scrollWidth).toBeLessThanOrEqual(viewport.width);
  });
}

test("a watch-only guest sees no key bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  // The key bar follows the remembered choice (hidden under a fine
  // pointer): open it so the refusal below has something to hide.
  if (!(await page.locator("#keybar").isVisible())) {
    await page.locator("#term-keys").click();
  }
  await expect(page.locator("#keybar")).toBeVisible();
  // The hub answers a refusal naming the live session: watch-only from
  // here on, the key bar gone.
  await page.evaluate(() =>
    window.__fake.notifyBad({ t: "error", code: "forbidden", id: "smoke" }),
  );
  await expect(page.locator("#keybar")).toBeHidden();
  await expect(page.locator("#keybar[hidden]")).toHaveCount(1);
});

test.describe("sliding an arrow key", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const [key, step] of [
    ["left", -10],
    ["right", -10],
    ["right", 10],
  ] as const) {
    test(`keeps the session pane when ${key} slides by ${step * 8}px`, async ({ page }) => {
      await page.goto("/fake.html");
      await page.locator('[data-session="smoke"]').tap();
      await page.locator("#swipe-tutorial").tap();
      await expect(page.locator("#swipe-tutorial")).toHaveCount(0);
      const box = await page.locator(`#keybar [data-key="${key}"]`).boundingBox();
      if (!box) {
        throw new Error(`no ${key} key`);
      }
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
      await touch("touchStart", [{ x, y }]);
      for (let i = 1; i <= 8; i++) {
        await touch("touchMove", [{ x: x + i * step, y }]);
      }
      await touch("touchEnd", []);
      // Longer than the pane transition: a swipe would have landed by now.
      await page.waitForTimeout(600);
      await expect(page.locator("#keybar")).toBeVisible();
      await expect(page.locator("#keybar")).toBeInViewport();
    });
  }
});
