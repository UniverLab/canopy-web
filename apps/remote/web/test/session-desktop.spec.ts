// SPDX-License-Identifier: Apache-2.0
// The computer layout: at 1024 px and wider with a fine pointer the open
// session fills the window like a desktop tool — the terminal takes all
// the width and all the height the thin topbar leaves, the page never
// scrolls and no bottom bar renders. The topbar carries the session name,
// the Files, Session and Graphs text tabs and the terminal tools as
// borderless icons; the rail beside it is a flat list of one-line rows.
// Covered for the owner and the guest at 1280x800 and 1920x1080. In a
// 1280 px or wider window a 420 px Files/Graphs panel docks at the
// terminal's right with the terminal still usable.
import { expect, test, type Page } from "@playwright/test";

const VIEWPORTS = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "1920x1080", width: 1920, height: 1080 },
] as const;

async function terminalText(page: Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

interface SessionGeometry {
  winW: number;
  winH: number;
  paneLeft: number;
  paneRight: number;
  paneTop: number;
  paneBottom: number;
  topH: number;
  pageScroll: number;
}

async function sessionGeometry(page: Page, topSelector: string): Promise<SessionGeometry> {
  return page.evaluate((selector: string) => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const top = document.querySelector(selector) as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    const paneBox = pane.getBoundingClientRect();
    const topBox = top.getBoundingClientRect();
    return {
      winW: window.innerWidth,
      winH: window.innerHeight,
      paneLeft: paneBox.left,
      paneRight: paneBox.right,
      paneTop: paneBox.top,
      paneBottom: paneBox.bottom,
      topH: topBox.height,
      pageScroll: doc.scrollHeight - doc.clientHeight,
    };
  }, topSelector);
}

/** The terminal takes the window's width and the height the topbar leaves. */
function expectFillsWindow(geometry: SessionGeometry): void {
  // The window width, inside the main's 1 rem padding each side.
  expect(geometry.paneLeft).toBeLessThanOrEqual(20);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  // No bottom bar: the pane ends at the window's bottom edge.
  expect(geometry.winH - geometry.paneBottom).toBeLessThanOrEqual(24);
  // The pane is most of the window, not the phone's 40 dvh card.
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  // The page never scrolls.
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
}

/** The terminal fills the window beside the open 280 px rail. */
function expectFillsBesideRail(geometry: SessionGeometry, railRight: number): void {
  // The pane starts where the rail ends, inside the grid gap.
  expect(geometry.paneLeft).toBeGreaterThan(200);
  expect(Math.abs(geometry.paneLeft - railRight)).toBeLessThanOrEqual(32);
  expect(geometry.winW - geometry.paneRight).toBeLessThanOrEqual(20);
  expect(geometry.winH - geometry.paneBottom).toBeLessThanOrEqual(24);
  expect(geometry.paneBottom - geometry.paneTop).toBeGreaterThan(geometry.winH / 2);
  expect(geometry.pageScroll).toBeLessThanOrEqual(1);
}

/** The bottom bar is gone: every control rides the topbar as icons. */
async function expectTopbarTools(page: Page, bar: string): Promise<void> {
  await expect(page.locator(".term-controls")).toBeHidden();
  const tools = page.locator(`${bar} .desktop-tools`);
  await expect(tools).toBeVisible();
  for (const id of ["term-zoom-out", "term-zoom-in", "term-keys", "term-copy", "term-paste"]) {
    const button = tools.locator(`#${id}`);
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("title", /.+/);
  }
  // The rest ride the bar too whenever they exist: Attach, Quick,
  // Builder, dictate and fullscreen keep their wiring up here.
  for (const id of ["term-attach", "term-quickinput", "term-builder", "term-dictate", "term-fullscreen"]) {
    if ((await page.locator(`#${id}`).count()) > 0) {
      await expect(tools.locator(`#${id}`)).toHaveCount(1);
    }
  }
  // Nothing stays behind: the hidden bottom row keeps no buttons at all.
  await expect(page.locator(".term-controls button")).toHaveCount(0);
  // The tools are borderless icons: the text labels stay for readers only.
  await expect(tools.locator("#term-keys span")).toBeHidden();
  // The terminal reaches the edges of its area: square, no frame.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".term-pane") as HTMLElement).borderRadius)).toBe(
    "0px",
  );
  // The bar buttons are borderless icons the same size as the tools:
  // menu, back and both closes wear no box and a 16 px glyph. A guest
  // carries no menu or close, so only the buttons on the bar count.
  for (const id of ["session-menu", "session-back", "session-close"]) {
    const button = page.locator(`.session-chrome #${id}, .session-bar #${id}`);
    if ((await button.count()) === 0) {
      continue;
    }
    const box = await button.evaluate((el) => {
      const style = getComputedStyle(el);
      const svg = el.querySelector("svg");
      const glyph = svg ? svg.getBoundingClientRect() : { width: 0, height: 0 };
      return {
        border: style.borderTopWidth,
        background: style.backgroundColor,
        glyphW: glyph.width,
        glyphH: glyph.height,
      };
    });
    expect(box.border).toBe("0px");
    expect(box.background).toBe("rgba(0, 0, 0, 0)");
    expect(box.glyphW).toBeLessThanOrEqual(17);
    expect(box.glyphH).toBeLessThanOrEqual(17);
  }
  // One sans interface face, JetBrains Mono for technical text: the
  // phone's serif never shows in the computer layout.
  const faces = await page.evaluate(() => ({
    body: getComputedStyle(document.querySelector("main.session-view") as HTMLElement).fontFamily,
    title: getComputedStyle(document.querySelector(".session-title") as HTMLElement).fontFamily,
  }));
  expect(faces.body).not.toMatch(/Garamond|Georgia|Old Standard/);
  expect(faces.body).toMatch(/system-ui/);
  expect(faces.title).toContain("JetBrains Mono");
}

