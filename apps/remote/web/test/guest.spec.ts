// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The guest app against the fake host (?screen=guest): the grant the hub
// would enforce, played by fixtures — the list carries the granted subset,
// any other attach is forbidden, and the untrusted guest gets nothing.
// Inside a granted session the guest drives the owner's own terminal and
// key bar over the one shared stream.

async function guestOpen(page: import("@playwright/test").Page, id: string): Promise<void> {
  await page.evaluate((sessionId: string) => {
    const open = window.__fake.guestOpen;
    if (!open) {
      throw new Error("guest-only hook missing outside ?screen=guest");
    }
    open(sessionId);
  }, id);
}

async function terminalText(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => window.__fake.terminalText());
}

test("a trusted guest sees the granted session only", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  // The owner holds secret too; the grant does not cover it.
  await expect(page.locator('[data-session="secret"]')).toHaveCount(0);
  await expect(page.locator("#session-new")).toHaveCount(0);
});

test("a guest on a computer keeps the phone layout", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  // The guest never loads the computer chunk, so even a wide window keeps
  // the phone layout: the back arrow stays, and there is no side rail.
  await expect(page.locator("#session-back")).toBeVisible();
  await expect(page.locator("main.session-view .rail")).toHaveCount(0);
  await expect(page.locator("main.session-view .desktop-tools")).toHaveCount(0);
  await expect(page.locator("main.session-view .term-controls")).toBeVisible();
  await page.locator("#session-back").click();
  await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
});

test("a guest joins a granted session with the owner's terminal", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  await expect(page.locator("#keybar .key")).toHaveCount(12);
  // The terminal is the only text input: xterm's hidden textarea stands
  // alone in the view.
  await expect(page.locator("main.session-view textarea")).toHaveCount(1);
  await expect(page.locator(".xterm-helper-textarea")).toHaveCount(1);
  // The grant's boundary in the UI: the builder, but no files, no new
  // session, and no attach surfaces of either source.
  await expect(page.locator("#term-builder")).toBeVisible();
  await expect(page.locator("#session-files")).toHaveCount(0);
  await expect(page.locator("#term-attach")).toHaveCount(0);
  await expect(page.locator("#term-attach-shelf")).toHaveCount(0);
  await expect(page.locator("#guest-exit")).toBeHidden();
});

test("a guest types and the shared stream answers, like the owner's", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await page.evaluate(() => window.__fake.clearSent());
  // The key bar follows the remembered choice: open it for the Enter key.
  await page.locator("#term-keys").click();
  await expect(page.locator("#keybar")).toBeVisible();
  await page.locator(".xterm-helper-textarea").press("l");
  await page.locator(".xterm-helper-textarea").press("s");
  await page.locator('#keybar .key[data-key="enter"]').click();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "bA==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "cw==" });
  expect(sent).toContainEqual({ t: "input", id: "smoke", data: "DQ==" });
  // Whatever the host prints lands on the guest's terminal too: no
  // locking, one stream for the owner and every guest on the session.
  await page.evaluate(() => window.__fake.pushOut("live line\r\n"));
  await expect.poll(() => terminalText(page)).toContain("live line");
});

test("joining outside the grant fails closed with unauthorized", async ({ page }) => {
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await guestOpen(page, "secret");
  await expect(page.locator("#guest-notice")).toContainText("not shared with you");
  // Back on the list, whose rows are untouched.
  await expect(page.locator(".sessions-head h2")).toHaveText("Shared sessions");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual(expect.objectContaining({ t: "attach", id: "secret" }));
  expect(sent).toContainEqual(expect.objectContaining({ t: "detach", id: "secret" }));
});

test("an untrusted guest sees nothing and cannot join", async ({ page }) => {
  await page.goto("/fake.html?screen=guest&grant=none");
  await expect(page.locator("p.empty")).toHaveText("No sessions shared with you.");
  await guestOpen(page, "smoke");
  await expect(page.locator("#guest-notice")).toContainText("not shared with you");
  await expect(page.locator("[data-session]")).toHaveCount(0);
});

