// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The WebGL renderer has no .xterm-rows text, so output is asserted through
// the fake host's recorded writes, never the DOM.
async function terminalText(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

/**
 * The way home depends on the frame: the phone session shows a back
 * arrow, while the computer layout hides it and the logo goes Overview.
 */
async function goHome(page: import("@playwright/test").Page): Promise<void> {
  if (await page.locator("#session-back").isVisible()) {
    await page.locator("#session-back").click();
  } else {
    await page.locator("#brand-home").click();
  }
}

/**
 * The box of `selector` once the session's own layout has stopped moving.
 * The terminal measures itself after its face loads — a row appears a moment
 * after attach — and everything below it follows. Waiting for the fit's row
 * height and two equal reads keeps an icon's before/after comparison about
 * the icon, never about that first fit.
 */
async function settledBox(
  page: import("@playwright/test").Page,
  selector: string,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  await expect(page.locator(".term-fit")).toHaveAttribute("data-row-height", /^\d+$/);
  let previous = "";
  let stable = 0;
  await expect
    .poll(async () => {
      const next = JSON.stringify(await page.locator(selector).boundingBox());
      stable = next === previous ? stable + 1 : 0;
      previous = next;
      return stable;
    })
    .toBeGreaterThanOrEqual(2);
  // The value three reads agreed on — not a fourth that a late shift races.
  return previous === ""
    ? null
    : (JSON.parse(previous) as { x: number; y: number; width: number; height: number } | null);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/fake.html");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  // A fine pointer hides the key bar by default; these specs tap the keys,
  // so pin it visible the way a touch device shows it.
  if (!(await page.locator("#keybar").isVisible())) {
    await page.locator("#term-keys").click();
  }
});

test("renders the terminal and the key bar at 360x640", async ({ page }) => {
  expect(await terminalText(page)).toContain("$ muse run");
  const keys = page.locator("#keybar .key");
  await expect(keys).toHaveCount(12);
  // Live output flows into the terminal.
  await page.evaluate(() => window.__fake.pushOut("live line\n"));
  await expect.poll(() => terminalText(page)).toContain("live line");
  // No horizontal page scroll outside the terminal pane.
  const overflow = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test("renders a character split across output frames whole", async ({ page }) => {
  // A braille spinner glyph (3 bytes) and an accented letter (2 bytes),
  // each cut inside its UTF-8 sequence: xterm keeps the state across the
  // writes, so the row shows the characters, never two replacement marks.
  await page.evaluate(() => {
    window.__fake.pushOutSplit("⠋", 1);
    window.__fake.pushOutSplit("é", 1);
  });
  await expect.poll(() => terminalText(page)).toContain("⠋é");
  const stream = await terminalText(page);
  expect(stream).not.toContain("\uFFFD");
  expect(stream.endsWith("⠋é")).toBe(true);
});

test("renders a legible 80-column session at 390x844", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The terminal opens only after the real face is loaded (or the 1.5 s
  // fallback fired), so this is the face the cell size was measured with.
  await expect
    .poll(() => page.evaluate(() => document.fonts.check('14px "JetBrains Mono"')))
    .toBe(true);
  // ...and it is the self-hosted face, not a family the browser made up.
  const faces = await page.evaluate(() =>
    Array.from(document.fonts).map((face) => ({
      family: face.family.replace(/"/g, ""),
      status: face.status,
    })),
  );
  expect(faces).toContainEqual({ family: "JetBrains Mono", status: "loaded" });
  // Always fitted: the terminal fits the pane by itself, so the rightmost
  // column reads with no manual step. Glyph legibility itself is the
  // sibling spec's font-size concern, not a scale floor.
  await expect
    .poll(() =>
      page.evaluate(() => {
        if (innerWidth !== 390) {
          return 99;
        }
        const pane = document.querySelector(".term-pane") as HTMLElement | null;
        const fit = document.querySelector(".term-fit") as HTMLElement | null;
        if (!pane || !fit) {
          return 99;
        }
        if (!(Number(fit.dataset.scale) > 0)) {
          return 99;
        }
        return pane.scrollWidth - pane.clientWidth;
      }),
    )
    .toBeLessThanOrEqual(1);
  const measured = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const fit = document.querySelector(".term-fit") as HTMLElement;
    const scaler = document.querySelector(".term-scale") as HTMLElement;
    const doc = document.scrollingElement ?? document.documentElement;
    const style = getComputedStyle(pane);
    const paneBox = pane.getBoundingClientRect();
    const scalerBox = scaler.getBoundingClientRect();
    return {
      fontOk: document.fonts.check('14px "JetBrains Mono"'),
      scale: Number(fit.dataset.scale),
      pageOverflow: doc.scrollWidth - doc.clientWidth,
      paneScroll: pane.scrollWidth - pane.clientWidth,
      scrollLeft: pane.scrollLeft,
      scalerLeft: scalerBox.left,
      scalerRight: scalerBox.right,
      contentLeft:
        paneBox.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      contentRight:
        paneBox.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      panePadding: parseFloat(style.paddingLeft),
    };
  });
  expect(measured.fontOk).toBe(true);
  expect(measured.scale).toBeGreaterThan(0);
  // The session fits inside its card with the line start at the left edge;
  // the page itself never scrolls sideways.
  expect(measured.paneScroll).toBeLessThanOrEqual(1);
  expect(measured.pageOverflow).toBeLessThanOrEqual(1);
  expect(measured.scrollLeft).toBeLessThanOrEqual(1);
  expect(measured.scalerLeft).toBeGreaterThanOrEqual(measured.contentLeft - 1);
  expect(measured.scalerRight).toBeLessThanOrEqual(measured.contentRight + 1);
  const shot = await page.screenshot({ path: testInfo.outputPath("session-390x844.png") });
  await testInfo.attach("session-390x844", { body: shot, contentType: "image/png" });
});

test("runs the terminal frameless edge to edge at 1280x900", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    const style = getComputedStyle(pane);
    return {
      top: parseFloat(style.paddingTop),
      left: parseFloat(style.paddingLeft),
      right: parseFloat(style.paddingRight),
      bottom: parseFloat(style.paddingBottom),
      radius: style.borderRadius,
    };
  });
  // The computer layout is a frameless desktop tool: the terminal reaches
  // the edges of its area with no inset (the phone card's 8 px padding
  // stays in styles.css for narrower or touch windows).
  expect(Math.max(frame.top, frame.left, frame.right, frame.bottom)).toBeLessThanOrEqual(1);
  expect(frame.radius).toBe("0px");
});

