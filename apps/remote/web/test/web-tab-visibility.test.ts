// SPDX-License-Identifier: Apache-2.0
// The Web tab shows only while the tunnel has something to show: a
// forwarded port or an open page. It appears and disappears by itself,
// on the phone and the computer layout, without moving the active tab
// or the focus. A guest never sees it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionDesktop } from "../src/session-desktop.js";
import { SessionGraphsPane } from "../src/session-graphs-pane.js";
import { switchSessionPane } from "../src/session-pane-switch.js";
import type { SessionRoute } from "../src/session-route.js";
import type { SessionStore } from "../src/sessions.js";
import { WebView } from "../src/web-view.js";

/** Report a computer (or phone) layout to the desktop shell. */
function stubLayout(desktop: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

interface Harness {
  root: HTMLElement;
  view: WebView;
  desktop: SessionDesktop;
  pane: SessionGraphsPane;
  sessionHost: HTMLElement;
  cleanup: () => void;
}

/** A desktop shell around a real tunnel screen, owner or guest-like. */
function setup(desktopMode: boolean, guestLike: boolean): Harness {
  stubLayout(desktopMode);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const view = new WebView({ send: () => false });
  const route = { webView: guestLike ? null : view, setPaneVisible: () => {} } as unknown as SessionRoute;
  const desktop = new SessionDesktop({
    root,
    store: { list: () => [], exitCode: () => null } as unknown as SessionStore,
    getSessionRoute: () => route,
    shelf: null,
    graphsStore: null,
    getSyncView: () => undefined,
    hasSelection: () => false,
    isSessionRoute: () => true,
    onOpenSession: () => {},
    onLeaveSession: () => {},
    onOpenNew: () => {},
    isConnected: () => true,
    onLayoutMode: () => {},
    onGraphsRequest: () => {},
    onOpenGraph: () => {},
  });
  const pane = new SessionGraphsPane({
    onGraphsRequest: () => {},
    onPaneChange: (next) => {
      if (!desktop.dockPane(next)) {
        switchSessionPane(root, next);
      }
    },
    onWebToggle: () => desktop.toggleWeb(),
    onWebClose: () => desktop.closeWeb(),
    onBack: () => {},
    onClose: () => {},
  });
  desktop.adoptPane(pane);
  const hosts = pane.mount(root);
  desktop.mountChrome();
  return {
    root,
    view,
    desktop,
    pane,
    sessionHost: hosts.sessionHost,
    cleanup: () => {
      desktop.dispose();
      pane.teardown();
      view.unmount();
      root.remove();
    },
  };
}

function webTab(harness: Harness): HTMLElement | null {
  return harness.root.querySelector<HTMLElement>("#pane-tab-web");
}

/** The host's ports list, as the tunnel carries it. */
function listFrame(ports: number[]): unknown {
  return { t: "tunnel_list", req: `req-${ports.join("-") || "empty"}`, ports: ports.map((port) => ({ port })) };
}

describe("the web tab visibility", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it.each([false, true])(
    "stays hidden with no ports and no page (desktop: %s)",
    (desktopMode) => {
      const harness = setup(desktopMode, false);
      try {
        harness.view.handleFrame(listFrame([]));
        const tab = webTab(harness);
        expect(tab).not.toBeNull();
        expect(tab?.hidden).toBe(true);
        // The other tabs stay put.
        expect(harness.root.querySelector("#pane-tab-session")?.hasAttribute("hidden")).toBe(false);
        expect(harness.root.querySelector("#pane-tab-graphs")?.hasAttribute("hidden")).toBe(false);
      } finally {
        harness.cleanup();
      }
    },
  );

  it("appears for one forwarded port without moving focus or panes", () => {
    const harness = setup(false, false);
    try {
      harness.root.querySelector<HTMLElement>("#pane-tab-graphs")?.focus();
      const before = document.activeElement;
      harness.view.handleFrame(listFrame([3000]));
      expect(webTab(harness)?.hidden).toBe(false);
      expect(document.activeElement).toBe(before);
    } finally {
      harness.cleanup();
    }
  });

  it("appearing keeps the Graphs pane selected on the phone layout", () => {
    const harness = setup(false, false);
    try {
      harness.root.querySelector<HTMLElement>("#pane-tab-graphs")?.click();
      expect(harness.pane.pane).toBe("graphs");
      harness.view.handleFrame(listFrame([3000]));
      expect(webTab(harness)?.hidden).toBe(false);
      expect(harness.root.querySelector("#pane-tab-graphs")?.getAttribute("aria-selected")).toBe("true");
      expect(harness.root.querySelector("#pane-tab-session")?.getAttribute("aria-selected")).toBe("false");
    } finally {
      harness.cleanup();
    }
  });

  it("a remount with ports already listed shows the tab without a new frame", () => {
    const harness = setup(false, false);
    try {
      harness.view.handleFrame(listFrame([3000]));
      expect(webTab(harness)?.hidden).toBe(false);
      harness.pane.mount(harness.root);
      expect(webTab(harness)?.hidden).toBe(true);
      harness.desktop.mountChrome();
      expect(webTab(harness)?.hidden).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  it("appears for a port forwarded later without remounting the session", () => {
    const harness = setup(false, false);
    try {
      harness.view.handleFrame(listFrame([]));
      expect(webTab(harness)?.hidden).toBe(true);
      const marker = document.createElement("span");
      marker.id = "session-marker";
      harness.sessionHost.append(marker);
      harness.view.handleFrame(listFrame([3000]));
      expect(webTab(harness)?.hidden).toBe(false);
      // No reload: the session host kept its DOM.
      expect(harness.sessionHost.querySelector("#session-marker")).not.toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it("disappears with the last port while Web is not open", () => {
    const harness = setup(false, false);
    try {
      harness.view.handleFrame(listFrame([3000]));
      expect(webTab(harness)?.hidden).toBe(false);
      harness.view.handleFrame(listFrame([]));
      expect(webTab(harness)?.hidden).toBe(true);
      expect(harness.desktop.panelPane).toBeNull();
      expect(harness.root.querySelector("#web-overlay")).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it.each([false, true])(
    "closes its panel and returns to the session when the last port leaves while open (desktop: %s)",
    (desktopMode) => {
      const harness = setup(desktopMode, false);
      try {
        harness.view.handleFrame(listFrame([3000]));
        expect(webTab(harness)?.hidden).toBe(false);
        webTab(harness)?.click();
        expect(harness.desktop.panelPane).toBe("web");
        harness.view.handleFrame(listFrame([]));
        expect(webTab(harness)?.hidden).toBe(true);
        expect(harness.desktop.panelPane).toBeNull();
        expect(harness.root.querySelector("#web-overlay")).toBeNull();
        expect(harness.pane.pane).toBe("session");
        // Focus leaves the hidden tab: the view is back on Session — the
        // bar's tab on the computer layout, the phone tab anywhere else.
        expect(document.activeElement?.id).toBe(desktopMode ? "bar-tab-session" : "pane-tab-session");
      } finally {
        harness.cleanup();
      }
    },
  );

  it("shows for an open page with no ports, and hides when it closes", () => {
    const harness = setup(false, false);
    try {
      harness.view.openPortView(3000);
      expect(harness.view.isPageOpen).toBe(true);
      expect(webTab(harness)?.hidden).toBe(false);
      harness.view.close();
      expect(webTab(harness)?.hidden).toBe(true);
    } finally {
      harness.cleanup();
    }
  });

  it("never shows for a guest-like route with no screen", () => {
    const harness = setup(false, true);
    try {
      expect(webTab(harness)?.hidden).toBe(true);
    } finally {
      harness.cleanup();
    }
  });
});