test("screenshots the guest list next to the owner list", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/fake.html?screen=guest");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("guest-list.png") });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("owner-list.png") });
});

test("screenshots a guest inside a granted session", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
  await page.screenshot({ path: testInfo.outputPath("guest-session.png") });
});

// A guest link without #invite= (or a code the relay refused) lands on
// the invite form: one labelled field tied to its hint and its error,
// checked against the code format, sent in the canonical form.
const TEST_SECRET = "K7Q3HM9P2XACDEFGHJKMNPQRST";
const TEST_DOTTED = `CNR-7K3Q-HM9P-2XAB-CDEF.${TEST_SECRET}`;

test("a guest without a code types it into the invite form", async ({ page }) => {
  await page.goto("/fake.html?screen=guest&invite=ask");
  const field = page.getByLabel("Invite code");
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute("aria-describedby", "guest-invite-hint guest-invite-error");
  // Not a code: the error shows, the field is marked invalid and keeps focus.
  await field.fill("CNR-7K3Q");
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page.locator("#guest-invite-error")).toContainText("not an invite code");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([]);
  // Bare door without a secret: asks for a new invite instead of admitting.
  await field.fill("CNR-7K3Q-HM9P-2XAB-CDEF");
  await field.press("Enter");
  await expect(page.locator("#guest-invite-notice")).toContainText("new invite");
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([]);
  // Lowercase with spaces is fine: the host's canonical dotted form is sent.
  await page.getByLabel("Invite code").fill(`7k3q hm9p 2xab cdef.${TEST_SECRET.toLowerCase()}`);
  await page.getByLabel("Invite code").press("Enter");
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  expect(await page.evaluate(() => window.__fake.guestInvites?.() ?? [])).toEqual([TEST_DOTTED]);
});

test("a refused invite asks again with the reason, never the pairing message", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/fake.html?screen=guest&invite=refuse");
  await page.getByLabel("Invite code").fill(TEST_DOTTED);
  await page.getByRole("button", { name: "Join" }).click();
  const notice = page.locator("#guest-invite-notice");
  await expect(notice).toContainText("did not accept this invite code");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(page.locator("body")).not.toContainText("no longer paired");
  // Prefilled, so a retry with a fresh code is one edit away.
  await expect(page.getByLabel("Invite code")).toHaveValue(TEST_DOTTED);
  const overflow = await page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return doc.scrollWidth - doc.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
  const join = await page.getByRole("button", { name: "Join" }).boundingBox();
  expect(join?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath("guest-invite-refused.png") });
  await page.getByLabel("Invite code").fill("CNR-1111-0000-1111-0000.MMMMMMMMMMMMMMMMMMMMMMMMMM");
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
});

// The guest holds the owner's control row: smaller text, larger text,
// Keys, Builder, Copy, Paste and Fullscreen, in the owner's order, plus
// the floating button to the latest output.
async function openSmokeSession(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/fake.html?screen=guest");
  await page.locator('[data-session="smoke"]').click();
  await expect(page.locator("#term-pane .xterm-screen")).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain("hello from the host");
}

async function controlOrder(page: import("@playwright/test").Page): Promise<string[]> {
  // The guest keeps the phone layout on every window: the bottom row
  // holds the controls, never the session bar's topbar tools.
  return page
    .locator(".term-controls button:not([hidden])")
    .evaluateAll((els) => els.map((el) => el.id));
}

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

test("a guest holds the owner's control row in the owner's order", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSmokeSession(page);
  const fullscreen = await page.evaluate(() => document.fullscreenEnabled === true);
  expect(await controlOrder(page)).toEqual([
    "term-zoom-out",
    "term-zoom-in",
    "term-keys",
    "term-builder",
    "term-copy",
    "term-paste",
    ...(fullscreen ? ["term-fullscreen"] : []),
  ]);
  await expect(page.locator("#term-zoom-out")).toHaveAttribute("aria-label", "Show smaller text");
  await expect(page.locator("#term-zoom-in")).toHaveAttribute("aria-label", "Show larger text");
  await expect(page.locator("#term-keys span")).toHaveText("Keys");
  await expect(page.locator("#term-builder span")).toHaveText("Builder");
  await expect(page.locator("#term-latest")).toHaveCount(1);
});