test("shows all twelve keys inside the viewport at 360x640", async ({ page }) => {
  const keys = page.locator("#keybar .key");
  await expect(keys).toHaveCount(12);
  // The keybar follows the terminal's first fit, which lands after its
  // face loads — measuring before that blames the placeholder height
  // (the 46dvh fallback) for keys the settled layout holds in view.
  await settledBox(page, "#keybar");
  const boxes = await keys.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    }),
  );
  // Two rows of six equal keys: Esc, Tab, Home, Up, End, Backspace; then
  // Shift, Ctrl, Left, Down, Right, Enter — every one a touch target in view.
  const row1Keys = await page
    .locator("#keybar .kc-row1 .key")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-key")));
  expect(row1Keys).toEqual(["esc", "tab", "home", "up", "end", "backspace"]);
  const row2Keys = await page
    .locator("#keybar .kc-row2 .key")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-key")));
  expect(row2Keys).toEqual(["shift", "ctrl", "left", "down", "right", "enter"]);
  const rows = await page.locator("#keybar > div").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    }),
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]!.bottom).toBeLessThanOrEqual(rows[1]!.top + 1);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.right).toBeLessThanOrEqual(360);
    expect(box.bottom).toBeLessThanOrEqual(640);
  }
});

test("dresses the page in the Canopy surface", async ({ page }) => {
  // The session view is full screen (no header): the surface dresses the
  // sessions home behind it.
  await page.locator("#session-back").click();
  await expect(page.locator("main.sessions")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-surface", "tui");
  // The honeycomb mounts lazily after the header paints.
  await expect.poll(() => page.locator(".topbar > #fondo canvas").count()).toBeGreaterThan(0);
  const look = await page.evaluate(() => {
    const host = document.getElementById("fondo");
    const bar = document.querySelector(".topbar");
    const hostBox = host?.getBoundingClientRect();
    const barBox = bar?.getBoundingClientRect();
    return {
      body: getComputedStyle(document.body).backgroundColor,
      view: document.body.dataset.view ?? null,
      fondo: {
        mounted: host?.querySelector("canvas") !== null,
        inHeader: host?.parentElement?.classList.contains("topbar") ?? false,
        position: host ? getComputedStyle(host).position : null,
        inside:
          hostBox !== undefined &&
          barBox !== undefined &&
          hostBox.top >= barBox.top - 1 &&
          hostBox.bottom <= barBox.bottom + 1,
      },
      fixedCanvases: [...document.querySelectorAll("canvas")].filter(
        (canvas) => getComputedStyle(canvas).position === "fixed",
      ).length,
    };
  });
  // #011d1c, the flat deep surface: the body carries no honeycomb.
  expect(look.body).toBe("rgb(1, 29, 28)");
  expect(look.view).toBe("sessions");
  // The honeycomb lives inside the sticky header band only.
  expect(look.fondo.mounted).toBe(true);
  expect(look.fondo.inHeader).toBe(true);
  expect(look.fondo.position).toBe("absolute");
  expect(look.fondo.inside).toBe(true);
  expect(look.fixedCanvases).toBe(0);
});

for (const viewport of [
  { label: "390x844", width: 390, height: 844 },
  { label: "1280x900", width: 1280, height: 900 },
] as const) {
  test(`stages the terminal on black with no teal call-to-action at ${viewport.label}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The terminal pane is the black stage: rgb(5, 5, 5).
    const pane = await page.evaluate(
      () => getComputedStyle(document.querySelector(".term-pane") as HTMLElement).backgroundColor,
    );
    expect(pane).toBe("rgb(5, 5, 5)");
    // No teal-filled button in the session view at rest: the terminal is
    // the input now, and only a pressed latch fills teal — rgb(63, 184, 176).
    const teal = await page.evaluate(() =>
      [...document.querySelectorAll("main.session-view button")]
        .filter((button) => getComputedStyle(button).backgroundColor === "rgb(63, 184, 176)")
        .map((button) => button.className),
    );
    expect(teal).toEqual([]);
    const shot = await page.screenshot({ path: testInfo.outputPath(`stage-${viewport.label}.png`) });
    await testInfo.attach(`stage-${viewport.label}`, { body: shot, contentType: "image/png" });
  });
}

for (const viewport of [
  { label: "360x640", width: 360, height: 640 },
  { label: "390x844", width: 390, height: 844 },
  { label: "1440x900", width: 1440, height: 900 },
] as const) {
  test(`links home from the header banner at ${viewport.label}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The session view carries no header; the menu's Home entry returns to
    // the sessions list, where the header banner lives. The computer
    // layout hides the phone menu, so its brand mark goes home instead.
    if (await page.locator("#session-menu").isVisible()) {
      await page.locator("#session-menu").click();
      await page.locator("#session-menu-home").click();
    } else {
      await page.locator("#brand-home").click();
    }
    await expect(page.locator("main.sessions")).toBeVisible();
    // The header banner: Canopy's 10-line SVG on a fixed grid (decorative)
    // paired with a visually hidden title and the lowercase "remote" tag
    // left-aligned beneath the art.
    const home = page.locator(".topbar #brand-home");
    await expect(home).toHaveAttribute("aria-label", "Canopy remote, home");
    const banner = home.locator("svg.look-banner-header.look-banner-header-canopy");
    await expect(banner).toHaveAttribute("aria-hidden", "true");
    await expect(home.locator(".look-banner-vh")).toHaveText("Canopy Remote");
    await expect(home.locator(".brand-remote-tag")).toHaveCount(0);
    await expect(home.locator(".look-banner-remote rect")).toHaveCount(44);
    await expect(home.locator(".look-banner-line")).toHaveCount(10);
    await expect(page.locator(".topbar a[href*='univerlab.org/canopy']")).toHaveCount(0);
    // About 87 px tall on the phone; on a computer the one-row
    // header wears it at 56 px.
    const art = await banner.boundingBox();
    expect(art).not.toBeNull();
    expect(Math.abs((art?.height ?? 0) - (viewport.width < 640 ? 87 : 56))).toBeLessThanOrEqual(6);
    // No body banner anywhere; the sessions start under the header.
    await expect(page.locator("main .look-banner")).toHaveCount(0);
    // The banner goes home to the sessions list.
    await home.click();
    await expect(page.locator("main.sessions")).toBeVisible();
    await expect(page.locator("main .look-banner")).toHaveCount(0);
    const fit = await page.evaluate(() => {
      const el = document.scrollingElement ?? document.documentElement;
      const bar = document.querySelector(".topbar") as HTMLElement;
      return {
        docOverflow: el.scrollWidth - el.clientWidth,
        barOverflow: bar.scrollWidth - bar.clientWidth,
      };
    });
    expect(fit.docOverflow).toBeLessThanOrEqual(0);
    expect(fit.barOverflow).toBeLessThanOrEqual(0);
    const shot = await page.screenshot({ path: testInfo.outputPath(`banner-${viewport.label}.png`) });
    await testInfo.attach(`banner-${viewport.label}`, { body: shot, contentType: "image/png" });
  });
}

