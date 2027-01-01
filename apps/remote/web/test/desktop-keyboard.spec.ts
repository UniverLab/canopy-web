// SPDX-License-Identifier: Apache-2.0
// The computer layout's keyboard at 1280 px: the TUI's shortcuts and list
// navigation against the fake host. Global keys (F1, F2, F10, Ctrl+N,
// Alt+N, Ctrl+B, Ctrl+F, F5, Shift+arrows, Ctrl+plus/minus, F4), the list
// keys outside terminals and fields (j/k/arrows, Enter, n, r/p/c, d,
// Escape), the visible focus ring, and the bytes the terminal still sends
// for the keys the page leaves alone.
import { expect, test, type Page } from "@playwright/test";

const WIDTH = 1280;
const HEIGHT = 800;

async function openHome(page: Page): Promise<void> {
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.goto("/fake.html");
  await expect(page.locator('.desktop-column [data-rail-session="smoke"]')).toBeVisible();
}

async function openSession(page: Page): Promise<void> {
  await openHome(page);
  await page.locator('.desktop-column [data-rail-session="smoke"]').click();
  await expect(page.locator("main.session-view")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__fake.terminalText()))
    .toContain("hello from the host");
}

/** Every input frame the host received, decoded to bytes. */
async function inputBytes(page: Page): Promise<number[][]> {
  return page.evaluate(() =>
    window.__fake
      .sent()
      .filter((frame) => (frame as { t?: string }).t === "input")
      .map((frame) => {
        const bin = atob((frame as { data: string }).data);
        return Array.from(bin, (ch) => ch.charCodeAt(0));
      }),
  );
}

async function blurActive(page: Page): Promise<void> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

async function selectedKey(page: Page): Promise<string | null> {
  return page.evaluate(
    (): string | null =>
      document.querySelector("[data-selected]")?.getAttribute("data-listix") ?? null,
  );
}

/** Step through the lists until one item's data-listix starts with prefix. */
async function selectPrefix(page: Page, prefix: string): Promise<string> {
  for (let step = 0; step < 15; step += 1) {
    await page.keyboard.press("j");
    const key = await selectedKey(page);
    if (key !== null && key.startsWith(prefix)) {
      return key;
    }
  }
  throw new Error(`no selected item with prefix ${prefix}`);
}

function acceptDialogs(page: Page): string[] {
  const messages: string[] = [];
  page.on("dialog", (dialog) => {
    messages.push(dialog.message());
    void dialog.accept();
  });
  return messages;
}

test("F1 opens Settings with the working New key", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("F1");
  await expect(page.locator("#settings-view")).toBeVisible();
  const keyboard = page.locator("#settings-keyboard");
  await expect(keyboard).toBeVisible();
  // A normal tab cannot deliver Ctrl+N, so the list shows the key that
  // works here: Alt+N. Anchored: the F1 row must not match the F10 row.
  await expect(keyboard.locator("kbd", { hasText: "Alt+N" })).toHaveCount(1);
  for (const keys of [/^F1$/, /^F2$/, /^F10$/, /^F4$/, /^F5$/, "Ctrl+B", "Ctrl+F", /^n$/]) {
    await expect(keyboard.locator("kbd", { hasText: keys })).toHaveCount(1);
  }
});

test("F2 collapses and expands the side column", async ({ page }) => {
  await openSession(page);
  const column = page.locator(".desktop-column").first();
  await expect(column).not.toHaveClass(/column-collapsed/);
  await page.keyboard.press("F2");
  await expect(column).toHaveClass(/column-collapsed/);
  await page.keyboard.press("F2");
  await expect(column).not.toHaveClass(/column-collapsed/);
});

test("F10 goes to Overview from a session", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("F10");
  await expect(page.locator("main.sessions")).toBeVisible();
});

test("Ctrl+N starts a session in the installed app, Alt+N in a tab", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((query: string) => {
      if (query === "(display-mode: standalone)") {
        return { matches: true, media: query } as unknown as MediaQueryList;
      }
      return real(query);
    }) as typeof window.matchMedia;
  });
  await openHome(page);
  await page.keyboard.press("Control+n");
  await expect(page.locator('[data-sheet="new"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-sheet="new"]')).toHaveCount(0);
});

