// SPDX-License-Identifier: Apache-2.0
// Computer graph detail screen at 1280, 1716 and 2560 px wide:
// shared top bar and side column with no back arrow (way back is logo or
// Overview), sans interface face with mono only on identifiers/counts/notes,
// flat hairline spec rows (no boxes, including the running row whose accent
// stays on .spec-mark), and a 20-node drawing scaled to fit inside its
// stage in width and height without overflowing or scrolling the page.
import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [1280, 1716, 2560] as const;

async function openWideGraph(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/fake.html?board=on");
  const card = page.locator('.graph-card[data-graph="g-wide"]');
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();
}

for (const width of WIDTHS) {
  test(`frames graph detail with sans face, flat rows and fitted 20-node plate at ${width}px`, async ({
    page,
  }) => {
    await openWideGraph(page, width);

    // Shared frame: top bar and side column visible, no back arrow in DOM or a11y tree.
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".desktop-column")).toBeVisible();
    await expect(page.locator("#graph-back")).toHaveCount(0);

    // Sans interface face on title, heading and row names; mono on identifiers and counts.
    const faces = await page.evaluate(() => {
      const styleOf = (selector: string): CSSStyleDeclaration | null => {
        const el = document.querySelector(selector);
        return el === null ? null : getComputedStyle(el);
      };
      const title = styleOf(".graph-title");
      const heading = styleOf(".graph-specs h2");
      const specName = styleOf(".spec-row .spec-name");
      const specCode = styleOf(".spec-row .spec-code");
      const specAttempts = styleOf(".spec-row .spec-attempts");
      const count = styleOf("#graph-count");
      return {
        titleFont: title?.fontFamily ?? "",
        titleWeight: title?.fontWeight ?? "",
        headingFont: heading?.fontFamily ?? "",
        specNameFont: specName?.fontFamily ?? "",
        specCodeFont: specCode?.fontFamily ?? "",
        specAttemptsFont: specAttempts?.fontFamily ?? "",
        countFont: count?.fontFamily ?? "",
      };
    });
    for (const face of [faces.titleFont, faces.headingFont, faces.specNameFont]) {
      expect(face).toContain("system-ui");
      expect(face).not.toContain("Garamond");
    }
    expect(faces.titleWeight).toBe("600");
    for (const mono of [faces.specCodeFont, faces.specAttemptsFont, faces.countFont]) {
      expect(mono).toMatch(/mono/i);
    }

    // Spec rows are flat with a thin bottom divider only — including the running row.
    const rows = page.locator("#spec-list .spec-row");
    await expect(rows).toHaveCount(4);
    const rowStyles = await page.evaluate(() => {
      return [...document.querySelectorAll<HTMLElement>("#spec-list .spec-row")].map((row) => {
        const style = getComputedStyle(row);
        const mark = row.querySelector<HTMLElement>(".spec-mark");
        return {
          status: row.dataset["status"] ?? "",
          top: style.borderTopWidth,
          right: style.borderRightWidth,
          bottom: style.borderBottomWidth,
          left: style.borderLeftWidth,
          radius: style.borderRadius,
          bg: style.backgroundColor,
          markColor: mark ? getComputedStyle(mark).color : "",
        };
      });
    });
    for (const row of rowStyles) {
      expect(row.top).toBe("0px");
      expect(row.right).toBe("0px");
      expect(row.left).toBe("0px");
      expect(row.bottom).toBe("1px");
      expect(row.radius).toBe("0px");
      expect(row.bg).toBe("rgba(0, 0, 0, 0)");
    }
    const runningRow = rowStyles.find((row) => row.status === "running");
    const pendingRow = rowStyles.find((row) => row.status === "pending");
    expect(runningRow).toBeDefined();
    expect(pendingRow).toBeDefined();
    expect(runningRow?.markColor).not.toBe(pendingRow?.markColor);

    // The 20-node plate is rendered and scaled to fit strictly inside its stage.
    const plateNodes = page.locator("#graph-stage .plate-svg g.node");
    await expect(plateNodes).toHaveCount(20);
    const geometry = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>("#graph-stage");
      const plate = document.querySelector<HTMLElement>("#graph-stage figure.plate.is-live");
      const svg = document.querySelector<SVGSVGElement>("#graph-stage .plate-svg");
      const doc = document.scrollingElement ?? document.documentElement;
      if (!stage || !plate || !svg) {
        return null;
      }
      const sr = stage.getBoundingClientRect();
      const pr = plate.getBoundingClientRect();
      const vr = svg.getBoundingClientRect();
      return {
        stage: { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom, width: sr.width, height: sr.height },
        plate: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width, height: pr.height },
        svg: { left: vr.left, right: vr.right, top: vr.top, bottom: vr.bottom, width: vr.width, height: vr.height },
        scrollWidth: doc.scrollWidth,
        innerWidth: window.innerWidth,
        scrollHeight: doc.scrollHeight,
        innerHeight: window.innerHeight,
      };
    });
    expect(geometry).not.toBeNull();
    const g = geometry!;
    expect(g.plate.left).toBeGreaterThanOrEqual(g.stage.left - 1);
    expect(g.plate.right).toBeLessThanOrEqual(g.stage.right + 1);
    expect(g.plate.top).toBeGreaterThanOrEqual(g.stage.top - 1);
    expect(g.plate.bottom).toBeLessThanOrEqual(g.stage.bottom + 1);
    expect(g.svg.left).toBeGreaterThanOrEqual(g.plate.left - 1);
    expect(g.svg.right).toBeLessThanOrEqual(g.plate.right + 1);
    expect(g.svg.top).toBeGreaterThanOrEqual(g.plate.top - 1);
    expect(g.svg.bottom).toBeLessThanOrEqual(g.plate.bottom + 1);
    // The wide graph fills its frame width instead of double-shrinking.
    expect(g.svg.width).toBeGreaterThan(g.plate.width * 0.9);
    // No sideways page scroll at this width.
    expect(g.innerWidth).toBe(width);
    expect(g.scrollWidth).toBeLessThanOrEqual(g.innerWidth);

    // Way back is the Overview entry or logo.
    await page.locator('.desktop-column [data-column="overview"]').click();
    await expect(page.locator("#home-pane-overview")).toBeVisible();
  });
}