test("puts the banner on its own row and keeps the login inside at 390x844", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The banner lives on the sessions home; leave the full-screen session.
  await page.locator("#session-back").click();
  await expect(page.locator("main.sessions")).toBeVisible();
  // The banner owns the header's first row (275 px on a phone), so a long
  // GitHub login wraps below it, keeping its right edge inside the bar
  // instead of being pushed out.
  const boxes = await page.evaluate(() => {
    const login = document.querySelector(".topbar .login") as HTMLElement;
    login.textContent = "a-very-long-github-username-1234567890";
    const bar = document.querySelector(".topbar") as HTMLElement;
    const banner = bar.querySelector(".look-banner-header") as HTMLElement;
    return {
      overflow: bar.scrollWidth - bar.clientWidth,
      barRight: Math.round(bar.getBoundingClientRect().right),
      loginRight: Math.round(login.getBoundingClientRect().right),
      bannerBottom: Math.round(banner.getBoundingClientRect().bottom),
      loginTop: Math.round(login.getBoundingClientRect().top),
      loginWidth: Math.round(login.getBoundingClientRect().width),
      rowWidth: Math.round(bar.clientWidth),
    };
  });
  expect(boxes.overflow).toBeLessThanOrEqual(0);
  expect(boxes.loginRight).toBeLessThanOrEqual(boxes.barRight);
  expect(boxes.loginTop).toBeGreaterThanOrEqual(boxes.bannerBottom);
  expect(boxes.loginWidth).toBeLessThanOrEqual(boxes.rowWidth);
});

