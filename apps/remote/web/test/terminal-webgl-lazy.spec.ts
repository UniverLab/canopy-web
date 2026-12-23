// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";

// The WebGL renderer is fetched after the terminal is on screen. These specs
// pin the moment it becomes active at phone size (390x844): the screen,
// scrollback, cursor and selection are the same before and after the swap.
test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

interface TerminalState {
  text: string;
  cursorX: number;
  cursorY: number;
  selection: string;
}

async function terminalState(page: import("@playwright/test").Page): Promise<TerminalState> {
  return page.evaluate(() => {
    const host = document.querySelector(".term-host") as
      | (HTMLElement & {
          __xterm?: {
            buffer: { active: { cursorX: number; cursorY: number } };
            getSelection: () => string;
          };
        })
      | null;
    const xterm = host?.__xterm;
    return {
      text: window.__fake.terminalText(),
      cursorX: xterm?.buffer.active.cursorX ?? -1,
      cursorY: xterm?.buffer.active.cursorY ?? -1,
      selection: xterm?.getSelection() ?? "",
    };
  });
}

async function webglAvailable(page: import("@playwright/test").Page): Promise<boolean> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    return canvas.getContext("webgl2") !== null;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/fake.html");
  // Past the swipe tutorial: the terminal must be the only thing under test.
  await page.evaluate(() => localStorage.setItem("canopy.swipe.onboarded", "1"));
  await expect(page.locator('[data-session="smoke"]')).toBeVisible();
  await page.locator('[data-session="smoke"]').click();
  await expect.poll(async () => (await terminalState(page)).text).toContain("hello from the host");
});

test("the screen, cursor and selection survive the WebGL renderer taking over", async ({
  page,
}) => {
  test.skip(!(await webglAvailable(page)), "no WebGL2 context in this browser");
  await page.evaluate(() => {
    window.__fake.pushOut("\r\nlazy renderer line one\r\nlazy renderer line two");
    const host = document.querySelector(".term-host") as
      | (HTMLElement & { __xterm?: { select: (col: number, row: number, len: number) => void } })
      | null;
    host?.__xterm?.select(0, 0, 5);
  });
  await expect.poll(async () => (await terminalState(page)).text).toContain("lazy renderer line two");
  const before = await terminalState(page);
  expect(before.selection.length).toBeGreaterThan(0);

  // The addon's canvas appears once its chunk is fetched and the renderer
  // is active; the state read before must still hold after the swap.
  await expect(page.locator(".term-host .xterm-screen canvas").first()).toBeAttached({
    timeout: 15_000,
  });
  const after = await terminalState(page);
  expect(after.text).toBe(before.text);
  expect(after.cursorX).toBe(before.cursorX);
  expect(after.cursorY).toBe(before.cursorY);
  expect(after.selection).toBe(before.selection);
});
