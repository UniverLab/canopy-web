// SPDX-License-Identifier: Apache-2.0
// The session/graphs pane switch: tabs and the edge handle move between
// panes, Escape and the back button return to the previous pane with
// focus on its heading, and Skip retires the onboarding overlay once.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ONBOARD_KEY } from "../src/swipe-pane.js";
import { SessionGraphsPane } from "../src/session-graphs-pane.js";
import { switchSessionPane } from "../src/session-pane-switch.js";
import { createShell } from "../src/app.js";
import { SessionStore } from "../src/sessions.js";
import type { TerminalFactory, TerminalHandle } from "../src/terminal.js";

describe("session graphs pane", () => {
  let root: HTMLElement;
  let changes: ("session" | "graphs")[];
  let requests: number;

  beforeEach(() => {
    localStorage.clear();
    root = document.createElement("div");
    document.body.appendChild(root);
    changes = [];
    requests = 0;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  function mountPane(): SessionGraphsPane {
    const pane = new SessionGraphsPane({
      onGraphsRequest: () => {
        requests += 1;
      },
      onPaneChange: (next) => changes.push(next),
    });
    pane.mount(root);
    return pane;
  }

  it("opens on the session pane and asks for the graphs", () => {
    const pane = mountPane();
    try {
      expect(pane.pane).toBe("session");
      expect(requests).toBe(1);
      expect(root.querySelector("#session-pane")?.hasAttribute("hidden")).toBe(false);
      expect(root.querySelector("#graphs-pane")?.hasAttribute("hidden")).toBe(true);
    } finally {
      pane.teardown();
    }
  });

  it("moves between panes through the tabs", () => {
    const pane = mountPane();
    try {
      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(changes).toEqual(["graphs"]);
      expect(pane.pane).toBe("graphs");
      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(changes).toEqual(["graphs", "session"]);
    } finally {
      pane.teardown();
    }
  });

  it("toggles through the edge handle", () => {
    const pane = mountPane();
    try {
      root.querySelector<HTMLElement>("#swipe-edge")?.click();
      expect(pane.pane).toBe("graphs");
      root.querySelector<HTMLElement>("#swipe-edge")?.click();
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("returns to the previous pane on Escape with focus on its heading", () => {
    const pane = mountPane();
    try {
      pane.setPane("graphs");
      expect(pane.goBack()).toBe(true);
      expect(pane.pane).toBe("session");
      expect(pane.goBack()).toBe(false);
      pane.setPane("graphs");
      pane.focusHeading(root);
      expect(document.activeElement?.id).toBe("graphs-pane-h");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("returns to the previous pane on popstate", () => {
    const pane = mountPane();
    try {
      pane.setPane("graphs");
      globalThis.dispatchEvent(new Event("popstate"));
      expect(pane.pane).toBe("session");
    } finally {
      pane.teardown();
    }
  });

  it("places the onboarding inside the session view between chrome and panes", () => {
    const pane = mountPane();
    try {
      const main = root.querySelector("#swipe-session-view");
      const onboard = main?.querySelector("#swipe-onboard");
      expect(onboard?.parentElement).toBe(main);
      expect(onboard?.previousElementSibling?.classList.contains("swipe-chrome")).toBe(true);
      expect(onboard?.nextElementSibling?.classList.contains("swipe-panes")).toBe(true);
    } finally {
      pane.teardown();
    }
  });

  it("shows the onboarding once and retires it on Skip", () => {
    const first = mountPane();
    try {
      expect(root.querySelector("#swipe-onboard")).not.toBeNull();
      root.querySelector<HTMLElement>("#swipe-skip")?.click();
      expect(localStorage.getItem(ONBOARD_KEY)).toBe("1");
      expect(root.querySelector("#swipe-onboard")).toBeNull();
    } finally {
      first.teardown();
    }
    const second = mountPane();
    try {
      expect(root.querySelector("#swipe-onboard")).toBeNull();
    } finally {
      second.teardown();
    }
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
    });
    const { sessionHost } = pane.mount(root);
    try {
      const sentinel = document.createElement("div");
      sentinel.id = "terminal-sentinel";
      sessionHost.appendChild(sentinel);

      const panes = root.querySelector<HTMLElement>(".swipe-panes")!;
      const sessionPane = root.querySelector<HTMLElement>("#session-pane")!;
      const graphsPane = root.querySelector<HTMLElement>("#graphs-pane")!;
      const tabSession = root.querySelector<HTMLElement>("#pane-tab-session")!;
      const tabGraphs = root.querySelector<HTMLElement>("#pane-tab-graphs")!;
      const edge = root.querySelector<HTMLElement>("#swipe-edge")!;

      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(panes.getAttribute("data-pane")).toBe("graphs");
      expect(sessionPane.hidden).toBe(true);
      expect(graphsPane.hidden).toBe(false);
      expect(tabSession.getAttribute("aria-selected")).toBe("false");
      expect(tabGraphs.getAttribute("aria-selected")).toBe("true");
      expect(edge.getAttribute("aria-label")).toBe("Show session");
      expect(sessionHost.firstElementChild).toBe(sentinel);

      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(panes.getAttribute("data-pane")).toBe("session");
      expect(sessionPane.hidden).toBe(false);
      expect(graphsPane.hidden).toBe(true);
      expect(tabSession.getAttribute("aria-selected")).toBe("true");
      expect(tabGraphs.getAttribute("aria-selected")).toBe("false");
      expect(edge.getAttribute("aria-label")).toBe("Show graphs");
      expect(sessionHost.firstElementChild).toBe(sentinel);
    } finally {
      pane.teardown();
    }
  });

  it("shell keeps terminal DOM mounted across pane switches and moves attach", async () => {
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
      { terminalFactory },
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

      attached.length = 0;
      detached.length = 0;

      // Switch to graphs: terminal stays mounted in the hidden pane and detaches.
      root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("graphs");
      expect(root.querySelector<HTMLElement>("#session-pane")?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>("#graphs-pane")?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>("#pane-tab-graphs")?.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector<HTMLElement>("#pane-tab-session")?.getAttribute("aria-selected")).toBe("false");
      expect(root.querySelector<HTMLElement>("#swipe-edge")?.getAttribute("aria-label")).toBe("Show session");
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

      // Return to session: same DOM nodes, one coalesced re-attach.
      root.querySelector<HTMLElement>("#pane-tab-session")?.click();
      expect(root.querySelector(".swipe-panes")?.getAttribute("data-pane")).toBe("session");
      expect(root.querySelector<HTMLElement>("#session-pane")?.hidden).toBe(false);
      expect(root.querySelector<HTMLElement>("#graphs-pane")?.hidden).toBe(true);
      expect(root.querySelector<HTMLElement>("#pane-tab-session")?.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector<HTMLElement>("#pane-tab-graphs")?.getAttribute("aria-selected")).toBe("false");
      expect(root.querySelector<HTMLElement>("#swipe-edge")?.getAttribute("aria-label")).toBe("Show graphs");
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