test("stacks the banner over a centred chips row at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#session-back").click();
  await expect(page.locator("main.sessions")).toBeVisible();
  const layout = await page.evaluate(() => {
    const banner = document.querySelector(".topbar .look-banner-header") as HTMLElement;
    const bannerBox = banner.getBoundingClientRect();
    const chips = [...document.querySelectorAll(".topbar-inner > :not(#brand-home)")].map(
      (chip) => {
        const box = chip.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
      },
    );
    const el = document.scrollingElement ?? document.documentElement;
    return {
      view: window.innerWidth,
      bannerCenter: bannerBox.left + bannerBox.width / 2,
      bannerBottom: bannerBox.bottom,
      chips,
      overflow: el.scrollWidth - el.clientWidth,
    };
  });
  // Row 1: the banner sits on the viewport's centre line.
  expect(Math.abs(layout.bannerCenter - layout.view / 2)).toBeLessThanOrEqual(3);
  // Row 2: every chip starts below the banner, and each wrapped row is
  // centred; the page never scrolls sideways. Rows group by vertical
  // centre, not top: the 44 px targets ride taller than their neighbour
  // chips on the same flex line.
  expect(layout.chips.length).toBeGreaterThan(0);
  const rows = new Map<number, { left: number; right: number }>();
  for (const chip of layout.chips) {
    expect(chip.top).toBeGreaterThanOrEqual(layout.bannerBottom);
    expect(chip.left).toBeGreaterThanOrEqual(-1);
    expect(chip.right).toBeLessThanOrEqual(layout.view + 1);
    const key = Math.round((chip.top + chip.bottom) / 2);
    const row = rows.get(key) ?? { left: chip.left, right: chip.right };
    row.left = Math.min(row.left, chip.left);
    row.right = Math.max(row.right, chip.right);
    rows.set(key, row);
  }
  for (const row of rows.values()) {
    expect(Math.abs((row.left + row.right) / 2 - layout.view / 2)).toBeLessThanOrEqual(4);
  }
  expect(layout.overflow).toBeLessThanOrEqual(1);
});

test("keeps the banner and the chips on one header row at 1280x900", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await goHome(page);
  await expect(page.locator("main.sessions")).toBeVisible();
  const layout = await page.evaluate(() => {
    const brand = document.querySelector(".topbar #brand-home") as HTMLElement;
    const brandBox = brand.getBoundingClientRect();
    const host = document.querySelector(".topbar .host") as HTMLElement;
    const hostBox = host.getBoundingClientRect();
    const el = document.scrollingElement ?? document.documentElement;
    return {
      brandRight: brandBox.right,
      hostLeft: hostBox.left,
      overlap: Math.min(brandBox.bottom, hostBox.bottom) - Math.max(brandBox.top, hostBox.top),
      overflow: el.scrollWidth - el.clientWidth,
    };
  });
  // One row: the brand at the left, the controls at the right, sharing
  // the same band of the header; the page never scrolls sideways.
  expect(layout.hostLeft).toBeGreaterThanOrEqual(layout.brandRight);
  expect(layout.overlap).toBeGreaterThan(0);
  expect(layout.overflow).toBeLessThanOrEqual(1);
});

test("puts the composer textarea full width in the form", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-form")).toBeVisible();
  const measured = await page.evaluate(() => {
    const form = document.querySelector("#builder-form") as HTMLElement;
    const area = document.querySelector("#builder-text") as HTMLTextAreaElement;
    const style = getComputedStyle(form);
    const contentWidth =
      form.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { contentWidth, areaWidth: area.getBoundingClientRect().width };
  });
  expect(Math.abs(measured.areaWidth - measured.contentWidth)).toBeLessThanOrEqual(1);
  const shot = await page.screenshot({ path: testInfo.outputPath("builder-390x844.png") });
  await testInfo.attach("builder-390x844", { body: shot, contentType: "image/png" });
});