test("a guest zooms only its own text and never sends a size", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSmokeSession(page);
  const faceSize = (): Promise<number> =>
    page.evaluate(
      () =>
        (document.querySelector(".term-host") as unknown as { __xterm?: { options: { fontSize: number } } })
          .__xterm?.options.fontSize ?? 0,
    );
  // The first open fits the host's 80 columns: at or below 16 px.
  const first = await faceSize();
  expect(first).toBeGreaterThanOrEqual(8);
  expect(first).toBeLessThanOrEqual(16);
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#term-zoom-in").click();
  await page.locator("#term-zoom-in").click();
  await expect(
    page.evaluate(() => localStorage.getItem("canopy.remote.term.guestFont")),
  ).resolves.toBe(String(first + 2));
  expect(await faceSize()).toBe(first + 2);
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent.filter((frame) => (frame as { t?: string }).t === "resize")).toEqual([]);
  // Typing still reaches the session after zooming.
  await page.locator(".xterm-helper-textarea").press("a");
  expect(await page.evaluate(() => window.__fake.sent())).toContainEqual({
    t: "input",
    id: "smoke",
    data: b64("a"),
  });
});

test("a guest sends from the builder with or without Enter", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSmokeSession(page);
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-text")).toBeVisible();
  // No catalogue, files, skills, schedule or quick prompts on a guest form.
  await expect(page.locator("#builder-schedule")).toHaveCount(0);
  await expect(page.locator("#builder-mic")).toHaveCount(0);
  await expect(page.locator("#builder-error")).toHaveText("");
  await page.locator("#builder-text").fill("hello guest");
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#builder-send").click();
  await expect(page.locator("#builder-text")).toHaveCount(0);
  expect(await page.evaluate(() => window.__fake.sent())).toContainEqual({
    t: "input",
    id: "smoke",
    data: b64("hello guest"),
  });
  // Raw sends the single line with the Enter that runs it.
  await page.locator("#term-builder").click();
  await page.locator("#builder-text").fill("ls");
  await page.locator("#builder-raw").check();
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#builder-send").click();
  expect(await page.evaluate(() => window.__fake.sent())).toContainEqual({
    t: "input",
    id: "smoke",
    data: b64("ls\r"),
  });
});

