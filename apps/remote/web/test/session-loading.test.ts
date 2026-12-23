// SPDX-License-Identifier: Apache-2.0
// The session route's wait: the terminal pane holds the tactile loading
// hive (never a headline or a spinner) until the snapshot's terminal
// mounts over it, the shell's retry states remount it under the retrying
// mode, and leaving the route drops it with everything else.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRoute } from "../src/session-route.js";
import type { TerminalFactory } from "../src/terminal.js";

function setup(): { root: HTMLElement; route: SessionRoute } {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const factory = (() => {
    throw new Error("no terminal in this test");
  }) as unknown as TerminalFactory;
  const route = new SessionRoute(
    root,
    { terminalFactory: factory, shelf: null },
    {
      onKeyPress: () => {},
      onTerminalInput: () => {},
      onControlSize: () => {},
      onReleaseSize: () => {},
      onKill: () => false,
      onLeaveSession: () => {},
      onAttach: () => {},
      onDetach: () => {},
    },
    {
      header: () => "",
      banner: () => "",
      wireBanner: () => {},
      route: () => "session",
      openBuilder: () => {},
      openCopy: () => {},
    },
  );
  return { root, route };
}

describe("session loading hive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("holds the terminal pane with the hive, not a placeholder or spinner", async () => {
    const { root, route } = setup();
    route.open("s1", "build");
    route.render();
    await vi.runAllTimersAsync();
    const pane = root.querySelector("#term-pane");
    expect(pane).not.toBeNull();
    expect(pane?.querySelector(".term-placeholder")).toBeNull();
    const hive = pane?.querySelector(".hive-loading");
    expect(hive).not.toBeNull();
    expect(hive?.getAttribute("data-mode")).toBe("connecting");
    expect(root.textContent).not.toMatch(/spinner/i);
    const status = pane?.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Attaching…");
    route.dispose();
  });

  it("a retry remounts under the retrying mode with truthful text", async () => {
    const { root, route } = setup();
    route.open("s1", "build");
    route.render();
    await vi.runAllTimersAsync();
    route.setLoadingStatus("retrying (2)");
    const hive = root.querySelector("#term-pane .hive-loading");
    expect(hive?.getAttribute("data-mode")).toBe("retrying");
    expect(hive?.querySelector('[role="status"]')?.textContent).toBe("retrying (2)");
    route.setLoadingStatus("retrying (3)");
    expect(root.querySelector("#term-pane .hive-loading")?.getAttribute("data-mode")).toBe(
      "retrying",
    );
    expect(root.querySelector("#term-pane [role='status']")?.textContent).toBe("retrying (3)");
    route.dispose();
  });

  it("shows no status text for the first five seconds of a connect", () => {
    const { root, route } = setup();
    route.open("s1", "build");
    route.render();
    const status = () => root.querySelector("#term-pane [role='status']")?.textContent;
    vi.advanceTimersByTime(4999);
    expect(status()).toBe("");
    vi.advanceTimersByTime(1);
    expect(status()).toBe("Attaching…");
    route.dispose();
  });

  it("a retry shows its status text at once, even inside the first five seconds", () => {
    const { root, route } = setup();
    route.open("s1", "build");
    route.render();
    route.setLoadingStatus("retrying (2)");
    expect(root.querySelector("#term-pane [role='status']")?.textContent).toBe("retrying (2)");
    route.dispose();
  });

  it("leaving the route dissolves the hive, then removes it", async () => {
    const { route } = setup();
    route.open("s1", "build");
    route.render();
    // happy-dom lays nothing out: give the pane a size so the dissolve fades.
    const pane = document.querySelector<HTMLElement>("#term-pane");
    if (pane) {
      pane.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400 }) as DOMRect;
    }
    await vi.runAllTimersAsync();
    expect(document.querySelector(".hive-loading")).not.toBeNull();
    route.leave();
    expect(document.querySelector<HTMLElement>(".hive-loading")?.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(document.querySelector(".hive-loading")).toBeNull();
    route.dispose();
  });
});