test("builder composer stacks its controls at 390x844", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-form")).toBeVisible();
  // One textarea, a raw toggle and one Send button: nothing else.
  await expect(page.locator("#builder-text")).toBeVisible();
  await expect(page.locator("#builder-raw")).toBeVisible();
  await expect(page.locator("#builder-send")).toBeVisible();
  await expect(page.locator("#builder-preset")).toHaveCount(0);
  await expect(page.locator(".builder-skill")).toHaveCount(0);
  await expect(page.locator("#builder-composed")).toHaveCount(0);
  // The textarea spans the form and the Send button stays inside the page.
  const measured = await page.evaluate(() => {
    const form = document.querySelector("#builder-form") as HTMLElement;
    const area = document.querySelector("#builder-text") as HTMLTextAreaElement;
    const send = document.querySelector("#builder-send") as HTMLButtonElement;
    const formStyle = getComputedStyle(form);
    const formContent =
      form.clientWidth - parseFloat(formStyle.paddingLeft) - parseFloat(formStyle.paddingRight);
    const areaBox = area.getBoundingClientRect();
    const sendBox = send.getBoundingClientRect();
    return {
      formContent,
      areaWidth: areaBox.width,
      stacked: areaBox.bottom <= sendBox.top,
      sendHeight: sendBox.height,
      sendLeft: sendBox.left,
      sendRight: sendBox.right,
    };
  });
  expect(Math.abs(measured.areaWidth - measured.formContent)).toBeLessThanOrEqual(1);
  expect(measured.stacked).toBe(true);
  expect(measured.sendHeight).toBeGreaterThanOrEqual(44);
  expect(measured.sendLeft).toBeGreaterThanOrEqual(0);
  expect(measured.sendRight).toBeLessThanOrEqual(390);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  const shot = await page.screenshot({ path: testInfo.outputPath("builder-composer-390x844.png") });
  await testInfo.attach("builder-composer-390x844", { body: shot, contentType: "image/png" });
});

test("lays the Raw checkbox beside its label in one 44 px row at 390x844", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-form")).toBeVisible();
  const measured = await page.evaluate(() => {
    const row = document.querySelector(".builder-raw") as HTMLLabelElement;
    const box = document.querySelector("#builder-raw") as HTMLInputElement;
    const area = document.querySelector("#builder-text") as HTMLTextAreaElement;
    const text = [...row.childNodes].find(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
    const range = document.createRange();
    range.selectNodeContents(text as Node);
    const words = range.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const boxBox = box.getBoundingClientRect();
    return {
      rowHeight: rowBox.height,
      rowLeft: rowBox.left,
      areaLeft: area.getBoundingClientRect().left,
      boxWidth: boxBox.width,
      boxLeft: boxBox.left,
      boxRight: boxBox.right,
      boxCenter: boxBox.top + boxBox.height / 2,
      wordsLeft: words.left,
      wordsCenter: words.top + words.height / 2,
      rowTop: rowBox.top,
      rowBottom: rowBox.bottom,
      text: (text?.textContent ?? "").trim(),
    };
  });
  expect(measured.text).toBe("Raw");
  // One left-aligned row: the row starts where the composer's fields start.
  expect(Math.abs(measured.rowLeft - measured.areaLeft)).toBeLessThanOrEqual(1);
  expect(measured.rowHeight).toBeGreaterThanOrEqual(44);
  // The box is a small square, not a full-width block, and sits left of its label
  // on the same line.
  expect(measured.boxWidth).toBeLessThanOrEqual(24);
  expect(measured.boxRight).toBeLessThanOrEqual(measured.wordsLeft);
  expect(Math.abs(measured.boxCenter - measured.wordsCenter)).toBeLessThanOrEqual(4);
  expect(measured.boxCenter).toBeGreaterThanOrEqual(measured.rowTop);
  expect(measured.boxCenter).toBeLessThanOrEqual(measured.rowBottom);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  const shot = await page.screenshot({ path: testInfo.outputPath("builder-raw-390x844.png") });
  await testInfo.attach("builder-raw-390x844", { body: shot, contentType: "image/png" });
});

test("terminal stays fitted after resize steps", async ({ page }) => {
  // Resizing re-grids the PTY instead of scaling, so the terminal always
  // fits the pane: no step overflows it.
  await page.locator("#term-zoom-out").click();
  await page.locator("#term-zoom-out").click();
  const pan = await page.evaluate(() => {
    const pane = document.querySelector(".term-pane") as HTMLElement;
    return {
      overflow: getComputedStyle(pane).overflowX,
      larger: pane.scrollWidth > pane.clientWidth,
    };
  });
  expect(pan.larger).toBe(false);
  expect(["auto", "scroll"]).toContain(pan.overflow);
});

test("the Keys switch hides the bar and remembers the choice across reload", async ({ page }) => {
  const bar = page.locator("#keybar");
  const toggle = page.locator("#term-keys");
  // The beforeEach pinned the bar visible.
  await expect(bar).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(bar).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // Only the key bar goes: resize and builder stay.
  await expect(page.locator("#term-zoom-in")).toBeVisible();
  await expect(page.locator("#term-builder")).toBeVisible();
  // The choice survives a reload.
  await page.reload();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-keys")).toBeVisible();
  await expect(page.locator("#keybar")).toBeHidden();
  await expect(page.locator("#term-keys")).toHaveAttribute("aria-pressed", "false");
});