test("a guest drag-selects, copies, and keeps Ctrl+C honest under mouse mode", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSmokeSession(page);
  // Ctrl+C with no selection is the interrupt, as today.
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator(".xterm-helper-textarea").press("Control+c");
  expect(await page.evaluate(() => window.__fake.sent())).toContainEqual({
    t: "input",
    id: "smoke",
    data: b64("\u0003"),
  });
  // The program on screen receives the mouse: it enables mouse reporting,
  // so a native drag would report instead of selecting.
  // The drag below locates this line through the buffer.
  await page.evaluate(() => window.__fake.pushOut("hello world"));
  await expect.poll(() => terminalText(page)).toContain("hello world");
  await page.evaluate(() => window.__fake.pushOut("\u001b[?1000h"));
  // xterm parses output asynchronously: the drag and the click below only
  // mean anything once the mode is bound (the enable-mouse-events class).
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector(".xterm")?.classList.contains("enable-mouse-events") ?? false,
      ),
    )
    .toBe(true);
  // The row holding the pushed line, located through the buffer and
  // measured off the same boxes the guest selection maps through.
  const point = await page.evaluate(() => {
    const screen = document.querySelector(".xterm-screen");
    const host = document.querySelector(".term-host");
    const fit = document.querySelector(".term-fit");
    if (
      !(screen instanceof HTMLElement) ||
      !(host instanceof HTMLElement) ||
      !(fit instanceof HTMLElement)
    ) {
      return null;
    }
    const term = (
      host as unknown as {
        __xterm?: {
          buffer: { active: { viewportY: number; length: number; getLine: (y: number) => { translateToString: (t: boolean) => string } | undefined } };
        };
      }
    ).__xterm;
    if (!term) {
      return null;
    }
    const cellH = Number(fit.dataset.rowHeight) * Number(fit.dataset.scale);
    if (!(cellH > 0)) {
      return null;
    }
    const active = term.buffer.active;
    let row = -1;
    for (let y = 0; y < active.length; y += 1) {
      if ((active.getLine(y)?.translateToString(true) ?? "").includes("hello world")) {
        row = y;
        break;
      }
    }
    if (row < 0) {
      return null;
    }
    const srect = screen.getBoundingClientRect();
    return { x: srect.left + 4, y: srect.top + (row - active.viewportY + 0.5) * cellH };
  });
  if (!point) {
    throw new Error("no measurable terminal cell");
  }
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 220, point.y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#term-copy-float")).toBeVisible();
  await page.evaluate(() => window.__fake.clearSent());
  // Ctrl+C with a selection copies it and sends nothing.
  await page.locator(".xterm-helper-textarea").press("Control+c");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe("hello world");
  expect(await page.evaluate(() => window.__fake.sent())).toEqual([]);
  // A click still reaches the program as a mouse report.
  await page.mouse.click(point.x + 250, point.y);
  await expect
    .poll(() => page.evaluate(() => window.__fake.sent()) as Promise<unknown[]>)
    .not.toEqual([]);
});

test("a read-only guest keeps zoom, copy and latest, hiding keys, builder and paste", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSmokeSession(page);
  await expect(page.locator("#term-keys")).toBeVisible();
  await expect(page.locator("#term-builder")).toBeVisible();
  await expect(page.locator("#term-paste")).toBeVisible();
  // The hub answers a refusal naming the live session: watch-only from
  // here on.
  await page.evaluate(() =>
    window.__fake.notifyBad({ t: "error", code: "forbidden", id: "smoke" }),
  );
  for (const id of ["#term-keys", "#term-builder", "#term-paste", "#keybar"]) {
    await expect(page.locator(id)).toBeHidden();
  }
  for (const id of ["#term-zoom-in", "#term-zoom-out", "#term-copy"]) {
    await expect(page.locator(id)).toBeVisible();
  }
  await expect(page.locator("#term-latest")).toHaveCount(1);
  // Read-only viewing copies too: the sheet opens over the buffer text.
  await page.locator("#term-copy").click();
  await expect(page.locator("#term-copy-text")).toBeVisible();
});

test("a phone guest fits the control row with no page scroll", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openSmokeSession(page);
  const order = await controlOrder(page);
  expect(order.slice(0, 6)).toEqual([
    "term-zoom-out",
    "term-zoom-in",
    "term-keys",
    "term-builder",
    "term-copy",
    "term-paste",
  ]);
  // Every control keeps its 44 px touch target.
  for (const id of order) {
    const box = await page.locator(`#${id}`).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
  }
  // The row itself never scrolls sideways, and neither does the page: a
  // wide terminal pans inside the pane instead.
  const rowOverflow = await page.evaluate(() => {
    const el = document.querySelector(".term-controls");
    return el ? el.scrollWidth - el.clientWidth : 0;
  });
  expect(rowOverflow).toBeLessThanOrEqual(1);
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);
  // Zooming works one-handed, and the builder opens the multi-line box.
  await page.locator("#term-zoom-in").click();
  expect(await page.evaluate(() => localStorage.getItem("canopy.remote.term.guestFont"))).not.toBeNull();
  await page.locator("#term-builder").click();
  await expect(page.locator("#builder-text")).toBeVisible();
});
