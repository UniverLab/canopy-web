// SPDX-License-Identifier: Apache-2.0
// The computer layout's shared frame: on a wide window with a fine
// pointer every screen — the session screen included — shares one top
// bar and one side column. The bar holds the logo, the host with its
// metrics, the bell, the gear and the user menu with equal space at
// both edges; the column holds Overview and Files, then the Agents and
// Terminals groups with a + button each. Covered at 1280, 1716 and
// 2560 px wide.
import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [1280, 1716, 2560] as const;

async function openHome(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
}

function columnCard(page: Page, id: string): ReturnType<Page["locator"]> {
  return page.locator(`.desktop-column [data-rail-session="${id}"]`);
}

async function openSession(page: Page, width: number): Promise<void> {
  await openHome(page, width);
  await columnCard(page, "smoke").click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
}

/** The sessions list the host pushes; each card's stamp is settable alone. */
async function pushSessions(
  page: Page,
  smokeLastOutputSec: number,
  shellLastOutputSec: number | null = null,
): Promise<void> {
  await page.evaluate(
    ([smoke, shell]) => {
      window.__fake.notifyBad({
        t: "sessions",
        items: [
          {
            id: "smoke",
            name: "smoke",
            cli: "muse",
            model: "spark",
            workdir: "/home/u/demo",
            status: "running",
            kind: "agent",
            last_output_at: smoke,
          },
          {
            id: "shell",
            name: "shell",
            cli: "",
            model: "",
            workdir: "/home/u/demo",
            status: "running",
            kind: "terminal",
            last_output_at: shell ?? smoke - 120,
          },
        ],
      });
    },
    [smokeLastOutputSec, shellLastOutputSec] as const,
  );
}

