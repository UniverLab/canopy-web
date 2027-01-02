// SPDX-License-Identifier: Apache-2.0
// The computer session bar: the name, the Session/Files/Graphs/Web tabs
// and the tools in one thin row above the terminal, at 1280, 1716 and
// 2560 px wide. The bar reads left to right — name, tabs, then the tools
// at the far right — the active tab wears the accent underline, the "…"
// menu offers Rename and Close (Close asks first), the key buttons, Copy,
// Paste and the close X stay out, the zoom steps the font by one pixel,
// and a 20-file list scrolls inside its panel while the terminal keeps
// its size. Covered for the owner; the guest keeps its own bar.
import { expect, test } from "@playwright/test";
import {
  VIEWPORTS,
  expectActiveTab,
  expectBarOrder,
  expectFillsBesideRail,
  expectFillsWindow,
  openGuest,
  openOwner,
  railBox,
  sessionGeometry,
  terminalText,
} from "./session-desktop-helpers.js";

for (const viewport of VIEWPORTS) {
  test(`owner bar reads name, tabs and tools in order at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The shared frame: the app topbar over the view, one thin session
    // bar with the name, the text tabs and the tools; the phone chrome,
    // the key buttons, Copy, Paste and the close X are gone.
    await expect(page.locator("#session-bar .session-title")).toHaveText("smoke");
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".topbar .host")).toContainText("smoke host");
    await expectBarOrder(page);
    await expectActiveTab(page, "bar-tab-session");
    for (const id of ["#term-keys", "#term-copy", "#term-paste", "#session-close", "#keybar"]) {
      await expect(page.locator(id)).toBeHidden();
    }
    await expect(page.locator(".term-controls")).toBeHidden();
    expectFillsBesideRail(await sessionGeometry(page, "#session-bar"), (await railBox(page)).right);
    // One sans interface face, JetBrains Mono for technical text: the
    // phone's serif never shows in the computer layout.
    const faces = await page.evaluate(() => ({
      body: getComputedStyle(document.querySelector("main.session-view") as HTMLElement).fontFamily,
      title: getComputedStyle(document.querySelector(".session-title") as HTMLElement).fontFamily,
    }));
    expect(faces.body).not.toMatch(/Garamond|Georgia|Old Standard/);
    expect(faces.body).toMatch(/system-ui/);
    expect(faces.title).toContain("JetBrains Mono");
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner bar menu renames and closes with confirmation at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The menu offers Rename and Close, nothing else.
    await page.locator("#bar-menu").click();
    await expect(page.locator("#bar-menu-list")).toBeVisible();
    const items = await page.locator("#bar-menu-list button").allTextContents();
    expect(items).toEqual(["Rename session", "Close session"]);
    // Rename prompts with the current name and renames in place.
    let promptDefault = "";
    page.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("prompt");
      promptDefault = dialog.defaultValue();
      await dialog.accept("renamed-smoke");
    });
    await page.locator("#bar-rename").click();
    expect(promptDefault).toBe("smoke");
    await expect(page.locator("#bar-session-name")).toHaveText("renamed-smoke");
    // Close asks first: dismissing closes nothing.
    await page.evaluate(() => window.__fake.clearSent());
    page.once("dialog", async (dialog) => {
      expect(dialog.type()).toBe("confirm");
      await dialog.dismiss();
    });
    await page.locator("#bar-menu").click();
    await page.locator("#bar-close").click();
    await expect(page.locator("main.session-view")).toBeVisible();
    expect(
      await page.evaluate(() => window.__fake.sent() as { t: string }[]),
    ).not.toContainEqual(expect.objectContaining({ t: "kill" }));
    // Accepting the confirm closes the session.
    page.once("dialog", async (dialog) => {
      await dialog.accept();
    });
    await page.locator("#bar-menu").click();
    await page.locator("#bar-close").click();
    await expect
      .poll(() => page.evaluate(() => window.__fake.sent() as { t: string }[]))
      .toContainEqual(expect.objectContaining({ t: "kill" }));
  });

  test(`owner zoom steps one pixel with a readout at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    const readout = page.locator("#bar-font-px");
    const px = async (): Promise<number> =>
      Number.parseInt((await readout.textContent())?.replace(/[^0-9]/g, "") ?? "", 10);
    const before = await px();
    expect(before).toBeGreaterThanOrEqual(9);
    expect(before).toBeLessThanOrEqual(28);
    // The buttons disable at their clamp, and a click on a disabled
    // button never lands: only tap while the button is enabled.
    const zoomIn = page.locator("#term-zoom-in");
    const zoomOut = page.locator("#term-zoom-out");
    if (await zoomIn.isEnabled()) {
      await zoomIn.click();
    }
    await expect.poll(() => px()).toBe(Math.min(28, before + 1));
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.desktopFont"))).toBe(
      String(Math.min(28, before + 1)),
    );
    if (await zoomOut.isEnabled()) {
      await zoomOut.click();
    }
    await expect.poll(() => px()).toBe(before);
    // The clamps hold: many taps end at 28 px, then at 9 px.
    for (let step = 0; step < 20; step += 1) {
      if (await zoomIn.isDisabled()) {
        break;
      }
      await zoomIn.click();
    }
    await expect.poll(() => px()).toBe(28);
    for (let step = 0; step < 30; step += 1) {
      if (await zoomOut.isDisabled()) {
        break;
      }
      await zoomOut.click();
    }
    await expect.poll(() => px()).toBe(9);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner Files list scrolls inside its panel at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page, "?files=20");
    // Files opens in the right panel with its long-named rows.
    await page.locator("#bar-tab-files").click();
    const panel = page.locator("#side-panel");
    await expect(panel).toBeVisible();
    // The docked baseline: the terminal narrowed for the panel keeps
    // this box while the list scrolls inside it.
    const paneBox = await page.locator(".term-pane").boundingBox();
    if (!paneBox) {
      throw new Error("no box for .term-pane");
    }
    await expectActiveTab(page, "bar-tab-files");
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    const rows = panel.locator("#side-panel-body .shelf-item");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(20);
    // No second set of send or trash buttons: one of each per row.
    const first = rows.first();
    await expect(first.locator("button.shelf-send")).toHaveCount(1);
    await expect(first.locator(".shelf-del")).toHaveCount(1);
    // Long names arrive whole: the stylesheet cuts them, not the markup.
    expect((await first.locator(".shelf-cell").textContent())?.length).toBeGreaterThan(40);
    // The header stays while the list scrolls on its own: the body — not
    // the panel — is the scroll container, with its own scrollbar.
    const scroll = await panel.evaluate((aside) => {
      const bar = aside.querySelector(".side-panel-bar") as HTMLElement;
      const body = aside.querySelector("#side-panel-body") as HTMLElement;
      return {
        bodyOverflowY: getComputedStyle(body).overflowY,
        barPosition: getComputedStyle(bar).position,
        bodyScroll: body.scrollHeight - body.clientHeight,
        panelScroll:
          aside.scrollHeight - aside.clientHeight <= 1 ? 0 : aside.scrollHeight - aside.clientHeight,
      };
    });
    expect(scroll.bodyOverflowY).toBe("auto");
    expect(scroll.barPosition).toBe("sticky");
    expect(scroll.bodyScroll).toBeGreaterThan(0);
    expect(scroll.panelScroll).toBe(0);
    const barTop = (await page.locator(".side-panel-bar").boundingBox())?.y ?? 0;
    await panel.evaluate((aside) => {
      aside.querySelector("#side-panel-body")?.scrollTo(0, 1_000_000);
    });
    // The terminal never grows or shrinks because the list is long: its
    // box is the same scrolled to the bottom as it was before Files.
    const scrolled = await page.locator(".term-pane").boundingBox();
    if (!scrolled) {
      throw new Error("no box for .term-pane after scroll");
    }
    for (const edge of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(scrolled[edge] - paneBox[edge])).toBeLessThanOrEqual(1);
    }
    const scrolledBarTop = (await page.locator(".side-panel-bar").boundingBox())?.y ?? null;
    expect(scrolledBarTop).not.toBeNull();
    expect(Math.abs((scrolledBarTop ?? 0) - barTop)).toBeLessThanOrEqual(1);
    // The Session tab closes the panel with the focus back on itself.
    await page.locator("#bar-tab-session").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#bar-tab-session")).toBeFocused();
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner Web tab shows only with something to show at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The smoke session forwards nothing: the tab stays hidden.
    await openOwner(page);
    await expect(page.locator("#bar-tab-web")).toBeHidden();
    // An old host without the tunnel keeps it hidden too.
    await openOwner(page, "?tunnel=off");
    await expect(page.locator("#bar-tab-web")).toBeHidden();
    // A forwarded port shows it; opening it docks the tunnel screen.
    await openOwner(page, "?tunneled=1");
    await expect(page.locator("#bar-tab-web")).toBeVisible();
    await expectBarOrder(page);
    await page.locator("#bar-tab-web").click();
    await expect(page.locator("#side-panel")).toBeVisible();
    await expectActiveTab(page, "bar-tab-web");
    await expect(page.locator("#side-panel-title")).toHaveText("Web");
    await page.locator("#bar-tab-web").click();
    await expect(page.locator("#side-panel")).toBeHidden();
  });

  test(`owner panel docks beside the terminal at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // Graphs opens in the right panel: 420 px wide with the terminal
    // still visible and usable beside it.
    await page.locator("#bar-tab-graphs").click();
    const panel = page.locator("#side-panel");
    await expect(panel).toBeVisible();
    // Opening moves the focus into the panel; closing hands it back.
    await expect(panel.locator("#side-panel-close")).toBeFocused();
    const panelBox = await panel.boundingBox();
    if (!panelBox) {
      throw new Error("no box for #side-panel");
    }
    expect(Math.abs(panelBox.width - 420)).toBeLessThanOrEqual(2);
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    await expectActiveTab(page, "bar-tab-graphs");
    // One title in the interface face, the close at the panel's far
    // right; the body's own heading stays out and the rows are flat.
    await expect(panel.locator("#side-panel-body .sessions-head h2")).toBeHidden();
    const header = await panel.evaluate((aside) => {
      const bar = aside.querySelector(".side-panel-bar") as HTMLElement;
      const close = aside.querySelector("#side-panel-close") as HTMLElement;
      const asideBox = aside.getBoundingClientRect();
      const closeBox = close.getBoundingClientRect();
      return {
        font: getComputedStyle(bar).fontFamily,
        closeRightGap: asideBox.right - closeBox.right,
        closeBorder: getComputedStyle(close).borderTopWidth,
      };
    });
    expect(header.font).toMatch(/system-ui/);
    expect(header.closeRightGap).toBeLessThanOrEqual(12);
    expect(header.closeBorder).toBe("0px");
    const flat = await panel.locator(".graph-row").first().evaluate((row) => {
      const style = getComputedStyle(row);
      return { border: style.borderTopWidth, background: style.backgroundColor };
    });
    expect(flat.border).toBe("0px");
    expect(flat.background).toBe("rgba(0, 0, 0, 0)");
    const geometry = await sessionGeometry(page, "#session-bar");
    expect(geometry.paneRight).toBeLessThanOrEqual(panelBox.x + 32);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Its button closes it again, with the focus back on that button.
    await page.locator("#bar-tab-graphs").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#bar-tab-graphs")).toBeFocused();
    expectFillsBesideRail(await sessionGeometry(page, "#session-bar"), (await railBox(page)).right);
    // Files replaces it in the same panel.
    await page.locator("#bar-tab-files").click();
    await expect(panel).toBeVisible();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(panel.locator("#side-panel-close")).toBeFocused();
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Opening Graphs replaces Files.
    await page.locator("#bar-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    // The panel's own close button closes it and returns the focus.
    await panel.locator("#side-panel-close").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#bar-tab-graphs")).toBeFocused();
  });

  test(`owner panel swaps Graphs and Files without mixing their rows at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    const panel = page.locator("#side-panel");
    const body = panel.locator("#side-panel-body");

    // Graphs first: graph rows only, never file cells.
    await page.locator("#bar-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    await expect(body.locator(".graph-row").first()).toBeVisible();
    await expect(body.locator(".shelf-cell")).toHaveCount(0);

    // Files replaces Graphs in the same slot: file rows only.
    await page.locator("#bar-tab-files").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(body.locator(".shelf-cell").first()).toBeVisible();
    await expect(body.locator(".graph-row")).toHaveCount(0);

    // Back to Graphs: the file cells are gone again.
    await page.locator("#bar-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    await expect(body.locator(".graph-row").first()).toBeVisible();
    await expect(body.locator(".shelf-cell")).toHaveCount(0);

    // And Files once more: still no graph row survives the swap.
    await page.locator("#bar-tab-files").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(body.locator(".shelf-cell").first()).toBeVisible();
    await expect(body.locator(".graph-row")).toHaveCount(0);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner panel file rows keep Send and Delete apart at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    await page.locator("#bar-tab-files").click();
    const body = page.locator("#side-panel-body");
    const row = body.locator(".shelf-item").first();
    await expect(row.locator(".shelf-cell")).toBeVisible();
    // Download lives in the viewer now, never in the row.
    await expect(row.locator(".shelf-download")).toHaveCount(0);
    const send = row.locator("button.shelf-send");
    const del = row.locator("button.shelf-del");
    await expect(send).toBeVisible();
    await expect(del).toBeVisible();
    await expect(del.locator("svg")).toBeVisible();
    // Each control names the file on hover and for readers.
    await expect(send).toHaveAttribute("title", /.+/);
    await expect(send).toHaveAttribute("aria-label", /.+/);
    await expect(del).toHaveAttribute("title", /.+/);
    await expect(del).toHaveAttribute("aria-label", /.+/);
    // Finger-size borderless icon buttons side by side: 44 px boxes that
    // never intersect.
    const boxes = await row.evaluate((item) => {
      const rect = (el: Element | null): { left: number; right: number; top: number; bottom: number; width: number; height: number } => {
        const box = el?.getBoundingClientRect() ?? new DOMRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      return {
        send: rect(item.querySelector("button.shelf-send")),
        del: rect(item.querySelector("button.shelf-del")),
      };
    });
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
    // The thumbnail stays at the left of the row, ahead of both controls.
    const order = await row.evaluate((item) => {
      const cellThumb = item.querySelector(".shelf-cell .shelf-thumb")?.getBoundingClientRect().left ?? 0;
      const sendLeft = item.querySelector("button.shelf-send")?.getBoundingClientRect().left ?? 0;
      const delLeft = item.querySelector("button.shelf-del")?.getBoundingClientRect().left ?? 0;
      return { cellThumb, sendLeft, delLeft };
    });
    expect(order.cellThumb).toBeLessThan(order.sendLeft);
    expect(order.cellThumb).toBeLessThan(order.delLeft);
    // A tap on Send's centre never deletes: no shelf_delete goes out.
    await page.evaluate(() => window.__fake.clearSent());
    await send.click();
    const sent = await page.evaluate(() => window.__fake.sent() as { t: string }[]);
    expect(sent.filter((frame) => frame.t === "shelf_delete")).toEqual([]);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner panel and rows wear the flat tool look at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // Overview rides the column as the kit's house icon, one icon for
    // one way home.
    const homeIcon = page.locator('.desktop-column [data-column="overview"] .column-icon');
    await expect(homeIcon.locator("svg")).toBeVisible();
    // The terminal reaches the pane's edges: stage black (#050505) to
    // the edge with the text starting 8 px inside the top and left edges.
    await expect(page.locator(".term-pane")).toHaveCSS("background-color", "rgb(5, 5, 5)");
    await expect(page.locator(".term-scale")).toHaveCSS("padding-top", "8px");
    await expect(page.locator(".term-scale")).toHaveCSS("padding-left", "8px");
    // The panel's header has no grey band, content shares one left margin,
    // file names truncate to one line with title, and rows are compact.
    await page.locator("#bar-tab-files").click();
    const panel = page.locator("#side-panel");
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(panel.locator(".side-panel-bar")).toHaveCSS("background-color", "rgb(1, 29, 28)");
    const fileLayout = await panel.evaluate((aside) => {
      const title = aside.querySelector("#side-panel-title") as HTMLElement;
      const thumb = aside.querySelector(".shelf-thumb") as HTMLElement;
      const name = aside.querySelector(".shelf-name") as HTMLElement;
      const item = aside.querySelector(".shelf-item") as HTMLElement;
      const upload = aside.querySelector(".shelf-upload") as HTMLElement | null;
      const nameStyle = getComputedStyle(name);
      return {
        titleLeft: title.getBoundingClientRect().left,
        thumbLeft: thumb.getBoundingClientRect().left,
        uploadLeft: upload && upload.offsetParent ? upload.getBoundingClientRect().left : null,
        thumbWidth: thumb.getBoundingClientRect().width,
        itemPadTop: getComputedStyle(item).paddingTop,
        nameWhiteSpace: nameStyle.whiteSpace,
        nameOverflow: nameStyle.overflow,
        nameEllipsis: nameStyle.textOverflow,
        nameTitle: name.title,
        nameText: name.textContent ?? "",
      };
    });
    expect(Math.abs(fileLayout.thumbLeft - fileLayout.titleLeft)).toBeLessThanOrEqual(1);
    if (fileLayout.uploadLeft !== null) {
      expect(Math.abs(fileLayout.uploadLeft - fileLayout.titleLeft)).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(fileLayout.thumbWidth - 36)).toBeLessThanOrEqual(1);
    expect(fileLayout.itemPadTop).toBe("4px");
    expect(fileLayout.nameWhiteSpace).toBe("nowrap");
    expect(fileLayout.nameOverflow).toBe("hidden");
    expect(fileLayout.nameEllipsis).toBe("ellipsis");
    expect(fileLayout.nameTitle).toBe(fileLayout.nameText);
    for (const selector of [".shelf-upload", ".shelf-order-toggle", ".shelf-view-toggle"]) {
      const control = panel.locator(selector).first();
      if ((await control.count()) > 0) {
        await expect(control).toHaveCSS("border-top-width", "0px");
        await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      }
    }
    await expect(panel.locator(".shelf-send").first()).toHaveCSS("border-top-width", "0px");
    await expect(panel.locator(".shelf-send").first()).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(panel.locator(".shelf-send").first()).toHaveCSS("min-width", "44px");
    await expect(panel.locator(".shelf-send").first()).toHaveCSS("min-height", "44px");
    // Graph names match the home list: 0.85rem regular, with the status
    // as an icon plus a coloured word and no box.
    await page.locator("#bar-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    const panelName = panel.locator(".graph-row .graph-name").first();
    await expect(panelName).toHaveCSS("font-size", "13.6px");
    await expect(panelName).toHaveCSS("font-weight", "400");
    const panelChip = panel.locator(".status-chip").first();
    await expect(panelChip).toHaveCSS("border-top-width", "0px");
    await expect(panelChip).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // Panel graph rows keep the rail rows' vertical spacing: 2 px above
    // and below, in a single flat line per row segment.
    const panelRow = panel.locator(".graph-row").first();
    await expect(panelRow).toHaveCSS("padding-top", "2px");
    await expect(panelRow).toHaveCSS("padding-bottom", "2px");
    await expect(panelRow).toHaveCSS("border-top-width", "0px");
    await expect(panelRow).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await panel.locator("#side-panel-close").click();
  });

  test(`owner session tab closes the side panel at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    await page.locator("#bar-tab-files").click();
    await expect(page.locator("#side-panel")).toBeVisible();
    // The pane routing already sits on session while the panel is open, so
    // the Session tab closes the panel rather than switching panes.
    await page.locator("#bar-tab-session").click();
    await expect(page.locator("#side-panel")).toBeHidden();
    await expect(page.locator("#bar-tab-session")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#bar-tab-session")).toBeFocused();
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });
}

test("owner panel covers the terminal in a narrower window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await openOwner(page);
  // The rail still rides along below 1280 px.
  const rail = await railBox(page);
  expect(Math.abs(rail.width - 284)).toBeLessThanOrEqual(2);
  // The panel covers the terminal instead of docking beside it.
  await page.locator("#bar-tab-graphs").click();
  const panel = page.locator("#side-panel");
  await expect(panel).toBeVisible();
  const panelBox = await panel.boundingBox();
  const paneBox = await page.locator(".term-pane").boundingBox();
  if (!panelBox || !paneBox) {
    throw new Error("no box for panel or pane");
  }
  expect(panelBox.width).toBeLessThanOrEqual(420);
  expect(panelBox.x).toBeGreaterThanOrEqual(paneBox.x - 1);
  expect(panelBox.x + panelBox.width).toBeGreaterThanOrEqual(paneBox.x + paneBox.width - 32);
  await panel.locator("#side-panel-close").click();
  await expect(panel).toBeHidden();
});

test("owner home overview wears board headings and borderless status words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  const overview = page.locator("#home-pane-overview");
  await expect(overview).toBeVisible();
  await expect(overview.locator(".graph-card").first()).toBeVisible();
  // No session list lives inside Overview; sessions stay in the side column.
  await expect(overview.locator("[data-session]")).toHaveCount(0);
  // Section headings are legible above their card grids.
  for (const heading of await overview.locator(".sessions-head h2").all()) {
    await expect(heading).toHaveCSS("font-size", "15.2px");
    await expect(heading).toHaveCSS("font-weight", "600");
  }
  // Status words inside board cards remain borderless with no box behind them.
  const chip = overview.locator(".status-chip").first();
  await expect(chip).toHaveCSS("border-top-width", "0px");
  await expect(chip).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  // The home Files tab keeps its mosaic under small borderless controls.
  await page.locator('.desktop-column [data-column="files"]').click();
  const files = page.locator(".shelf-page");
  await expect(files).toBeVisible();
  for (const selector of [".shelf-upload", ".shelf-order-toggle", ".shelf-view-toggle"]) {
    const control = files.locator(selector).first();
    if ((await control.count()) > 0) {
      await expect(control).toHaveCSS("border-top-width", "0px");
      await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
  }
  await expect(files.locator(".shelf-send").first()).toHaveCSS("border-top-width", "0px");
  await expect(files.locator(".shelf-send").first()).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await expect(files.locator(".shelf-send").first()).toHaveCSS("min-width", "44px");
  await expect(files.locator(".shelf-send").first()).toHaveCSS("min-height", "44px");
});

for (const viewport of VIEWPORTS) {
  test(`owner column groups sessions and opens one in place at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The column is 284 px wide with Agents and Terminals groups of cards.
    const rail = await railBox(page);
    expect(Math.abs(rail.width - 284)).toBeLessThanOrEqual(2);
    const column = page.locator(".desktop-column");
    await expect(column.locator('section[aria-label="Agents"]')).toBeVisible();
    await expect(column.locator('section[aria-label="Terminals"]')).toBeVisible();
    // Overview and Files entries, and no way back but the logo or Overview.
    await expect(column.locator('[data-column="overview"]')).toBeVisible();
    await expect(column.locator('[data-column="files"]')).toBeVisible();
    await expect(page.locator("#session-back")).toBeHidden();
    // The open session's card: the stripe and the name; the harness with
    // the short age; the last two workdir segments in mono.
    const open = column.locator('.session-card[aria-current="true"]');
    await expect(open).toHaveAttribute("data-rail-session", "smoke");
    await expect(open.locator(".card-name")).toHaveText("smoke");
    await expect(open.locator(".card-stripe")).toBeVisible();
    await expect(open.locator(".card-kind")).toBeHidden();
    await expect(open.locator(".card-meta")).toContainText("muse");
    await expect(open.locator(".card-meta")).not.toContainText("last output");
    await expect(open.locator(".card-workdir")).toHaveText("u/demo");
    const mono = await open
      .locator(".card-workdir")
      .evaluate((el) => getComputedStyle(el).fontFamily);
    expect(mono).toMatch(/JetBrains Mono/);
    // The collapse toggle is a borderless panel icon.
    const toggle = page.locator("#column-toggle");
    await expect(toggle.locator("svg")).toBeVisible();
    expect(await toggle.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
    // A card opens that session in the same view: the view stays mounted
    // while the title converges on the new session.
    await column.locator('.session-card[data-rail-session="shell"]').click();
    await expect(page.locator("main.session-view")).toBeVisible();
    await expect(page.locator("#bar-session-name")).toHaveText("shell");
    await expect(column.locator('.session-card[aria-current="true"]')).toHaveAttribute(
      "data-rail-session",
      "shell",
    );
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });

  test(`owner column collapses and the choice sticks at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    const toggle = page.locator("#column-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".desktop-column")).not.toHaveClass(/column-collapsed/);
    // Collapse: the cards' text goes, the entries keep icons with hover
    // names, the terminal takes the width, and the choice sticks.
    await page.evaluate(() => window.__fake.clearSent());
    await toggle.click();
    await expect(page.locator(".desktop-column")).toHaveClass(/column-collapsed/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".desktop-column .session-card .card-text").first()).toBeHidden();
    await expect(page.locator('.desktop-column [data-column="overview"]')).toHaveAttribute(
      "title",
      "Overview",
    );
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("1");
    expectFillsWindow(await sessionGeometry(page, "#session-bar"));
    // The width change refits the terminal: a tap re-asserts the wider
    // grid, and the terminal stays usable.
    await page.locator("#term-pane").click();
    await expect
      .poll(() => page.evaluate(() => window.__fake.sent() as { t: string }[]))
      .toContainEqual(expect.objectContaining({ t: "resize" }));
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Expand again: the cards return and the choice sticks.
    await toggle.click();
    await expect(page.locator(".desktop-column")).not.toHaveClass(/column-collapsed/);
    await expect(page.locator(".desktop-column .session-card").first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("0");
    expectFillsBesideRail(await sessionGeometry(page, "#session-bar"), (await railBox(page)).right);
  });

  test(`guest keeps the phone layout at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // The guest never loads the computer chunk or its styles: even on a
    // wide window it keeps the phone layout — back arrow, topbar, brand
    // and footer visible, tools in the bottom row, no side rail and no
    // desktop guest settings menu.
    await expect(page.locator(".session-bar")).toBeVisible();
    await expect(page.locator("#session-back")).toBeVisible();
    await expect(page.locator("main.session-view .rail")).toHaveCount(0);
    await expect(page.locator(".session-bar .session-title")).toHaveText("smoke");
    await expect
      .poll(() => page.evaluate(() => document.querySelector("#guest-conn")?.textContent ?? ""))
      .toContain("Connected");
    await expect(page.locator("#guest-settings")).toBeHidden();
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator("#brand-home")).toBeVisible();
    await expect(page.locator("footer.look-colophon")).toBeVisible();
    await expect(page.locator(".term-controls #term-copy")).toBeVisible();
    // A guest never sends a size, even when the window changes: the grid
    // stays the host's.
    await page.evaluate(() => window.__fake.clearSent());
    await page.setViewportSize({ width: viewport.width + 40, height: viewport.height });
    await page.waitForTimeout(400);
    const sent = await page.evaluate(() => window.__fake.sent() as { t: string }[]);
    expect(sent.filter((frame) => frame.t === "resize" || frame.t === "resize_release")).toEqual([]);
    // Keys shows the bar and remembers with the phone's choice on every
    // window: the guest never takes the computer layout's own choice.
    await page.locator("#term-keys").click();
    await expect(page.locator("#keybar")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar"))).toBe("1");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar.desktop"))).toBeNull();
    // The way back is the session bar's back arrow: shared sessions.
    await page.locator("#session-back").click();
    await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
  });
}