for (const viewport of [
  { label: "390x844", width: 390, height: 844 },
  { label: "1280x900", width: 1280, height: 900 },
] as const) {
  test(`morphs the session's icons at ${viewport.label}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    // The hamburger wears the menu icon beside the session title; the
    // computer layout hides the phone menu, so its ellipsis does instead.
    if (viewport.width >= 1024) {
      await expect(page.locator("#bar-menu svg.icon")).toBeVisible();
    } else {
      await expect(page.locator("#session-menu svg.icon")).toBeVisible();
    }
    // The Builder button wears the blocks icon beside its label.
    await expect(page.locator("#term-builder svg.icon")).toBeVisible();
    await expect(page.locator("#term-builder")).toContainText("Builder");

    // The Ctrl latch: a filled teal button, with no circle or dot icon.
    // Phone chrome only: the computer layout hides the key bar by design.
    if (viewport.width < 1024) {
      const ctrl = page.locator('#keybar .key[data-key="ctrl"]');
      await expect(page.locator("#keybar .latch-icon")).toHaveCount(0);
      await expect(page.locator('#keybar [data-icon="circle"], #keybar [data-icon="circleDot"]')).toHaveCount(0);
      await expect(ctrl).toHaveAttribute("aria-pressed", "false");
      await ctrl.click();
      await expect(ctrl).toHaveAttribute("aria-pressed", "true");
      const pressedFill = await ctrl.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(pressedFill).not.toBe("rgba(0, 0, 0, 0)");
      const latchShot = await page.screenshot({ path: testInfo.outputPath(`latch-fill-${viewport.label}.png`) });
      await testInfo.attach(`latch-fill-${viewport.label}`, { body: latchShot, contentType: "image/png" });
    }
  });

  test(`connects, kills and lists sessions with their icons at ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // The session view carries the menu beside its title; the computer
    // layout hides the phone menu, so its ellipsis does instead.
    if (viewport.width >= 1024) {
      await expect(page.locator("#bar-menu svg.icon")).toBeVisible();
    } else {
      await expect(page.locator("#session-menu svg.icon")).toBeVisible();
    }
    // The host pushes a fourth shelf file 2 s after attach and the list
    // repaints around it, recreating New mid-click; wait it out first, in
    // the session where both layouts show the same count.
    await expect(page.locator("#pane-files-badge")).toHaveText("1");
    await goHome(page);
    // Back home, the header says the link is up.
    await expect(page.locator("#conn-icon")).toHaveAttribute("data-icon", "wifi");
    // Only the phone's home has the tab switch with its own count.
    if (viewport.width < 1024) {
      await expect(page.locator("#home-files-badge")).toHaveText("1");
    }
    // The session row says what it is, and New wears its plus.
    await expect(page.locator('[data-session="smoke"] .session-kind')).toHaveAttribute("data-kind", "bot");
    if (viewport.width >= 1024) {
      // Computer layout: New lives in the side column, preset per kind.
      await expect(page.locator('.desktop-column [data-new="terminal"] svg.icon')).toBeVisible();
      await page.locator('.desktop-column [data-new="terminal"]').click();
    } else {
      await expect(page.locator("#session-new svg.icon")).toBeVisible();
      // A terminal spawned from the dialog is a square terminal.
      await page.locator("#session-new").click();
      await page.locator("#new-kind-terminal").check();
    }
    await page.locator("#new-directory").fill("/tmp");
    await page.locator("#new-create").click();
    await expect(page.locator("main.session-view")).toBeVisible();
    await goHome(page);
    const spawned = page.locator('[data-session="spawned-1"] .session-kind');
    await expect(spawned).toHaveAttribute("data-kind", "squareTerminal");
  });
}

test("sends key bar bytes as input", async ({ page }) => {
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator('#keybar .key[data-key="tab"]').click();
  await page.locator('#keybar .key[data-key="up"]').click();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "CQ==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "G1tB" });
});

test("latches Ctrl so the keyboard's c sends 0x03", async ({ page }) => {
  await page.evaluate(() => window.__fake.clearSent());
  const ctrl = page.locator('#keybar .key[data-key="ctrl"]');
  await ctrl.click();
  await expect(ctrl).toHaveAttribute("aria-pressed", "true");
  // Focus xterm's hidden textarea and type: the latch turns c into 0x03.
  await page.locator(".xterm-helper-textarea").press("c");
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "Aw==" });
  await expect(ctrl).toHaveAttribute("aria-pressed", "false");
});

test("spawns a terminal from the New dialog", async ({ page }) => {
  await page.locator("#session-back").click();
  // Same 2 s shelf push as the icons test: the repaint recreates New.
  await expect(page.locator("#home-files-badge")).toHaveText("1");
  await page.locator("#session-new").click();
  await expect(page.locator("#new-form")).toBeVisible();
  await page.locator("#new-kind-terminal").check();
  await expect(page.locator("#new-cli")).toBeHidden();
  await page.locator("#new-directory").fill("/tmp");
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#new-create").click();
  const sent = await page.evaluate(() => window.__fake.sent());
  const spawn = (sent as Record<string, unknown>[]).find((frame) => frame.t === "spawn");
  expect(spawn).toMatchObject({ t: "spawn", kind: "terminal", workdir: "/tmp" });
  expect(spawn).not.toHaveProperty("cli");
  expect(spawn).not.toHaveProperty("prompt");
  expect(spawn).not.toHaveProperty("yolo");
  // The fake host answers spawned and the shell opens the session.
  await expect(page.locator("main.session-view > .flash-ok")).toHaveText("Session started");
  // The confirmation's check is an icon beside the words.
  await expect(page.locator("main.session-view > .flash-ok svg.icon")).toBeVisible();
});