for (const width of WIDTHS) {
  test(`the bar and the column frame Overview at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    // One top bar: the logo, the host chip, the user menu button.
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator("#brand-home")).toBeVisible();
    await expect(page.locator(".topbar .host")).toContainText("smoke host");
    await expect(page.locator(".topbar #settings-open")).toBeVisible();
    await expect(page.locator(".topbar .login-name")).toHaveText("smoke");
    // The Disconnect icon left the bar; the menu carries it instead.
    await expect(page.locator(".topbar #conn-disconnect")).toBeHidden();
    // The side column: Overview and Files entries, then the groups.
    const column = page.locator(".desktop-column");
    await expect(column).toBeVisible();
    await expect(column.locator('[data-column="overview"]')).toHaveText("Overview");
    await expect(column.locator('[data-column="files"]')).toHaveText("Files");
    const selectedBackground = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--surface-bg-raise)";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    // The fake host pushes every 1.5 s and each push repaints the column,
    // so a one-shot read can land on a detached node; poll instead.
    await expect
      .poll(() =>
        column
          .locator('[data-column="overview"]')
          .evaluate((entry) => getComputedStyle(entry).backgroundColor),
      )
      .toBe(selectedBackground);
    await expect(column.locator('[data-new="agent"]')).toHaveAttribute(
      "aria-label",
      "Start a new agent session",
    );
    await expect(column.locator('[data-new="terminal"]')).toBeVisible();
    // No tab switch on the computer layout: the column owns navigation.
    await expect(page.locator(".tab-switch")).toHaveCount(0);
    // No back arrow anywhere: the way back is the logo or Overview.
    await expect(page.locator("#session-back")).toHaveCount(0);
  });

  test(`the bar and the column frame a session at ${width}px`, async ({ page }) => {
    await openSession(page, width);
    // The session screen shares the same top bar and side column.
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".topbar .host")).toContainText("smoke host");
    // The host's CPU, MEM and GPU readings ride the bar in a session too.
    await expect(page.locator(".topbar #metrics-strip")).toBeVisible();
    await expect(page.locator(".desktop-column")).toBeVisible();
    // The open session's card is highlighted.
    await expect(columnCard(page, "smoke")).toHaveAttribute("aria-current", "true");
    // No back arrow: the logo goes home.
    await expect(page.locator("#session-back")).toBeHidden();
    await page.locator("#brand-home").click();
    await expect(page.locator("main.sessions")).toBeVisible();
  });

  test(`the user menu names the host, Disconnect and Sign out at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    // The button shows the user name and a chevron.
    await expect(page.locator("#account summary .login-name")).toHaveText("smoke");
    await expect(page.locator("#account summary svg")).toBeVisible();
    await page.locator("#account summary").click();
    const menu = page.locator(".account-menu");
    // The computer name sits over its state, then a separator.
    await expect(menu.locator(".account-host-name")).toContainText("smoke host");
    await expect(menu.locator(".account-host-state")).toContainText("online");
    await expect(menu.locator(".account-sep")).toBeVisible();
    // Flat rows with an icon and a label at the interface size.
    await expect(menu.locator("#menu-disconnect")).toBeVisible();
    await expect(menu.locator("#menu-disconnect svg")).toBeVisible();
    await expect(menu.locator("#menu-disconnect")).toContainText("Disconnect");
    await expect(menu.locator("#signout-menu")).toBeVisible();
    await expect(menu.locator("#signout-menu svg")).toBeVisible();
    // Forget this device left the menu for the settings screen.
    await expect(menu.locator("#forget-menu")).toBeHidden();
  });

  test(`agents and terminals list apart with their own starters at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    const column = page.locator(".desktop-column");
    const agents = column.locator('section[aria-label="Agents"]');
    const terminals = column.locator('section[aria-label="Terminals"]');
    await expect(agents.locator('[data-rail-session="smoke"]')).toBeVisible();
    await expect(agents.locator('[data-rail-session="shell"]')).toHaveCount(0);
    await expect(terminals.locator('[data-rail-session="shell"]')).toBeVisible();
    await expect(terminals.locator('[data-rail-session="smoke"]')).toHaveCount(0);
    // The agent starter opens the dialog on the agent kind.
    await column.locator('[data-new="agent"]').click();
    await expect(page.locator("#new-form")).toBeVisible();
    await expect(page.locator("#new-kind-agent")).toBeChecked();
    await page.locator("#new-cancel").click();
    // The terminal starter opens the dialog on the terminal kind.
    await column.locator('[data-new="terminal"]').click();
    await expect(page.locator("#new-form")).toBeVisible();
    await expect(page.locator("#new-kind-terminal")).toBeChecked();
    await page.locator("#new-cancel").click();
  });

  test(`the column collapses and the choice sticks at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    const toggle = page.locator("#column-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".desktop-column")).not.toHaveClass(/column-collapsed/);
    await toggle.click();
    await expect(page.locator(".desktop-column")).toHaveClass(/column-collapsed/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("1");
    // Collapsed, every entry keeps its icon with its name as a hover label.
    await expect(columnCard(page, "smoke").locator(".card-kind svg")).toBeVisible();
    await expect(columnCard(page, "smoke")).toHaveAttribute("title", "smoke");
    await page.reload();
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    await expect(page.locator(".desktop-column")).toHaveClass(/column-collapsed/);
    // Expanding sticks too.
    await page.locator("#column-toggle").click();
    await expect(page.locator(".desktop-column")).not.toHaveClass(/column-collapsed/);
    expect(await page.evaluate(() => localStorage.getItem("canopy.remote.rail.collapsed"))).toBe("0");
    await page.reload();
    await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
    await expect(page.locator(".desktop-column")).not.toHaveClass(/column-collapsed/);
  });

  test(`the toggle is borderless and aligned, the open card is marked, Overview wears the house at ${width}px`, async ({ page }) => {
    await openSession(page, width);
    const look = await page.evaluate(() => {
      const toggle = document.querySelector("#column-toggle") as HTMLElement;
      const entry = document.querySelector('.desktop-column [data-column="overview"]') as HTMLElement;
      const rail = document.querySelector("aside.rail") as HTMLElement;
      const open = document.querySelector('.desktop-column [data-rail-session="smoke"]') as HTMLElement;
      const other = document.querySelector('.desktop-column [data-rail-session="shell"]') as HTMLElement;
      const quietStripe = other.querySelector(".card-stripe") as HTMLElement;
      const toggleBox = toggle.getBoundingClientRect();
      const entryBox = entry.getBoundingClientRect();
      return {
        toggleBorder: getComputedStyle(toggle).borderTopWidth,
        toggleMidY: toggleBox.top + toggleBox.height / 2,
        entryMidY: entryBox.top + entryBox.height / 2,
        toggleLeft: toggleBox.left,
        entryRight: entryBox.right,
        railWidth: rail.getBoundingClientRect().width,
        railDivider: getComputedStyle(rail).borderRightWidth,
        openBorderWidth: getComputedStyle(open).borderTopWidth,
        openBg: getComputedStyle(open).backgroundColor,
        otherBg: getComputedStyle(other).backgroundColor,
        quietStripeBg: getComputedStyle(quietStripe).backgroundColor,
        houseIcon: entry.querySelector(".column-icon")?.innerHTML ?? "",
      };
    });
    expect(look.toggleBorder).toBe("0px");
    // Toggle shares the Overview row at its right edge.
    expect(Math.abs(look.toggleMidY - look.entryMidY)).toBeLessThanOrEqual(4);
    expect(look.toggleLeft).toBeGreaterThanOrEqual(look.entryRight - 1);
    expect(Math.abs(look.railWidth - 284)).toBeLessThanOrEqual(2);
    expect(look.railDivider).toBe("1px");
    // Selected card is marked by background, not border.
    expect(look.openBorderWidth).toBe("0px");
    expect(look.openBg).not.toBe(look.otherBg);
    // Quiet uses muted green (#2f7d52), not amber.
    expect(look.quietStripeBg).toBe("rgb(47, 125, 82)");
    expect(look.houseIcon).toContain("M15 21v-8");
  });

  test(`the bar spans full width with equal space at both edges at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    await page.evaluate(() => document.fonts.ready);
    const gaps = await page.evaluate(() => {
      const inner = document.querySelector(".topbar-inner") as HTMLElement;
      const col = document.querySelector("#desktop-column-host") as HTMLElement;
      const logo = document.querySelector("#brand-home svg") as unknown as Element;
      const summary = document.querySelector(".topbar #account summary") as HTMLElement;
      if (!inner || !col || !logo || !summary) {
        return null;
      }
      const innerBox = inner.getBoundingClientRect();
      const colBox = col.getBoundingClientRect();
      const logoBox = logo.getBoundingClientRect();
      const summaryBox = summary.getBoundingClientRect();
      return {
        innerLeft: innerBox.left,
        innerRight: innerBox.right,
        colLeft: colBox.left,
        colWidth: colBox.width,
        colDivider: getComputedStyle(col).borderRightWidth,
        left: logoBox.left - innerBox.left,
        right: innerBox.right - summaryBox.right,
      };
    });
    expect(gaps).not.toBeNull();
    expect(gaps?.innerLeft).toBe(0);
    expect(gaps?.innerRight).toBe(width);
    expect(Math.abs((gaps?.colLeft ?? 0) - (gaps?.left ?? 99))).toBeLessThanOrEqual(2);
    expect(Math.abs((gaps?.colWidth ?? 0) - 284)).toBeLessThanOrEqual(2);
    expect(gaps?.colDivider).toBe("1px");
    expect(Math.abs((gaps?.left ?? 99) - (gaps?.right ?? 0))).toBeLessThanOrEqual(1);
  });

  test(`a 24-character session name shows whole in the side column at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    const longName = "alpha-refactor-telemetry";
    expect(longName).toHaveLength(24);
    await page.evaluate((name) => {
      window.__fake.notifyBad({
        t: "sessions",
        items: [
          {
            id: "alpha-long",
            name,
            cli: "claude",
            model: "",
            workdir: "/home/u/projects/canopy-web",
            status: "running",
            kind: "agent",
            last_output_at: Math.floor(Date.now() / 1000),
          },
          {
            id: "shell",
            name: "shell",
            cli: "",
            model: "",
            workdir: "/home/u/demo",
            status: "running",
            kind: "terminal",
            last_output_at: Math.floor(Date.now() / 1000) - 120,
          },
        ],
      });
    }, longName);
    const card = columnCard(page, "alpha-long");
    await expect(card).toBeVisible();
    await expect(card.locator(".card-name")).toHaveText(longName);
    await expect(card.locator(".card-name")).toHaveAttribute("title", longName);
    await expect(card.locator(".card-kind")).toBeHidden();
    await expect(card.locator(".card-meta")).toContainText("claude,");
    await expect(card.locator(".card-workdir")).toHaveText("projects/canopy-web");
    const fits = await card.locator(".card-name").evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(fits.scrollWidth).toBeLessThanOrEqual(fits.clientWidth + 1);
  });
}

