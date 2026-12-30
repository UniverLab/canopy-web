// SPDX-License-Identifier: Apache-2.0
// The session/graphs/files pane switch: the tabs move between
// panes in swipe order, Escape and the back button return straight to
// the session pane with focus on its heading, and the swipe tutorial
// teaches the gesture once on a touch screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ONBOARD_KEY } from "../src/swipe-pane.js";
import { SessionGraphsPane } from "../src/session-graphs-pane.js";
import type { SessionPane } from "../src/session-graphs-pane.js";
import { switchSessionPane } from "../src/session-pane-switch.js";
import { createShell } from "../src/app.js";
import { SessionStore } from "../src/sessions.js";
import { ShelfController } from "../src/shelf-controller.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";

/** Report a coarse (touch) or fine pointer to the tutorial's media query. */
function stubTouch(coarse: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function pointer(el: HTMLElement | null, type: "pointerdown" | "pointerup", x: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  (event as unknown as Record<string, unknown>).clientX = x;
  (event as unknown as Record<string, unknown>).clientY = 0;
  el?.dispatchEvent(event);
}

function tapAt(el: HTMLElement | null, x: number): void {
  pointer(el, "pointerdown", x);
  pointer(el, "pointerup", x);
}

function swipeAt(el: HTMLElement | null, fromX: number, toX: number): void {
  pointer(el, "pointerdown", fromX);
  pointer(el, "pointerup", toX);
}

describe("session graphs pane", () => {
  let root: HTMLElement;
  let changes: SessionPane[];
  let requests: number;
  let backs: number;
  let closes: number;

  beforeEach(() => {
    localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
    changes = [];
    requests = 0;
    backs = 0;
    closes = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  function mountPane(): SessionGraphsPane {
    const pane = new SessionGraphsPane({
      onGraphsRequest: () => {
        requests += 1;
      },
      onPaneChange: (next) => changes.push(next),
      onBack: () => {
        backs += 1;
      },
      onClose: () => {
        closes += 1;
      },
    });
    pane.mount(root);
    pane.setSessionName("build");
    return pane;
  }

  it("opens on the session pane and asks for the graphs", () => {
    const pane = mountPane();
    try {
      expect(pane.pane).toBe("session");
      expect(requests).toBe(1);
      expect(root.querySelector("#session-pane")?.hasAttribute("hidden")).toBe(false);
      expect(root.querySelector("#graphs-pane")?.hasAttribute("hidden")).toBe(true);
      expect(root.querySelector("#files-pane")?.hasAttribute("hidden")).toBe(true);
    } finally {
      pane.teardown();
    }
  });

  it("shares one header row with the menu, back, title, close and four tabs", () => {
    const pane = mountPane();
    try {
      const chrome = root.querySelector<HTMLElement>(".session-chrome");
      expect(chrome).not.toBeNull();
      const order = [...(chrome?.children ?? [])].map((el) => el.id || el.className);
      expect(order).toEqual(["session-menu", "session-back", "session-title", "pane-tabs", "session-close"]);
      expect(chrome?.querySelector(".session-title")?.textContent).toBe("build");
      const tabs = [...(chrome?.querySelectorAll('[role="tab"]') ?? [])].map((tab) =>
        tab.getAttribute("id"),
      );
      expect(tabs).toEqual(["pane-tab-files", "pane-tab-session", "pane-tab-graphs", "pane-tab-web"]);
      // The Web tab mounts hidden: it shows only with a port or open page.
      expect(root.querySelector("#pane-tab-web")?.hasAttribute("hidden")).toBe(true);
      // Every tab names itself for screen readers, icons or not.
      for (const tab of chrome?.querySelectorAll('[role="tab"]') ?? []) {
        expect(tab.getAttribute("aria-label")).toMatch(/Session|Graphs|Files|Web/);
      }
      // No edge handle and no Files button: the tabs replaced them.
      expect(root.querySelector("#swipe-edge")).toBeNull();
      expect(root.querySelector("#session-files")).toBeNull();
    } finally {
      pane.teardown();
    }
  });

  it("moves between panes through the tabs in swipe order", () => {
    const pane = mountPane();
    try {
      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(changes).toEqual(["graphs"]);
      expect(pane.pane).toBe("graphs");
      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(changes).toEqual(["graphs", "files"]);
      expect(pane.pane).toBe("files");
      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(changes).toEqual(["graphs", "files", "session"]);
    } finally {
      pane.teardown();
    }
  });

  it("swipes from Session to Files on the right and to Graphs on the left, never wrapping", () => {
    const pane = mountPane();
    try {
      const row = root.querySelector<HTMLElement>(".swipe-panes");
      swipeAt(row, 100, 300);
      expect(pane.pane).toBe("files");
      swipeAt(row, 100, 300);
      expect(pane.pane).toBe("files");
      swipeAt(row, 300, 100);
      expect(pane.pane).toBe("session");
      swipeAt(row, 300, 100);
      expect(pane.pane).toBe("graphs");
      swipeAt(row, 300, 100);
      expect(pane.pane).toBe("graphs");
    } finally {
      pane.teardown();
    }
  });

  it("without a shelf the swipe from Session goes to Graphs only", () => {
    const pane = new SessionGraphsPane({
      onGraphsRequest: () => {
        requests += 1;
      },
      onPaneChange: (next) => changes.push(next),
      onBack: () => {},
      onClose: () => {},
      isFilesAvailable: () => false,
    });
    pane.mount(root);
    try {
      const row = root.querySelector<HTMLElement>(".swipe-panes");
      swipeAt(row, 100, 300);
      expect(pane.pane).toBe("session");
      swipeAt(row, 300, 100);
      expect(pane.pane).toBe("graphs");
    } finally {
      pane.teardown();
    }
  });

  it("keeps the Files pane shut while the host has no shelf", () => {
    const pane = new SessionGraphsPane({
      onGraphsRequest: () => {
        requests += 1;
      },
      onPaneChange: (next) => changes.push(next),
      onBack: () => {
        backs += 1;
      },
      onClose: () => {
        closes += 1;
      },
      isFilesAvailable: () => false,
    });
    pane.mount(root);
    try {
      pane.setPane("graphs");
      pane.setPane("files");
      expect(pane.pane).toBe("graphs");
      expect(changes).toEqual(["graphs"]);
      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(pane.pane).toBe("graphs");
      expect(changes).toEqual(["graphs"]);
    } finally {
      pane.teardown();
    }
  });

  it("rejects unknown panes and repeats", () => {
    const pane = mountPane();
    try {
      pane.setPane("graphs");
      pane.setPane("nope" as SessionPane);
      pane.setPane("graphs");
      expect(pane.pane).toBe("graphs");
      expect(changes).toEqual(["graphs"]);
    } finally {
      pane.teardown();
    }
  });

  it("the chrome back leaves and close taps the closer", () => {
    const pane = mountPane();
    try {
      root.querySelector<HTMLElement>("#session-back")?.click();
      expect(backs).toBe(1);
      root.querySelector<HTMLElement>("#session-close")?.click();
      expect(closes).toBe(1);
    } finally {
      pane.teardown();
    }
  });

  it("returns straight to session on Escape with focus on its heading", () => {
    const pane = mountPane();
    try {
      pane.setPane("files");
      expect(pane.goBack()).toBe(true);
      expect(pane.pane).toBe("session");
      expect(pane.goBack()).toBe(false);
      // Files never intercepts the way back: Escape skips it outright.
      pane.setPane("graphs");
      pane.setPane("files");
      pane.focusHeading(root);
      expect(document.activeElement?.id).toBe("files-pane-h");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("returns to the session pane on popstate", () => {
    const pane = mountPane();
    try {
      pane.setPane("files");
      globalThis.dispatchEvent(new Event("popstate"));
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("badges the Files tab and hides it without the shelf", () => {
    const pane = mountPane();
    try {
      pane.syncFilesTab(3, true);
      const badge = root.querySelector<HTMLElement>("#pane-files-badge");
      expect(badge?.hidden).toBe(false);
      expect(badge?.textContent).toBe("3");
      expect(root.querySelector<HTMLElement>("#pane-tab-files")?.hidden).toBe(false);
      pane.syncFilesTab(0, true);
      expect(badge?.hidden).toBe(true);
      pane.setPane("files");
      pane.syncFilesTab(0, false);
      expect(root.querySelector<HTMLElement>("#pane-tab-files")?.hidden).toBe(true);
      // Hiding the tab off the Files pane falls back to the session.
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("shows the swipe tutorial on a touch screen's first run and no Skip bar", () => {
    stubTouch(true);
    const pane = mountPane();
    try {
      expect(root.querySelector("#swipe-tutorial")).not.toBeNull();
      expect(root.querySelector("#swipe-skip")).toBeNull();
      expect(root.querySelector("#swipe-onboard")).toBeNull();
      expect(root.textContent).not.toContain("Skip");
    } finally {
      pane.teardown();
    }
  });

  it("does not show the tutorial without a touch screen", () => {
    stubTouch(false);
    const pane = mountPane();
    try {
      expect(root.querySelector("#swipe-tutorial")).toBeNull();
    } finally {
      pane.teardown();
    }
  });

  it("does not show the tutorial once the flag is set", () => {
    stubTouch(true);
    localStorage.setItem(ONBOARD_KEY, "1");
    const pane = mountPane();
    try {
      expect(root.querySelector("#swipe-tutorial")).toBeNull();
    } finally {
      pane.teardown();
    }
  });

  it("a tap on the tutorial sets the flag and removes the layer", () => {
    stubTouch(true);
    const pane = mountPane();
    try {
      const layer = root.querySelector<HTMLElement>("#swipe-tutorial");
      tapAt(layer, 100);
      expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
      expect(root.querySelector("#swipe-tutorial")).toBeNull();
      expect(changes).toEqual([]);
    } finally {
      pane.teardown();
    }
  });

  it("a leftward swipe on the tutorial opens graphs and retires the layer", () => {
    stubTouch(true);
    const pane = mountPane();
    try {
      const layer = root.querySelector<HTMLElement>("#swipe-tutorial");
      swipeAt(layer, 200, 100);
      expect(pane.pane).toBe("graphs");
      expect(changes).toEqual(["graphs"]);
      expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
      expect(root.querySelector("#swipe-tutorial")).toBeNull();
    } finally {
      pane.teardown();
    }
  });

  it("Escape closes the tutorial and sets the flag", () => {
    stubTouch(true);
    const pane = mountPane();
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
      expect(root.querySelector("#swipe-tutorial")).toBeNull();
    } finally {
      pane.teardown();
    }
  });

  it("a swipe without a tutorial on screen still sets the flag", () => {
    stubTouch(false);
    const pane = mountPane();
    try {
      swipeAt(root.querySelector<HTMLElement>(".swipe-panes"), 200, 100);
      expect(changes).toEqual(["graphs"]);
      expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
    } finally {
      pane.teardown();
    }
  });

  it("teardown removes the tutorial without setting the flag", () => {
    stubTouch(true);
    const pane = mountPane();
    const layer = root.querySelector<HTMLElement>("#swipe-tutorial");
    pane.teardown();
    expect(layer?.isConnected).toBe(false);
    expect(localStorage.getItem(ONBOARD_KEY)).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(localStorage.getItem(ONBOARD_KEY)).toBeNull();
  });

  it("switchSessionPane toggles visibility, data-pane and aria in place", () => {
    const pane = new SessionGraphsPane({
      onGraphsRequest: () => {
        requests += 1;
      },
      onPaneChange: (next) => {
        changes.push(next);
        switchSessionPane(root, next);
      },
      onBack: () => {},
      onClose: () => {},
    });
    const { sessionHost } = pane.mount(root);
    try {
      const sentinel = document.createElement("div");
      sentinel.id = "terminal-sentinel";
      sessionHost.appendChild(sentinel);

      const panes = root.querySelector<HTMLElement>(".swipe-panes")!;
      const sessionPane = root.querySelector<HTMLElement>("#session-pane")!;
      const graphsPane = root.querySelector<HTMLElement>("#graphs-pane")!;
      const filesPane = root.querySelector<HTMLElement>("#files-pane")!;
      const tabSession = root.querySelector<HTMLElement>("#pane-tab-session")!;
      const tabGraphs = root.querySelector<HTMLElement>("#pane-tab-graphs")!;
      const tabFiles = root.querySelector<HTMLElement>("#pane-tab-files")!;

      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(panes.getAttribute("data-pane")).toBe("files");
      expect(sessionPane.hidden).toBe(true);
      expect(graphsPane.hidden).toBe(true);
      expect(filesPane.hidden).toBe(false);
      expect(tabSession.getAttribute("aria-selected")).toBe("false");
      expect(tabGraphs.getAttribute("aria-selected")).toBe("false");
      expect(tabFiles.getAttribute("aria-selected")).toBe("true");
      expect(sessionHost.firstElementChild).toBe(sentinel);

      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(panes.getAttribute("data-pane")).toBe("graphs");
      expect(sessionPane.hidden).toBe(true);
      expect(graphsPane.hidden).toBe(false);
      expect(filesPane.hidden).toBe(true);
      expect(tabGraphs.getAttribute("aria-selected")).toBe("true");
      expect(tabFiles.getAttribute("aria-selected")).toBe("false");
      expect(sessionHost.firstElementChild).toBe(sentinel);

      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(panes.getAttribute("data-pane")).toBe("session");
      expect(sessionPane.hidden).toBe(false);
      expect(graphsPane.hidden).toBe(true);
      expect(filesPane.hidden).toBe(true);
      expect(tabSession.getAttribute("aria-selected")).toBe("true");
      expect(sessionHost.firstElementChild).toBe(sentinel);
    } finally {
      pane.teardown();
    }
  });

  it("shell keeps terminal DOM mounted across pane switches and moves attach", async () => {
    // The pane switches are the phone layout: the test window reports a
    // wide viewport with a fine pointer, which would dock Graphs and Files
    // in the computer panel beside the terminal instead of switching panes.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: fine)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    let created = 0;
    let disposed = 0;
    const attached: string[] = [];
    const detached: string[] = [];
    const terminalFactory: TerminalFactory = () => {
      created += 1;
      const handle: TerminalHandle = {
        write: () => {},
        clear: () => {},
        focus: () => {},
        blur: () => {},
        scrollToBottom: () => {},
        isAtBottom: () => true,
        onUserInput: () => () => {},
        onScroll: () => () => {},
        onReady: (cb) => {
          cb();
          return () => {};
        },
        getSelection: () => "",
        onSelectionChange: () => () => {},
        bufferText: () => "",
        dispose: () => {
          disposed += 1;
        },
      };
      return handle;
    };
    const store = new SessionStore();
    const shelf = new ShelfController({ send: () => true, sessions: store });
    shelf.handleHello(["shelf"]);
    const shell = createShell(
      root,
      store,
      {
        onPair: () => {},
        onConnect: () => {},
        onDisconnect: () => {},
        onRetry: () => {},
        onPairAgain: () => {},
        onOpenSession: () => {},
        onLeaveSession: () => {},
        onSignOut: () => {},
        onForgetDevice: () => {},
        onKeyPress: () => {},
        onTerminalInput: () => {},
        onControlSize: () => {},
        onReleaseSize: () => {},
        onKill: () => true,
        onSpawn: () => true,
        onCompose: () => true,
        onSendDraft: () => true,
        onSendTyped: () => true,
        onSchedule: () => true,
        onScheduledList: () => true,
        onScheduledCancel: () => true,
        onGraphsRequest: () => true,
        onWatchGraph: () => true,
        onUnwatchGraph: () => true,
        onGraphControl: () => true,
        onAttachSession: (id) => attached.push(id),
        onDetachSession: (id) => detached.push(id),
      },
      { terminalFactory, shelf },
    );
    try {
      shell.showSession("s1", "smoke");
      shell.ensureTerminal("s1", 80, 24);
      const sessionHost = root.querySelector<HTMLElement>("#session-pane-host")!;
      const bodyBefore = sessionHost.firstElementChild;
      const termBefore = root.querySelector<HTMLElement>(".term-host");
      expect(bodyBefore).not.toBeNull();
      expect(termBefore).not.toBeNull();
      expect(created).toBe(1);
      expect(disposed).toBe(0);
      expect(attached).toEqual(["s1"]);
      expect(detached).toEqual([]);
      expect(root.querySelector(".session-chrome .session-title")?.textContent).toBe("smoke");

      attached.length = 0;
      detached.length = 0;

      // Switch to graphs: terminal stays mounted in the hidden pane and detaches.
      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      expect(root.querySelector<HTMLElement>("#session-pane")?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>("#graphs-pane")?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>("#pane-tab-graphs")?.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector<HTMLElement>("#pane-tab-session")?.getAttribute("aria-selected")).toBe("false");
      expect(sessionHost.firstElementChild).toBe(bodyBefore);
      expect(root.querySelector<HTMLElement>(".term-host")).toBe(termBefore);
      expect(disposed).toBe(0);
      expect(detached).toEqual(["s1"]);
      expect(attached).toEqual([]);

      // Repainting the shell while hidden keeps the terminal mounted too.
      shell.setHostLabel("updated host");
      expect(sessionHost.firstElementChild).toBe(bodyBefore);
      expect(root.querySelector<HTMLElement>(".term-host")).toBe(termBefore);
      expect(disposed).toBe(0);

      // The Files pane shows beside the same header row, terminal untouched.
      root.querySelector<HTMLElement>("#pane-tab-files")?.click();
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("files");
      expect(root.querySelector<HTMLElement>("#files-pane")?.hidden).toBe(false);
      expect(root.querySelector(".session-chrome")).not.toBeNull();
      expect(sessionHost.firstElementChild).toBe(bodyBefore);
      expect(root.querySelector<HTMLElement>(".term-host")).toBe(termBefore);
      expect(disposed).toBe(0);

      // Return to session: same DOM nodes, one coalesced re-attach.
      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("session");
      expect(root.querySelector<HTMLElement>("#session-pane")?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>("#graphs-pane")?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>("#files-pane")?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>("#pane-tab-session")?.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector<HTMLElement>("#pane-tab-graphs")?.getAttribute("aria-selected")).toBe("false");
      expect(sessionHost.firstElementChild).toBe(bodyBefore);
      expect(root.querySelector<HTMLElement>(".term-host")).toBe(termBefore);
      expect(created).toBe(1);
      expect(disposed).toBe(0);
      expect(attached).toEqual([]);

      await new Promise((resolve) => globalThis.setTimeout(resolve, 10));
      expect(attached).toEqual(["s1"]);
      expect(detached).toEqual(["s1"]);
    } finally {
      shell.dispose();
    }
  });
});