async function railBox(page: Page): Promise<{ left: number; right: number; width: number }> {
  const box = await page.locator("aside.rail").boundingBox();
  if (!box) {
    throw new Error("no box for .rail");
  }
  return { left: box.x, right: box.x + box.width, width: box.width };
}

async function openOwner(page: Page): Promise<void> {
  await page.goto("/fake.html");
  await expect(page.locator('#home-pane-overview [data-session="smoke"]')).toBeVisible();
  // The column card opens the session, like the list row would.
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  // The host pushes a fourth shelf file 2 s after attach and the lists
  // repaint around it: wait it out before grabbing rows, so a repaint
  // never detaches them mid-assertion.
  await expect(page.locator("#pane-files-badge")).toHaveText("1");
}

async function openGuest(page: Page, query = "screen=guest"): Promise<void> {
  await page.goto(`/fake.html?${query}`);
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

for (const viewport of VIEWPORTS) {
  test(`owner session fills the window at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The shared frame: the app topbar over the view, one thin session
    // chrome above the panes with the name, the text tabs and the tools;
    // the bottom bar is gone.
    await expect(page.locator(".session-chrome")).toBeVisible();
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".topbar .host")).toContainText("smoke host");
    await expect(page.locator("#pane-tab-files .tab-icon")).toBeHidden();
    await expect(page.locator("#pane-tab-graphs")).toHaveText("Graphs");
    await expectTopbarTools(page, ".session-chrome");
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
    // The key bar stays hidden behind Keys, remembered apart from the phone.
    await expect(page.locator("#keybar")).toBeHidden();
    await page.locator("#term-keys").click();
    await expect(page.locator("#keybar")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar.desktop"))).toBe("1");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar"))).toBeNull();
    // The terminal keeps the keyboard focus, and gets it back after a
    // control that opens nothing.
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as Element | null)?.className ?? ""))
      .toContain("xterm-helper-textarea");
    await page.locator("#term-zoom-in").click();
    await expect
      .poll(() => page.evaluate(() => (document.activeElement as Element | null)?.className ?? ""))
      .toContain("xterm-helper-textarea");
  });

  test(`owner column groups sessions and opens one in place at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // The column is 280 px wide with Agents and Terminals groups of cards.
    const rail = await railBox(page);
    expect(Math.abs(rail.width - 280)).toBeLessThanOrEqual(2);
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
    await expect(open.locator(".card-kind svg")).toBeVisible();
    await expect(open.locator(".card-harness")).toContainText("muse");
    await expect(open.locator(".card-age")).not.toContainText("last output");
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
    await expect(page.locator(".session-title")).toHaveText("shell");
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
    expectFillsWindow(await sessionGeometry(page, ".session-chrome"));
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
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
  });

  test(`owner panel docks beside the terminal at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    // Graphs opens in the right panel: 420 px wide with the terminal
    // still visible and usable beside it.
    await page.locator("#pane-tab-graphs").click();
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
    const geometry = await sessionGeometry(page, ".session-chrome");
    expect(geometry.paneRight).toBeLessThanOrEqual(panelBox.x + 32);
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Its button closes it again, with the focus back on that button.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#pane-tab-graphs")).toBeFocused();
    expectFillsBesideRail(await sessionGeometry(page, ".session-chrome"), (await railBox(page)).right);
    // Files replaces it in the same panel.
    await page.locator("#pane-tab-files").click();
    await expect(panel).toBeVisible();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(panel.locator("#side-panel-close")).toBeFocused();
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
    // Opening Graphs replaces Files.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    // The panel's own close button closes it and returns the focus.
    await panel.locator("#side-panel-close").click();
    await expect(panel).toBeHidden();
    await expect(page.locator("#pane-tab-graphs")).toBeFocused();
  });

  test(`owner panel swaps Graphs and Files without mixing their rows at ${viewport.label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openOwner(page);
    const panel = page.locator("#side-panel");
    const body = panel.locator("#side-panel-body");

    // Graphs first: graph rows only, never file cells.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    await expect(body.locator(".graph-row").first()).toBeVisible();
    await expect(body.locator(".shelf-cell")).toHaveCount(0);

    // Files replaces Graphs in the same slot: file rows only.
    await page.locator("#pane-tab-files").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
    await expect(body.locator(".shelf-cell").first()).toBeVisible();
    await expect(body.locator(".graph-row")).toHaveCount(0);

    // Back to Graphs: the file cells are gone again.
    await page.locator("#pane-tab-graphs").click();
    await expect(panel.locator("#side-panel-title")).toHaveText("Graphs");
    await expect(body.locator(".graph-row").first()).toBeVisible();
    await expect(body.locator(".shelf-cell")).toHaveCount(0);

    // And Files once more: still no graph row survives the swap.
    await page.locator("#pane-tab-files").click();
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
    await page.locator("#pane-tab-files").click();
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
    // the edge with the text starting 8 px inside the left edge.
    await expect(page.locator(".term-pane")).toHaveCSS("background-color", "rgb(5, 5, 5)");
    await expect(page.locator(".term-scale")).toHaveCSS("padding-left", "8px");
    // The panel's file controls are small borderless rows aligned with
    // the tab row's height, never boxes.
    await page.locator("#pane-tab-files").click();
    const panel = page.locator("#side-panel");
    await expect(panel.locator("#side-panel-title")).toHaveText("Files");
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
    await page.locator("#pane-tab-graphs").click();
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

  test(`guest session fills the window at ${viewport.label}`, async ({ page }) => {

    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // One thin top row: name, tools and settings; brand and footer out.
    // No back arrow: the rail's Home row goes back on a computer.
    await expect(page.locator(".session-bar")).toBeVisible();
    await expect(page.locator("#session-back")).toBeHidden();
    await expect(page.locator(".session-bar .session-title")).toHaveText("smoke");
    await expect
      .poll(() => page.evaluate(() => document.querySelector("#guest-conn")?.textContent ?? ""))
      .toContain("Connected");
    await expect(page.locator("#guest-settings")).toBeVisible();
    await expect(page.locator(".topbar")).toBeHidden();
    await expect(page.locator("#brand-home")).toBeHidden();
    await expect(page.locator("footer.look-colophon")).toBeHidden();
    await expectTopbarTools(page, ".session-bar");
    expectFillsWindow(await sessionGeometry(page, ".session-bar"));
    // A guest never sends a size, even when the window changes: the grid
    // stays the host's.
    await page.evaluate(() => window.__fake.clearSent());
    await page.setViewportSize({ width: viewport.width + 40, height: viewport.height });
    await page.waitForTimeout(400);
    const sent = await page.evaluate(() => window.__fake.sent() as { t: string }[]);
    expect(sent.filter((frame) => frame.t === "resize" || frame.t === "resize_release")).toEqual([]);
    // Keys shows the bar and remembers apart from the phone's choice.
    await page.locator("#term-keys").click();
    await expect(page.locator("#keybar")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar.desktop"))).toBe("1");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.keybar"))).toBeNull();
    // The way back is the rail's Home row: it returns to shared sessions.
    await page.locator(".rail-toggle").click();
    await page.locator(".rail [data-rail-sessions]").click();
    await expect(page.locator("main.sessions")).toBeVisible();
  });

  test(`guest rail starts collapsed for one shared session at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openGuest(page);
    // One shared session: the column starts collapsed.
    await expect(page.locator("main.session-view")).toHaveClass(/rail-collapsed/);
    await expect(page.locator(".rail .rail-row")).toHaveCount(0);
    // Expanding shows the shared sessions flat with no way to spawn.
    await page.locator(".rail-toggle").click();
    await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
    await expect(page.locator('.rail-row[aria-current="true"]')).toHaveAttribute("data-session", "smoke");
    await expect(page.locator(".rail .session-group")).toHaveCount(0);
    await expect(page.locator("#rail-new")).toHaveCount(0);
    await expect(page.locator(".rail [data-rail-sessions]")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed.guest"))).toBe("0");
    await expect.poll(() => terminalText(page)).toContain("hello from the host");
  });
}

test("owner home overview wears short ages and label headings", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  const overview = page.locator("#home-pane-overview");
  await expect(overview).toBeVisible();
  // Session times use the rail's short form, never the long sentence.
  for (const age of await overview.locator(".session-age").allTextContents()) {
    expect(age).not.toContain("last output");
  }
  // Sessions, Graphs, Agents and Terminals wear the small muted label,
  // not the title scale.
  for (const selector of [
    "#session-list .sessions-head h2",
    "#home-graphs-host .sessions-head h2",
    ".session-group",
  ]) {
    const heading = overview.locator(selector).first();
    if ((await heading.count()) > 0) {
      await expect(heading).toHaveCSS("font-size", "13.6px");
      await expect(heading).toHaveCSS("font-weight", "400");
    }
  }
  // Home graph rows match the panel: the same type, status with no box.
  const homeName = overview.locator(".graph-row .graph-name").first();
  await expect(homeName).toHaveCSS("font-size", "13.6px");
  await expect(homeName).toHaveCSS("font-weight", "400");
  await expect(overview.locator(".status-chip").first()).toHaveCSS("border-top-width", "0px");
  await expect(overview.locator(".status-chip").first()).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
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

test("guest rail opens with several shared sessions", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openGuest(page, "screen=guest&grant=smoke,shell");
  // More than one shared: the column starts open with a flat list.
  await expect(page.locator("main.session-view")).not.toHaveClass(/rail-collapsed/);
  await expect(page.locator(".rail .session-group")).toHaveCount(0);
  await page.locator('.rail-row[data-session="shell"]').click();
  await expect(page.locator(".session-bar .session-title")).toHaveText("shell");
  await expect(page.locator('.rail-row[aria-current="true"]')).toHaveAttribute("data-session", "shell");
});

test("guest tools follow the window across the breakpoint", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await openGuest(page);
  await expectTopbarTools(page, ".session-bar");
  // A narrower touch-width window returns the tools to the bottom row.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".session-bar .desktop-tools #term-copy")).toHaveCount(0);
  await expect(page.locator(".term-controls")).toBeVisible();
  await expect(page.locator(".term-controls #term-copy")).toBeVisible();
  // Widening again rides them back up into the thin topbar.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expectTopbarTools(page, ".session-bar");
});

test("owner terminal reaches the pane's right and bottom edges", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openOwner(page);
  // The fit ends where the pane ends: no inset at the right or bottom.
  const edges = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const fit = document.querySelector(".term-fit") as HTMLElement;
    if (!pane || !fit) {
      return null;
    }
    const paneBox = pane.getBoundingClientRect();
    const fitBox = fit.getBoundingClientRect();
    return {
      right: paneBox.right - fitBox.right,
      bottom: paneBox.bottom - fitBox.bottom,
    };
  });
  expect(edges).not.toBeNull();
  expect(edges?.right ?? 99).toBeLessThanOrEqual(1);
  expect(edges?.bottom ?? 99).toBeLessThanOrEqual(1);
});

test("owner session tab closes the side panel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openOwner(page);
  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#side-panel")).toBeVisible();
  // The pane routing already sits on session while the panel is open, so
  // the Session tab closes the panel rather than switching panes.
  await page.locator("#pane-tab-session").click();
  await expect(page.locator("#side-panel")).toBeHidden();
  await expect(page.locator("#pane-tab-session")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#pane-tab-session")).toBeFocused();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
});

test("owner panel covers the terminal in a narrower window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await openOwner(page);
  // The rail still rides along below 1280 px.
  const rail = await railBox(page);
  expect(Math.abs(rail.width - 280)).toBeLessThanOrEqual(2);
  // The panel covers the terminal instead of docking beside it.
  await page.locator("#pane-tab-graphs").click();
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