test("Alt+N starts a session in a normal tab", async ({ page }) => {
  await openHome(page);
  await blurActive(page);
  await page.keyboard.press("Alt+n");
  await expect(page.locator('[data-sheet="new"]')).toBeVisible();
});

test("Ctrl+B opens the prompt builder in a session", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("Control+b");
  await expect(page.locator('[data-sheet="builder"]')).toBeVisible();
});

test("Ctrl+F opens a search in the terminal output", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("Control+f");
  const search = page.locator(".term-search");
  await expect(search).toBeVisible();
  const input = search.locator("[data-term-search-input]");
  await expect(input).toBeFocused();
  await input.fill("hello");
  await expect(search.locator("[data-term-search-status]")).toContainText(/1 of \d+/);
  // Escape closes the search and leaves the session where it was.
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(page.locator("main.session-view")).toBeVisible();
});

test("F5 opens quick prompts in a session instead of reloading", async ({
  page,
}) => {
  await openSession(page);
  const before = await page.evaluate(() => window.__fake.terminalText());
  await page.keyboard.press("F5");
  await expect(page.locator('[data-sheet="quick-prompts"]')).toBeVisible();
  // No reload: the same session view and terminal text survive.
  await expect(page.locator("main.session-view")).toBeVisible();
  expect(await page.evaluate(() => window.__fake.terminalText())).toBe(before);
});

test("F5 leaves the browser its reload outside a session", async ({ page }) => {
  await openHome(page);
  // A synthetic key cannot drive the browser's own reload, so assert the
  // contract directly: off-session the page never prevents F5's default,
  // and no quick sheet opens for it.
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expect(page.locator("main.sessions")).toBeVisible();
  await expect(page.locator('[data-sheet="quick-prompts"]')).toHaveCount(0);
});

test("F5 is the page's key in a session", async ({ page }) => {
  await openSession(page);
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
});

test("Shift+Up and Shift+Down open the previous and next session", async ({
  page,
}) => {
  await openSession(page);
  const title = page.locator("#bar-session-name");
  await expect(title).toHaveText("smoke");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(title).toHaveText("shell");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(title).toHaveText("smoke");
});

test("Shift+Left and Shift+Right switch the session tab", async ({ page }) => {
  await openSession(page);
  const session = page.locator("#bar-tab-session");
  const files = page.locator("#bar-tab-files");
  const graphs = page.locator("#bar-tab-graphs");
  await expect(session).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(files).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(graphs).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(files).toHaveAttribute("aria-selected", "true");
});

test("Ctrl with plus and minus steps the terminal font by one px", async ({
  page,
}) => {
  await openSession(page);
  const fontSize = (): Promise<number> =>
    page.evaluate(
      () =>
        (document.querySelector(".term-host") as HTMLElement & { __xterm?: { options: { fontSize: number } } })
          .__xterm?.options.fontSize ?? NaN,
    );
  const readout = page.locator("#bar-font-px");
  const before = await fontSize();
  expect(Number.isFinite(before)).toBe(true);
  await expect(readout).toHaveText(`${before} px`);
  await page.keyboard.press("Control+=");
  await expect.poll(fontSize).toBe(before + 1);
  await expect(readout).toHaveText(`${before + 1} px`);
  await page.keyboard.press("Control+-");
  await expect.poll(fontSize).toBe(before);
  await expect(readout).toHaveText(`${before} px`);
});

test("F4 asks for confirmation and then closes the session", async ({ page }) => {
  await openSession(page);
  const dialogs = acceptDialogs(page);
  await page.keyboard.press("F4");
  // The Close item's confirm-then-kill: the session leaves for home.
  await expect(page.locator("main.sessions")).toBeVisible();
  expect(dialogs.length).toBe(1);
  expect(dialogs[0]).toContain("Close session");
  const kills = await page.evaluate(
    () => window.__fake.sent().filter((frame) => (frame as { t?: string }).t === "kill"),
  );
  expect(kills.length).toBeGreaterThan(0);
});

test("j and k move the selection, Enter opens the selected session", async ({
  page,
}) => {
  await openHome(page);
  await blurActive(page);
  const first = await selectPrefix(page, "overview");
  expect(first).toBe("overview");
  await page.keyboard.press("k");
  // Wraparound: k from the first item lands on the last one.
  expect(await selectedKey(page)).not.toBe("overview");
  const key = await selectPrefix(page, "session:smoke");
  expect(key).toBe("session:smoke");
  // The selected item keeps the focus for opening.
  const focused = await page.evaluate(
    (): string | null =>
      document.activeElement instanceof HTMLElement
        ? document.activeElement.getAttribute("data-listix")
        : null,
  );
  expect(focused).toBe("session:smoke");
  await page.keyboard.press("Enter");
  await expect(page.locator("main.session-view")).toBeVisible();
});