for (const width of WIDTHS) {
test(`the computer frame reads sans, never the phone serif at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  const faces = await page.evaluate(() => {
    const pick = (selector: string): string => {
      const el = document.querySelector(selector);
      return el === null ? "" : getComputedStyle(el).fontFamily;
    };
    return {
      bar: pick(".topbar"),
      column: pick(".desktop-column"),
      head: pick(".column-group-head h2"),
    };
  });
  for (const face of [faces.bar, faces.column, faces.head]) {
    expect(face).toContain("system-ui");
    expect(face).not.toContain("Garamond");
  }
});
}

for (const width of WIDTHS) {
test(`fresh cards read Quiet until a change of last output is seen at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  // A page that has just loaded has seen no change yet.
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
  // A first push moves both cards, then twelve seconds without a further
  // change settles them back: the window that follows is deterministic.
  const first = Math.floor(Date.now() / 1000);
  await pushSessions(page, first);
  await page.waitForTimeout(12_500);
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
  // A repeat of the same values moves nothing: both stay Quiet.
  await pushSessions(page, first);
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
  // A changed last output time starts the Working window on that card only.
  await pushSessions(page, Math.floor(Date.now() / 1000), first - 120);
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Working");
  await expect(columnCard(page, "smoke").locator(".card-stripe")).toHaveClass(/card-stripe-working/);
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-stripe")).toHaveClass(/card-stripe-quiet/);
  // Twelve seconds without a further change, back to Quiet.
  await page.waitForTimeout(12_500);
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
});
}

