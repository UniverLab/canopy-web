// SPDX-License-Identifier: Apache-2.0
// Logged-out theatrical product home and its four local fixture demos:
// verifies Acts I-IV markup, asset loading attributes, all interactive
// fixtures (Sessions, Graphs, Shelf, Push), sign-in wiring, session-expiry
// notice ordering, and strictly zero network calls (fetch / WebSocket).

import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_HINT_KEY, armSessionExpiredNotice } from "../src/auth.js";
import { renderSignIn, type EntryViewHooks } from "../src/entry-views.js";

function entryHooks(): EntryViewHooks {
  return {
    header: () => `<header class="topbar"><div class="topbar-inner"></div></header>`,
    online: () => [],
    paired: () => [],
    draft: () => ({ code: "", hostId: "", label: "" }),
    snapshotDraft: () => {},
    pairError: () => null,
    pairBusy: () => false,
    setPairError: () => {},
    onPair: () => {},
    onConnect: () => {},
    onPairAgain: () => {},
  };
}

describe("logged-out home demo", () => {
  let root: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let wsSpy: ReturnType<typeof vi.fn>;
  let origLocation: Location;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    localStorage.clear();
    fetchSpy = vi.fn(() => {
      throw new Error("home demo must not call fetch");
    });
    wsSpy = vi.fn(() => {
      throw new Error("home demo must not open a WebSocket");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("WebSocket", wsSpy);
    origLocation = globalThis.location;
    root = document.createElement("div");
    document.body.appendChild(root);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, "location", { value: origLocation, configurable: true });
    root.remove();
    document.body.innerHTML = "";
    sessionStorage.clear();
    localStorage.clear();
  });

  it("renders all four acts, assets, and accessibility attributes with zero network calls", () => {
    renderSignIn(root, entryHooks());

    expect(root.querySelector("main.signin.home-stage")).not.toBeNull();
    expect(root.querySelector("svg.home-grain[aria-hidden='true']")).not.toBeNull();
    const headline = root.querySelector("h1.home-title");
    expect(headline).not.toBeNull();
    expect(headline?.classList.contains("sr-only")).toBe(false);
    expect(headline?.textContent?.startsWith("Canopy remote")).toBe(true);
    expect(root.querySelector(".home-act1-copy")?.firstElementChild).toBe(headline);

    const act1Img = root.querySelector<HTMLImageElement>('img[src="/home/hero-terminal-stage.webp"]');
    expect(act1Img?.getAttribute("fetchpriority")).toBe("high");
    expect(act1Img?.getAttribute("loading")).toBeNull();

    const curtain = root.querySelector<HTMLImageElement>('img[src="/home/optical-curtain.svg"]');
    expect(curtain?.getAttribute("loading")).toBe("lazy");

    const act2Img = root.querySelector<HTMLImageElement>('img[src="/home/graphs-perspective-stage.webp"]');
    expect(act2Img?.getAttribute("loading")).toBe("lazy");

    const act4Img = root.querySelector<HTMLImageElement>('img[src="/home/closing-devices-ensemble.webp"]');
    expect(act4Img?.getAttribute("loading")).toBe("lazy");

    expect(root.querySelector("footer.look-colophon")).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
  });

  it("streams simulated Sessions output for tests and diff with zero network calls", () => {
    renderSignIn(root, entryHooks());
    const log = root.querySelector<HTMLElement>("[data-sessions-log]");
    expect(log?.getAttribute("aria-live")).toBe("polite");

    const runTests = root.querySelector<HTMLButtonElement>('[data-sessions-run="tests"]');
    const runDiff = root.querySelector<HTMLButtonElement>('[data-sessions-run="diff"]');
    expect(runTests).not.toBeNull();
    expect(runDiff).not.toBeNull();

    runTests?.click();
    expect(log?.textContent).toContain("$ npm test -- home-demo");
    vi.advanceTimersByTime(1000);
    expect(log?.textContent).toContain("Test Files  1 passed (1)");

    runDiff?.click();
    expect(log?.textContent).toContain("$ git diff --stat");
    vi.advanceTimersByTime(1000);
    expect(log?.textContent).toContain("0 network calls, 0 open ports");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
  });

  it("outputs Sessions fixture immediately when prefers-reduced-motion is set", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    renderSignIn(root, entryHooks());
    const log = root.querySelector<HTMLElement>("[data-sessions-log]");
    root.querySelector<HTMLButtonElement>('[data-sessions-run="tests"]')?.click();
    expect(log?.textContent).toContain("Test Files  1 passed (1)");
  });

  it("switches Graphs node selection and caption", () => {
    renderSignIn(root, entryHooks());
    const specBtn = root.querySelector<HTMLButtonElement>('[data-graph-node="spec"]');
    const buildBtn = root.querySelector<HTMLButtonElement>('[data-graph-node="build"]');
    const verifyBtn = root.querySelector<HTMLButtonElement>('[data-graph-node="verify"]');
    const caption = root.querySelector<HTMLElement>("[data-graph-caption]");

    expect(specBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(caption?.textContent).toContain("08-remote-mcp.spec.md");

    buildBtn?.click();
    expect(specBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(buildBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(caption?.textContent).toContain("compiled 3 modules");

    verifyBtn?.click();
    expect(buildBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(verifyBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(caption?.textContent).toContain("12 checks green");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
  });

  it("toggles Shelf markdown and preformatted previews inline", () => {
    renderSignIn(root, entryHooks());
    const preview = root.querySelector<HTMLElement>("[data-shelf-preview]");
    const mdBtn = root.querySelector<HTMLButtonElement>('[data-shelf-file="08-remote-mcp.spec.md"]');
    const patchBtn = root.querySelector<HTMLButtonElement>('[data-shelf-file="diff.patch"]');
    const logBtn = root.querySelector<HTMLButtonElement>('[data-shelf-file="status-check.log"]');

    expect(preview?.hidden).toBe(true);

    mdBtn?.click();
    expect(preview?.hidden).toBe(false);
    expect(mdBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(preview?.querySelector(".viewer-md h1")?.textContent).toBe("Remote MCP Spec");

    patchBtn?.click();
    expect(mdBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(patchBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(preview?.querySelector("pre")?.textContent).toContain("assertZeroOpenPorts");

    logBtn?.click();
    expect(preview?.querySelector("pre")?.textContent).toContain("[14:21:19] vitest");

    // Clicking the active item collapses the preview pane.
    logBtn?.click();
    expect(preview?.hidden).toBe(true);
    expect(logBtn?.getAttribute("aria-expanded")).toBe("false");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
  });

  it("toggles Push gate approval and detail locally", () => {
    renderSignIn(root, entryHooks());
    const status = root.querySelector<HTMLElement>("[data-push-status]");
    const detail = root.querySelector<HTMLElement>("[data-push-detail]");
    const approve = root.querySelector<HTMLButtonElement>('[data-push-action="approve"]');
    const inspect = root.querySelector<HTMLButtonElement>('[data-push-action="inspect"]');

    expect(status?.textContent).toBe("Gate ready: verify");
    expect(detail?.hidden).toBe(true);

    approve?.click();
    expect(status?.textContent).toBe("Approved");
    expect(approve?.getAttribute("aria-pressed")).toBe("true");

    inspect?.click();
    expect(detail?.hidden).toBe(false);
    expect(inspect?.getAttribute("aria-expanded")).toBe("true");
    expect(detail?.textContent).toContain("local fixture only");

    approve?.click();
    expect(status?.textContent).toBe("Gate ready: verify");
    expect(approve?.getAttribute("aria-pressed")).toBe("false");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
  });

  it("arms session hint and navigates to /auth/login from both sign-in actions", () => {
    for (const selector of ["#signin-go", "[data-signin-go]"]) {
      localStorage.clear();
      const fakeLoc = { href: "https://remote.univerlab.org/" };
      Object.defineProperty(globalThis, "location", { value: fakeLoc, configurable: true });
      renderSignIn(root, entryHooks());
      root.querySelector<HTMLButtonElement>(selector)?.click();
      expect(localStorage.getItem(SESSION_HINT_KEY)).toBe("1");
      expect(fakeLoc.href).toBe("/auth/login");
    }
  });

  it("keeps #signin-go the sober first primary action", () => {
    renderSignIn(root, entryHooks());
    const button = root.querySelector<HTMLButtonElement>("#signin-go");
    expect(button).not.toBeNull();
    expect(button?.classList.contains("signin-github")).toBe(true);
    expect(button?.classList.contains("primary")).toBe(false);
    const actions = [...root.querySelectorAll<HTMLElement>(".home-act1-actions .home-action")];
    expect(actions[0]).toBe(button);
    expect(root.querySelector(".home-act1-actions a.home-action")?.textContent).toContain("Explore the demo");
    const cssPath = isAbsolute("apps/remote/web/src/home-demo.css")
      ? "apps/remote/web/src/home-demo.css"
      : join(process.cwd(), "apps/remote/web/src/home-demo.css");
    const css = readFileSync(cssPath, "utf8");
    const start = css.indexOf("main.signin.home-stage #signin-go.home-action {");
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf("}", start) + 1);
    expect(rule).toContain("background: var(--surface-bg)");
    expect(rule).toContain("border: 1px solid var(--muted)");
    expect(rule).toContain("color: var(--ink)");
    expect(rule).toContain("box-shadow: none");
    expect(rule).toContain("text-decoration: none");
  });

  it("keeps the sessions overlay inside the drawn act-1 CRT screen", () => {
    renderSignIn(root, entryHooks());
    const img = root.querySelector(".home-act1-img");
    const overlay = root.querySelector("#home-sessions-demo");
    expect(img).not.toBeNull();
    expect(overlay).not.toBeNull();
    const cssPath = isAbsolute("apps/remote/web/src/home-demo.css")
      ? "apps/remote/web/src/home-demo.css"
      : join(process.cwd(), "apps/remote/web/src/home-demo.css");
    const css = readFileSync(cssPath, "utf8");
    const mqStart = css.indexOf("@media (min-width: 1280px)");
    expect(mqStart).toBeGreaterThan(-1);
    const ruleStart = css.indexOf(".home-sessions-overlay {", mqStart);
    expect(ruleStart).toBeGreaterThan(-1);
    const overlayRule = css.slice(ruleStart, css.indexOf("}", ruleStart) + 1);
    const pct = (prop: string): number => {
      const m = overlayRule.match(new RegExp(`${prop}:\\s*([0-9.]+)%`));
      expect(m, `missing ${prop}%`).not.toBeNull();
      return Number(m![1]);
    };
    const left = pct("left");
    const top = pct("top");
    const width = pct("width");
    const height = pct("height");
    // Measured CRT glass bounds in hero-terminal-stage.webp (1344x756):
    // X: 58.0%..72.8%, Y: 39.2%..60.8%.
    expect(left).toBeGreaterThanOrEqual(58);
    expect(left + width).toBeLessThanOrEqual(73);
    expect(top).toBeGreaterThanOrEqual(39);
    expect(top + height).toBeLessThanOrEqual(61);
    expect(overlayRule).toContain("box-sizing: border-box");
    expect(overlayRule).toContain("overflow: hidden");
  });

  it("shows the one-time session-expired notice directly before #signin-go", () => {
    armSessionExpiredNotice();
    renderSignIn(root, entryHooks());
    const notice = root.querySelector(".session-expired");
    const button = root.querySelector("#signin-go");
    expect(notice?.textContent).toBe("Your session expired. Sign in again to continue.");
    expect(notice?.nextElementSibling).toBe(button);
  });
});