test("typing in the terminal reaches the host as input bytes", async ({ page }) => {
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator(".xterm-helper-textarea").press("l");
  await page.locator(".xterm-helper-textarea").press("s");
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "bA==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "cw==" });
});

test("tapping the terminal pane focuses xterm", async ({ page }) => {
  // The attach focuses xterm on this fine-pointer browser; blur first so
  // the tap below proves the pane focuses it, not the attach.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await expect(page.locator(".xterm-helper-textarea")).not.toBeFocused();
  // The pane's own padding, not the terminal: (4, 4) sits inside the 8 px
  // inset, off the fitted terminal.
  await page.locator("#term-pane").click({ position: { x: 4, y: 4 } });
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
});

test("gives the terminal pane the freed height at 360x640", async ({ page }) => {
  // The default viewport is already 360x640; the beforeEach pinned the
  // key bar visible the way a touch device shows it.
  await settledBox(page, "#keybar");
  const layout = await page.evaluate(() => {
    const pane = document.querySelector("#term-pane") as HTMLElement;
    const paneBox = pane.getBoundingClientRect();
    const style = getComputedStyle(pane);
    const keybar = document.querySelector("#keybar") as HTMLElement;
    return {
      paneHeight: paneBox.height,
      visualHeight: Number(pane.style.getPropertyValue("--term-visual-h").replace("px", "")),
      chrome:
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom) +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth),
      keyBottoms: [...document.querySelectorAll("#keybar .key")].map(
        (key) => key.getBoundingClientRect().bottom,
      ),
      keybarBottom: keybar.getBoundingClientRect().bottom,
      textareas: document.querySelectorAll("main.session-view textarea").length,
      helperTextareas: document.querySelectorAll(".xterm-helper-textarea").length,
    };
  });
  // The pane stands taller than the fitted terminal it holds: the floor
  // engaged, so the terminal took the freed height.
  expect(layout.visualHeight).toBeGreaterThan(0);
  expect(layout.paneHeight - layout.chrome).toBeGreaterThan(layout.visualHeight);
  // ...while every key and the whole keybar stay inside the viewport.
  expect(layout.keyBottoms).toHaveLength(12);
  for (const bottom of layout.keyBottoms) {
    expect(bottom).toBeLessThanOrEqual(640);
  }
  expect(layout.keybarBottom).toBeLessThanOrEqual(640);
  // The one text input in the view is xterm's hidden helper textarea: the
  // quick input above the keybar is gone.
  expect(layout.textareas).toBe(1);
  expect(layout.helperTextareas).toBe(1);
});

test("builder sends the draft and closes on ok", async ({ page }) => {
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-form")).toBeVisible();
  await page.locator("#builder-text").fill("ship it");
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#builder-send").click();
  await expect(page.locator("#builder-choice")).toBeVisible();
  await page.locator("#builder-send-now").click();
  const sent = await page.evaluate(() => window.__fake.sent());
  const prompt = (sent as Record<string, unknown>[]).find((frame) => frame.t === "prompt");
  expect(prompt).toMatchObject({ t: "prompt", id: "smoke" });
  // The draft form, never the removed text form.
  expect(prompt).not.toHaveProperty("text");
  const draft = prompt?.draft as { sections: { title: string; content: string }[] };
  expect(draft.sections).toHaveLength(1);
  expect(draft.sections[0]?.content).toBe("ship it");
  await expect(page.locator("#builder-form")).toHaveCount(0);
});

test("builder keeps the draft and shows the error", async ({ page }) => {
  await page.evaluate(() => window.__fake.failNextPrompt("delivery_failed", "host is gone"));
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-form")).toBeVisible();
  await page.locator("#builder-text").fill("ship it");
  await page.locator("#builder-send").click();
  await page.locator("#builder-send-now").click();
  await expect(page.locator("#builder-error")).toHaveText("host is gone");
  await expect(page.locator("#builder-text")).toHaveValue("ship it");
});

// --- The session shelf (hello.features "shelf") -------------------------

async function horizontalOverflow(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
}

async function gridColumns(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(() => {
    const grid = document.querySelector(".shelf-grid") as Element | null;
    if (!grid) {
      return 0;
    }
    return getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
  });
}