test("ArrowDown and ArrowUp move the selection like j and k", async ({
  page,
}) => {
  await openHome(page);
  await blurActive(page);
  const first = await selectPrefix(page, "overview");
  expect(first).toBe("overview");
  await page.keyboard.press("ArrowDown");
  expect(await selectedKey(page)).not.toBe("overview");
  await page.keyboard.press("ArrowUp");
  expect(await selectedKey(page)).toBe("overview");
});

test("j, k and arrows move the selection through the Files list", async ({
  page,
}) => {
  await openSession(page);
  await page.locator("#bar-tab-files").click();
  const cells = page.locator(".shelf-cell");
  await expect(cells.first()).toBeVisible();
  const count = await cells.count();
  expect(count).toBeGreaterThan(1);
  // The Files grid is its own keyboard list.
  const root = await page.evaluate(
    () =>
      document.querySelector(".shelf-grid[data-listix-root]")?.getAttribute("data-listix-root") ??
      null,
  );
  expect(root).toBe("files");
  await cells.first().focus();
  const first = await selectedKey(page);
  expect(first).toMatch(/^file:/);
  await page.keyboard.press("ArrowDown");
  const second = await selectedKey(page);
  expect(second).toMatch(/^file:/);
  expect(second).not.toBe(first);
  await page.keyboard.press("k");
  expect(await selectedKey(page)).toBe(first);
  await page.keyboard.press("j");
  expect(await selectedKey(page)).toBe(second);
});

test("the selected item keeps a visible focus ring", async ({ page }) => {
  await openHome(page);
  await blurActive(page);
  await selectPrefix(page, "overview");
  const ring = await page.evaluate(() => {
    const el = document.querySelector("[data-selected]") as HTMLElement | null;
    if (!el) {
      return null;
    }
    const style = getComputedStyle(el);
    return { width: style.outlineWidth, style: style.outlineStyle };
  });
  expect(ring).not.toBeNull();
  expect(ring?.style).not.toBe("none");
  expect(ring?.width).not.toBe("0px");
});

test("n starts a new session from the lists", async ({ page }) => {
  await openHome(page);
  await blurActive(page);
  await page.keyboard.press("n");
  await expect(page.locator('[data-sheet="new"]')).toBeVisible();
});

test("r runs, p pauses and c continues the selected graph", async ({ page }) => {
  await openHome(page);
  // The board is its own list: focusing a card selects it, j/k moves on.
  await page.locator(".graph-card").first().focus();
  const key = await selectPrefix(page, "graph:");
  const id = key.slice("graph:".length);
  expect(id).not.toBe("");
  const controlSent = (action: string): Promise<number> =>
    page.evaluate(
      (args) =>
        window.__fake
          .sent()
          .filter(
            (frame) =>
              (frame as { t?: string }).t === "graph_control" &&
              (frame as { action?: string }).action === args.action &&
              (frame as { id?: string }).id === args.id,
          ).length,
      { action, id },
    );
  await page.keyboard.press("p");
  await expect.poll(() => controlSent("pause")).toBeGreaterThan(0);
  await page.keyboard.press("c");
  await expect.poll(() => controlSent("continue")).toBeGreaterThan(0);
  await page.keyboard.press("r");
  await expect(page.locator("#graph-stage")).toBeVisible();
});

test("d closes the open session after a confirmation", async ({ page }) => {
  await openSession(page);
  const dialogs = acceptDialogs(page);
  await blurActive(page);
  await selectPrefix(page, "session:smoke");
  await page.keyboard.press("d");
  await expect(page.locator("main.sessions")).toBeVisible();
  expect(dialogs.length).toBe(1);
  expect(dialogs[0]).toContain("Close session");
});

