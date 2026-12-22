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

  it("leaving the route drops the hive", async () => {
    const { root, route } = setup();
    route.open("s1", "build");
    route.render();
    await vi.runAllTimersAsync();
    expect(root.querySelector(".hive-loading")).not.toBeNull();
    route.leave();
    expect(root.querySelector(".hive-loading")).toBeNull();
    route.dispose();
  });
});
