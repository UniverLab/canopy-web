// SPDX-License-Identifier: Apache-2.0
// The session/graphs pane switch: tabs and the edge handle move between
// panes, Escape and the back button return to the previous pane with
// focus on its heading, and Skip retires the onboarding overlay once.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ONBOARD_KEY } from "../src/swipe-pane.js";
import { SessionGraphsPane } from "../src/session-graphs-pane.js";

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
});