for (const width of WIDTHS) {
test(`an exited session reads its code and a lost link reads Disconnected at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  // A non-zero exit is an Error card with its own stripe and words.
  await page.evaluate(() => {
    window.__fake.notifyBad({ t: "exited", id: "smoke", code: 2 });
  });
  const smoke = columnCard(page, "smoke");
  await expect(smoke.locator(".card-label")).toHaveText("Exited with code 2");
  await expect(smoke.locator(".card-stripe")).toHaveClass(/card-stripe-error/);
  // No link to the host: every card waits.
  await page.evaluate(() => {
    window.__fake.connection?.("retrying in 60s");
    window.__fake.notifyBad({
      t: "sessions",
      items: [
        {
          id: "smoke",
          name: "smoke",
          cli: "muse",
          model: "spark",
          workdir: "/home/u/demo",
          status: "running",
          kind: "agent",
          last_output_at: Math.floor(Date.now() / 1000),
        },
        {
          id: "shell",
          name: "shell",
          cli: "",
          model: "",
          workdir: "/home/u/demo",
          status: "running",
          kind: "terminal",
          last_output_at: Math.floor(Date.now() / 1000) - 120,
        },
      ],
    });
  });
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Disconnected");
  await expect(columnCard(page, "smoke").locator(".card-stripe")).toHaveClass(/card-stripe-disconnected/);
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Disconnected");
  await expect(columnCard(page, "shell").locator(".card-stripe")).toHaveClass(/card-stripe-disconnected/);
});
}

test("fake host serves 7 sessions with working, quiet, error, and disconnected states", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html");
  await expect(page.locator(".desktop-column .session-card")).toHaveCount(7);
  await expect(columnCard(page, "alpha").locator(".card-label")).toHaveText("Working");
  await expect(columnCard(page, "beta").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "gamma").locator(".card-label")).toHaveText("Exited with code 2");
  await expect(columnCard(page, "smoke").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "shell").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "t-logs").locator(".card-label")).toHaveText("Quiet");
  await expect(columnCard(page, "t-watch").locator(".card-label")).toHaveText("Quiet");
  // Status label is sr-only; the name has its own line, then harness and age.
  await expect(columnCard(page, "alpha").locator(".card-label")).toHaveClass(/sr-only/);
  await expect(columnCard(page, "alpha").locator(".card-name")).toHaveAttribute(
    "title",
    "alpha-refactor-telemetry-pipeline",
  );
  await expect(columnCard(page, "alpha").locator(".card-meta")).toContainText("claude");
  await expect(columnCard(page, "shell").locator(".card-meta")).toContainText("shell");
  // ?conn=down shows disconnected across every session card.
  await page.goto("/fake.html?conn=down");
  await expect(page.locator(".desktop-column .session-card")).toHaveCount(7);
  await expect(columnCard(page, "alpha").locator(".card-label")).toHaveText("Disconnected");
  await expect(columnCard(page, "gamma").locator(".card-label")).toHaveText("Disconnected");
});

test("sync dot is hidden on desktop and failed updates show Could not update", async ({ page }) => {
  test.setTimeout(35_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html?board=on");
  const dot = page.locator(".graph-board-head .sync-dot").first();
  await expect(dot).toHaveCount(1);
  await expect(dot).toBeHidden();
  const status = page.locator('.graph-board-head .sync-dot + [role="status"]').first();
  await expect(status).toHaveText("");

  // Hold list replies and trigger an immediate refresh via visibilitychange
  // so GraphsSync times out after 15 s and flips to failed.
  await page.evaluate(() => {
    window.__fake.graphHold?.("list", true);
    let isHidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => isHidden });
    document.dispatchEvent(new Event("visibilitychange"));
    isHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(dot).toHaveClass(/is-failed/, { timeout: 20_000 });
  await expect(dot).toBeHidden();
  await expect(status).toBeVisible();
  await expect(status).toHaveText("Could not update");
});