test("d deletes the selected file after a confirmation", async ({ page }) => {
  await openSession(page);
  const dialogs = acceptDialogs(page);
  await page.locator("#bar-tab-files").click();
  const cell = page.locator(".shelf-cell").first();
  await expect(cell).toBeVisible();
  await cell.focus();
  expect(await selectedKey(page)).toMatch(/^file:/);
  const fileId = await cell.getAttribute("data-file-id");
  await page.keyboard.press("d");
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          window.__fake
            .sent()
            .filter(
              (frame) =>
                (frame as { t?: string }).t === "shelf_delete" &&
                (frame as { file_id?: string }).file_id === id,
            ).length,
        fileId,
      ),
    )
    .toBeGreaterThan(0);
  expect(dialogs.length).toBe(1);
  expect(dialogs[0]).toContain("Delete");
});

test("Escape goes back one level from a session and its tabs", async ({ page }) => {
  await openSession(page);
  await page.locator("#bar-tab-files").click();
  await expect(page.locator("#bar-tab-files")).toHaveAttribute("aria-selected", "true");
  await blurActive(page);
  await page.keyboard.press("Escape");
  await expect(page.locator("#bar-tab-session")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("main.session-view")).toBeVisible();
  await blurActive(page);
  await page.keyboard.press("Escape");
  await expect(page.locator("main.sessions")).toBeVisible();
});

test("Shift+Arrow stays with a focused text field", async ({ page }) => {
  await openSession(page);
  await page.keyboard.press("Control+f");
  const input = page.locator("[data-term-search-input]");
  await input.fill("hello");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.locator("#bar-tab-session")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#bar-session-name")).toHaveText("smoke");
});

test("Ctrl++ and Ctrl+- leave browser zoom alone outside a session", async ({ page }) => {
  await openHome(page);
  const prevented = await page.evaluate(() => {
    const plus = new KeyboardEvent("keydown", { key: "=", ctrlKey: true, bubbles: true, cancelable: true });
    const minus = new KeyboardEvent("keydown", { key: "-", ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(plus);
    document.dispatchEvent(minus);
    return [plus.defaultPrevented, minus.defaultPrevented];
  });
  expect(prevented).toEqual([false, false]);
});

test("Enter on a focused non-list button keeps its own action", async ({ page }) => {
  await openHome(page);
  await blurActive(page);
  await selectPrefix(page, "session:smoke");
  const toggle = page.locator("#column-toggle");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".desktop-column").first()).toHaveClass(/column-collapsed/);
  await expect(page.locator("main.session-view")).toHaveCount(0);
});

test("list keys stay off while a text field has the focus", async ({ page }) => {
  await openHome(page);
  await blurActive(page);
  await page.keyboard.press("n");
  const field = page.locator("#new-name");
  await expect(field).toBeVisible();
  await field.focus();
  await page.keyboard.type("jk");
  await expect(field).toHaveValue(/jk/);
  // Typing selects nothing and opens nothing: the dialog stays a dialog.
  await expect(page.locator('[data-sheet="new"]')).toBeVisible();
  expect(await selectedKey(page)).toBeNull();
  await expect(page.locator("main.session-view")).toHaveCount(0);
});

test("the terminal keeps every key the page leaves alone", async ({ page }) => {
  await openSession(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".xterm-helper-textarea")?.focus();
  });
  const press = async (key: string): Promise<number[][]> => {
    await page.evaluate(() => window.__fake.clearSent());
    await page.keyboard.press(key);
    let bytes: number[][] = [];
    await expect
      .poll(async () => {
        bytes = await inputBytes(page);
        return bytes.length;
      })
      .toBeGreaterThan(0);
    return bytes;
  };
  // Shift+Enter is the session's own newline, Ctrl+C the interrupt: both
  // reach the program as bytes, never the page.
  expect(await press("Shift+Enter")).toEqual([[0x1b, 0x0d]]);
  expect(await press("Control+c")).toEqual([[0x03]]);
  expect(await press("Control+r")).toEqual([[0x12]]);
  expect(await press("Escape")).toEqual([[0x1b]]);
  expect(await press("Tab")).toEqual([[0x09]]);
  expect(await press("ArrowUp")).toEqual([[0x1b, 0x5b, 0x41]]);
  expect(await press("ArrowDown")).toEqual([[0x1b, 0x5b, 0x42]]);
  expect(await press("ArrowLeft")).toEqual([[0x1b, 0x5b, 0x44]]);
  expect(await press("ArrowRight")).toEqual([[0x1b, 0x5b, 0x43]]);
});