test("shelf badge, page and viewer at 390x844", async ({ page }, testInfo) => {
  const badge = page.locator("#pane-files-badge");
  // Nothing is unseen until the host pushes a file two seconds after attach.
  await expect(badge).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("1");
  const pushedShot = await page.screenshot({
    path: testInfo.outputPath("shelf-badge-390x844.png"),
  });
  await testInfo.attach("shelf-badge-390x844", { body: pushedShot, contentType: "image/png" });

  await page.locator("#pane-tab-files").click();
  await expect(page.locator("#files-pane .shelf-cell")).toHaveCount(5);
  // The shelf was looked at, so the badge clears as the page shows.
  await expect(badge).toBeHidden();
  // Two columns on a phone.
  expect(await gridColumns(page)).toBe(2);
  const sheetShot = await page.screenshot({
    path: testInfo.outputPath("shelf-sheet-390x844.png"),
  });
  await testInfo.attach("shelf-sheet-390x844", { body: sheetShot, contentType: "image/png" });
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

  // The SVG is a file like any other: fetched once, shown through an img.
  const svg = page.locator('#files-pane .shelf-cell[title="layout.svg"] img');
  await expect(svg).toBeVisible();
  await expect
    .poll(() => svg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  expect(await svg.getAttribute("src")).toMatch(/^blob:/);
  // Never inlined, never in a frame.
  expect(await page.locator(".sheet object, .sheet iframe, .sheet embed").count()).toBe(0);

  // The viewer opens on a tap and closes on Esc, leaving the page up.
  await page.locator('#files-pane .shelf-cell[title="layout.svg"]').click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
  await expect(page.locator("#shelf-viewer-img")).toBeVisible();
  await expect(page.locator("#shelf-delete svg")).toBeVisible();
  await expect(page.locator("#shelf-count")).toHaveText("3 / 5");
  const viewerShot = await page.screenshot({
    path: testInfo.outputPath("shelf-viewer-390x844.png"),
  });
  await testInfo.attach("shelf-viewer-390x844", { body: viewerShot, contentType: "image/png" });
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("#shelf-viewer")).toBeHidden();
  await expect(page.locator("#files-pane .shelf-cell")).toHaveCount(5);
});

test("shelf grid, arrow steps and list counts at 1280x900", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // The computer layout hides the phone badge with its chrome: the bar's
  // own Files tab shows instead, while the badge keeps its count unshown.
  await expect(page.locator("#bar-tab-files")).toBeVisible();
  await expect(page.locator("#pane-files-badge")).toHaveText("1");

  await page.locator("#bar-tab-files").click();
  await expect(page.locator("#side-panel .shelf-cell")).toHaveCount(5);
  // The computer layout flattens the panel into single-column rows;
  // the four-column mosaic lives only on the phone Files sheet.
  expect(await gridColumns(page)).toBe(1);
  await expect(page.locator('#side-panel .shelf-cell[title="gradient.png"] img')).toBeVisible();
  await expect(page.locator('#side-panel .shelf-cell[title="layout.svg"] img')).toBeVisible();
  await expect(page.locator("#side-panel button.shelf-del svg").first()).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

  // The viewer steps with the arrow keys and downloads the blob URL.
  await page.locator("#side-panel .shelf-cell").first().click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
  await expect(page.locator("#shelf-count")).toHaveText("1 / 5");
  await expect(page.locator("#shelf-download")).toHaveAttribute("href", /^blob:/);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#shelf-count")).toHaveText("2 / 5");
  const viewerShot = await page.screenshot({
    path: testInfo.outputPath("shelf-viewer-1280x900.png"),
  });
  await testInfo.attach("shelf-viewer-1280x900", { body: viewerShot, contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(page.locator("#shelf-viewer")).toBeHidden();

  // The home carries a Files entry and no Shelf row: the side column
  // owns navigation on the computer layout, the tab switch on the phone.
  await goHome(page);
  await expect(page.locator("#host-shelf-row")).toHaveCount(0);
  await expect(page.locator('[data-column="files"]')).toBeVisible();
  await expect(page.locator(".session-files-count")).toHaveCount(0);
  const listShot = await page.screenshot({
    path: testInfo.outputPath("shelf-list-1280x900.png"),
  });
  await testInfo.attach("shelf-list-1280x900", { body: listShot, contentType: "image/png" });
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);

  // The Files entry opens the union page: the host file beside the
  // session's — and never the terminal's.
  await page.locator('[data-column="files"]').click();
  await expect(page.locator(".shelf-page")).toBeVisible();
  await expect(page.locator(".shelf-cell")).toHaveCount(5);
  await expect(page.locator('.shelf-cell[title="host-mark.png"] img')).toBeVisible();
  await expect(page.locator('.shelf-cell[title="terminal-note.txt"]')).toHaveCount(0);
  // The viewer carries the same from · age line as the grid cell.
  await page.locator('.shelf-cell[title="layout.svg"]').click();
  await expect(page.locator("#shelf-viewer")).toBeVisible();
  await expect(page.locator("#shelf-meta")).toContainText("muse · ");
  await page.keyboard.press("Escape");
  await expect(page.locator("#shelf-viewer")).toBeHidden();
});