test("guest tools stay in the bottom row across the breakpoint", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openGuest(page);
  // The guest keeps the phone layout on every window: the tools never
  // ride the session bar, on a computer width or a phone one.
  await expect(page.locator(".session-bar .desktop-tools #term-copy")).toHaveCount(0);
  await expect(page.locator(".term-controls #term-copy")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".session-bar .desktop-tools #term-copy")).toHaveCount(0);
  await expect(page.locator(".term-controls")).toBeVisible();
  await expect(page.locator(".term-controls #term-copy")).toBeVisible();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator(".session-bar .desktop-tools #term-copy")).toHaveCount(0);
  await expect(page.locator(".term-controls #term-copy")).toBeVisible();
});

for (const viewport of VIEWPORTS) {
  test(`guest keeps no rail at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // The guest never loads the computer chunk: no rail on any window.
    await expect(page.locator("main.session-view.rail-collapsed")).toHaveCount(0);
    await expect(page.locator("main.session-view .rail")).toHaveCount(0);
    await expect(page.locator(".rail-toggle")).toHaveCount(0);
    // The list back from the back arrow is flat with no way to spawn.
    await page.locator("#session-back").click();
    await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
    await expect(page.locator('#guest-list [data-session="smoke"]')).toBeVisible();
    await expect(page.locator("#session-new")).toHaveCount(0);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });
}

test("guest lists several shared sessions flat", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openGuest(page, "screen=guest&grant=smoke,shell");
  // More than one shared, still no rail: the list back from the back
  // arrow carries them flat.
  await expect(page.locator("main.session-view .rail")).toHaveCount(0);
  await page.locator("#session-back").click();
  await expect(page.locator('#guest-list [data-session="shell"]')).toBeVisible();
  await page.locator('#guest-list [data-session="shell"]').click();
  await expect(page.locator(".session-bar .session-title")).toHaveText("shell");
});

for (const viewport of VIEWPORTS) {
  test(`owner terminal reaches both edges and has no footer at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    await expect(page.locator("footer.look-colophon")).toHaveCount(0);
    const edges = await page.evaluate(() => {
      const rail = document.querySelector("aside.rail") as HTMLElement;
      const pane = document.querySelector(".term-pane") as HTMLElement;
      const fit = document.querySelector(".term-fit") as HTMLElement;
      if (!rail || !pane || !fit) {
        return null;
      }
      const railBox = rail.getBoundingClientRect();
      const paneBox = pane.getBoundingClientRect();
      const fitBox = fit.getBoundingClientRect();
      return {
        railToPane: Math.abs(paneBox.left - railBox.right),
        paneToRightEdge: Math.abs(window.innerWidth - paneBox.right),
        paneToBottomEdge: Math.abs(window.innerHeight - paneBox.bottom),
        fitRightGap: paneBox.right - fitBox.right,
        fitBottomGap: paneBox.bottom - fitBox.bottom,
      };
    });
    expect(edges).not.toBeNull();
    expect(edges?.railToPane ?? 99).toBeLessThanOrEqual(1);
    expect(edges?.paneToRightEdge ?? 99).toBeLessThanOrEqual(1);
    expect(edges?.paneToBottomEdge ?? 99).toBeLessThanOrEqual(1);
    expect(edges?.fitRightGap ?? 99).toBeLessThanOrEqual(1);
    expect(edges?.fitBottomGap ?? 99).toBeLessThanOrEqual(1);

    // With Files docked beside the terminal, the terminal ends at the panel's line.
    await page.locator("#bar-tab-files").click();
    await expect(page.locator("#side-panel")).toBeVisible();
    const docked = await page.evaluate(() => {
      const pane = document.querySelector(".term-pane") as HTMLElement;
      const panel = document.querySelector("#side-panel") as HTMLElement;
      if (!pane || !panel) {
        return null;
      }
      return Math.abs(panel.getBoundingClientRect().left - pane.getBoundingClientRect().right);
    });
    expect(docked).not.toBeNull();
    expect(docked ?? 99).toBeLessThanOrEqual(1);
  });
}
