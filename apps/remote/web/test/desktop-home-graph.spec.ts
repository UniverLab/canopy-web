// SPDX-License-Identifier: Apache-2.0
// The computer layout for the home and graph screens: at 1280x800 and
// 1920x1080 the home, the graph and the guest's shared sessions screens
// use up to 88rem of width with a 2rem gutter and never scroll the page
// sideways. The header is one row, the owner's home shows Sessions and
// Graphs side by side under Overview with Files on its own tab, the graph
// drawing fills the window beside its 380px specs column when the content
// is 1200px or wider and above the full-width specs when narrower, and
// the guest's sessions form a card grid with columns of at least 320px.
import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;

/** The page never scrolls sideways on the computer layout. */
async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  const measured = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return { scroll: el.scrollWidth, view: window.innerWidth };
  });
  expect(measured.view).toBe(width);
  expect(measured.scroll).toBeLessThanOrEqual(measured.view);
}

for (const viewport of VIEWPORTS) {
  test(`the home overview shows the graphs board inside the shared frame at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();

    // One header row: the brand at the left, the controls at the right.
    // The phone DOM is kept (a .topbar-row wrapper plus the metrics strip
    // as its own item); the computer row is CSS order only, so the wrapper
    // flattens away with display:contents and has no box to measure.
    await expect(page.locator(".topbar .topbar-row")).toHaveCount(1);
    const headerRow = await page.evaluate(() => {
      const brand = document.getElementById("brand-home")?.getBoundingClientRect() ?? null;
      const host = document.querySelector(".topbar .host")?.getBoundingClientRect() ?? null;
      const inner = document.querySelector(".topbar .topbar-inner")?.getBoundingClientRect() ?? null;
      // Disconnect left the bar for the user menu: the account menu's
      // button ends the row at the desktop's gutter.
      const last = document.querySelector(".topbar #account")?.getBoundingClientRect() ?? null;
      if (!brand || !host || !inner || !last) {
        return null;
      }
      return {
        brandRight: brand.right,
        hostLeft: host.left,
        overlap: Math.min(brand.bottom, host.bottom) - Math.max(brand.top, host.top),
        innerRight: inner.right,
        lastRight: last.right,
      };
    });
    expect(headerRow).not.toBeNull();
    // The controls sit beside the brand on the same row, not below it.
    expect(headerRow!.hostLeft).toBeGreaterThanOrEqual(headerRow!.brandRight);
    expect(headerRow!.overlap).toBeGreaterThan(0);
    // The top bar spans the full viewport width with the last control at the 2rem gutter.
    expect(headerRow!.innerRight).toBe(viewport.width);
    expect(headerRow!.innerRight - headerRow!.lastRight).toBeLessThanOrEqual(40);

    // The side column owns navigation: Overview and Files entries, no
    // tab switch on the computer layout.
    await expect(page.locator(".tab-switch")).toHaveCount(0);
    await expect(page.locator('.desktop-column [data-column="overview"]')).toHaveText("Overview");
    await expect(page.locator('.desktop-column [data-column="files"]')).toHaveText("Files");

    // Overview shows the graphs board only: 2 Needs attention + 2 Running + 1 Finished.
    const overview = page.locator("#home-pane-overview");
    await expect(overview).toHaveCSS("padding-top", "20px");
    await expect(overview.locator("[data-session]")).toHaveCount(0);
    await expect(overview.locator(".graph-card")).toHaveCount(4);
    await expect(overview.locator(".graph-finished-row")).toHaveCount(1);
    await expect(overview.locator(".graph-board-title")).toHaveText("Needs attention 2");
    await expect(overview.locator('[data-board-section="running"] h2')).toHaveText("Running 2");
    await expect(overview.locator('[data-board-section="finished"] h2')).toHaveText("Finished 1");
    await expectNoSidewaysScroll(page, viewport.width);

    // Files keeps its own entry: the flip shows the union page, and
    // coming back restores Overview with the board.
    await page.locator('.desktop-column [data-column="files"]').click();
    await expect(page.locator("#home-pane-files")).toHaveCSS("padding-top", "20px");
    await expect(page.locator(".shelf-page")).toBeVisible();
    await expect(page.locator("#home-pane-overview")).toBeHidden();
    await page.locator('.desktop-column [data-column="overview"]').click();
    await expect(overview.locator(".graph-card")).toHaveCount(4);
    await expect(overview.locator(".graph-finished-row")).toHaveCount(1);
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`the graph drawing fills the window beside the 380px specs at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    // The graphs list arrives after the Overview asks the host for it.
    await expect(page.locator(".graph-card")).toHaveCount(4);
    await page.locator('[data-graph="g-loop"]').click();
    await expect(page.locator("main.graph-view")).toBeVisible();
    await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();

    // The specs ride a 380px column at the drawing's right when the
    // content is 1200px or wider; below that they go under the drawing,
    // which takes the full width.
    const specs = await page.locator(".graph-specs").boundingBox();
    expect(specs).not.toBeNull();
    const stage = await page.locator("#graph-stage").boundingBox();
    expect(stage).not.toBeNull();
    const content = await page.locator("main.graph-view").boundingBox();
    if ((content?.width ?? 0) < 1200) {
      // Stacked: drawing full width above the full-width specs.
      expect(Math.abs((specs?.width ?? 0) - (stage?.width ?? 0))).toBeLessThanOrEqual(2);
      expect(specs?.width ?? 0).toBeGreaterThan(400);
      expect(specs?.y ?? 0).toBeGreaterThanOrEqual((stage?.y ?? 0) + (stage?.height ?? 0));
    } else {
      expect(Math.abs((specs?.width ?? 0) - 380)).toBeLessThanOrEqual(2);
      // The drawing fills the window below the title row: at least 300px
      // tall, beside the specs, with no sideways scroll.
      expect((stage?.x ?? 0) + (stage?.width ?? 0)).toBeLessThanOrEqual(
        (specs?.x ?? 0) + 2,
      );
    }
    expect(stage?.height ?? 0).toBeGreaterThanOrEqual(300);
    await expect(page.locator("#spec-list .spec-row")).toHaveCount(4);
    await expectNoSidewaysScroll(page, viewport.width);
    // A much wider drawing stays inside the stage, zoom controls included.
    await page.evaluate(() => {
      const plate = document.querySelector("#graph-stage figure.plate") as HTMLElement;
      plate.style.setProperty("--plate-ratio", "5");
    });
    const plate = await page.locator("#graph-stage figure.plate").boundingBox();
    expect(plate?.width ?? Infinity).toBeLessThanOrEqual(stage?.width ?? 0);
  });

  test(`the home reads as a desktop tool at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    await expect(page.locator(".graph-card")).toHaveCount(4);

    // Finished rows are flat: no card fill or box border.
    const finishedRow = page.locator(".graph-finished-row[data-graph]").first();
    await expect(finishedRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(finishedRow).toHaveCSS("border-top-width", "0px");
    await expect(finishedRow).toHaveCSS("box-shadow", "none");

    // Overview and Files are text entries without boxes; the current view
    // wears the same filled background as a selected session.
    const selectedFill = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--surface-bg-raise)";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    const overviewTab = page.locator('.desktop-column [data-column="overview"]');
    await expect(overviewTab).toHaveAttribute("aria-current", "page");
    await expect(overviewTab).toHaveCSS("border-top-width", "0px");
    await expect(overviewTab).toHaveCSS("background-color", selectedFill);
    const filesTab = page.locator('.desktop-column [data-column="files"]');
    await expect(filesTab).toHaveCSS("border-top-width", "0px");
    await expect(filesTab).not.toHaveAttribute("aria-current", "page");
    await expect(filesTab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

    // The top bar controls are borderless with their names on hover.
    await expect(page.locator(".topbar .host")).toHaveCSS("border-top-width", "0px");
    await expect(page.locator(".topbar .host")).toHaveAttribute("title", "Host status");
    await expect(page.locator(".topbar .gear")).toHaveCSS("border-top-width", "0px");
    await expect(page.locator(".topbar .gear")).toHaveAttribute("title", "Settings");
    // Disconnect left the top bar for the user menu: the bar icon stays
    // out of the computer layout while the menu carries the entry.
    await expect(page.locator(".topbar #conn-disconnect")).toBeHidden();
    await expect(page.locator(".topbar #menu-disconnect")).toHaveCount(1);
    if ((await page.locator("#notif-bell").count()) > 0) {
      await expect(page.locator("#notif-bell")).toHaveAttribute("title", "Notifications");
    }
    if ((await page.locator(".topbar .login").count()) > 0) {
      await expect(page.locator(".topbar .login")).toHaveAttribute("title", "Account");
    }

    // The header stays under 100 px with the wordmark on one line.
    const headerBox = await page.locator(".topbar").boundingBox();
    expect(headerBox).not.toBeNull();
    expect(headerBox!.height).toBeLessThan(100);
    await expect(page.locator("#brand-home")).toHaveCSS("white-space", "nowrap");

    // Headings and card names wear the interface sans, never the phone serif.
    const faces = await page.evaluate(() => {
      const pick = (selector: string): string => {
        const el = document.querySelector(selector);
        return el ? getComputedStyle(el).fontFamily : "";
      };
      return {
        heading: pick("#home-pane-overview .sessions-head h2"),
        card: pick(".graph-card[data-graph] .graph-name"),
        finished: pick(".graph-finished-row[data-graph] .graph-name"),
      };
    });
    for (const face of [faces.heading, faces.card, faces.finished]) {
      expect(face).toContain("system-ui");
      expect(face).not.toContain("Garamond");
    }
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`the guest sessions form a 320px-minimum card grid at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html?screen=guest");
    await expect(page.locator('[data-session="smoke"]')).toBeVisible();
    const grid = await page.evaluate(() => {
      const list = document.getElementById("guest-list");
      if (!list) {
        return null;
      }
      // renderSessions keeps the phone structure (heading, group titles,
      // one ul per group), so each .session-list is the grid and the
      // [data-session] buttons are the cards.
      const lists = [...list.querySelectorAll<HTMLElement>(".session-list")].map(
        (ul) => getComputedStyle(ul).display,
      );
      const cards = [...list.querySelectorAll<HTMLElement>("[data-session]")].map(
        (card) => card.getBoundingClientRect().width,
      );
      return { displays: lists, cards };
    });
    expect(grid).not.toBeNull();
    expect(grid!.displays.length).toBeGreaterThan(0);
    for (const display of grid!.displays) {
      expect(display).toBe("grid");
    }
    expect(grid!.cards.length).toBeGreaterThan(0);
    for (const width of grid!.cards) {
      expect(width).toBeGreaterThanOrEqual(319);
    }
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`panel graph rows keep state beside the name at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator(".graph-card")).toHaveCount(4);

    await page.locator('.desktop-column [data-rail-session="smoke"]').click();
    await page.locator("#bar-tab-graphs").click();
    const panel = page.locator("#side-panel-body");
    await expect(panel.locator(".graph-row").first()).toBeVisible();
    const panelOffsets = await panel.evaluate((body) => {
      const rows = [...body.querySelectorAll(".graph-row")];
      return rows.map((row) => {
        const name = row.querySelector(".graph-name")?.getBoundingClientRect() ?? null;
        const chip = row.querySelector(".status-chip")?.getBoundingClientRect() ?? null;
        if (!name || !chip) {
          return null;
        }
        return Math.abs(chip.top - name.top);
      });
    });
    expect(panelOffsets.length).toBeGreaterThan(0);
    for (const offset of panelOffsets) {
      expect(offset).not.toBeNull();
      expect(offset!).toBeLessThanOrEqual(2);
    }
    await expectNoSidewaysScroll(page, viewport.width);
  });

  test(`home Files Send sits beside Delete apart from the thumbnail at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/fake.html");
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    await page.locator('.desktop-column [data-column="files"]').click();
    const item = page.locator(".shelf-page .shelf-item").first();
    await expect(item.locator(".shelf-thumb")).toBeVisible();
    // The row carries no Download: it lives in the viewer.
    await expect(item.locator(".shelf-download")).toHaveCount(0);
    const send = item.locator("button.shelf-send");
    const del = item.locator("button.shelf-delete");
    await expect(del).toBeVisible();
    await expect(del.locator("svg")).toBeVisible();
    // Send rides the same row with its own names: the fake host lists a
    // running session, so the home Send shows.
    await expect(send).toBeVisible();
    await expect(send).toHaveAttribute("title", /.+/);
    await expect(send).toHaveAttribute("aria-label", /.+/);
    // Neither control box intersects the thumbnail box.
    const boxes = await item.evaluate((el) => {
      const rect = (target: Element | null): { left: number; right: number; top: number; bottom: number; width: number; height: number } => {
        const box = target?.getBoundingClientRect() ?? new DOMRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      return {
        thumb: rect(el.querySelector(".shelf-thumb")),
        send: rect(el.querySelector("button.shelf-send")),
        del: rect(el.querySelector("button.shelf-delete")),
      };
    });
    // Both are finger-size boxes on their own, and they never overlap.
    expect(boxes.send.width).toBeGreaterThanOrEqual(44);
    expect(boxes.send.height).toBeGreaterThanOrEqual(44);
    expect(boxes.del.width).toBeGreaterThanOrEqual(44);
    expect(boxes.del.height).toBeGreaterThanOrEqual(44);
    const disjoint =
      boxes.send.right <= boxes.del.left ||
      boxes.del.right <= boxes.send.left ||
      boxes.send.bottom <= boxes.del.top ||
      boxes.del.bottom <= boxes.send.top;
    expect(disjoint).toBe(true);
    const intersects = !(
      boxes.del.right <= boxes.thumb.left ||
      boxes.thumb.right <= boxes.del.left ||
      boxes.del.bottom <= boxes.thumb.top ||
      boxes.thumb.bottom <= boxes.del.top
    );
    expect(intersects).toBe(false);
    // Borderless icon with no box behind it.
    await expect(del).toHaveCSS("border-top-width", "0px");
    await expect(del).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expectNoSidewaysScroll(page, viewport.width);
  });
}
