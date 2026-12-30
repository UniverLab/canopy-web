// SPDX-License-Identifier: Apache-2.0
// The owner's tunnel screen: the ports list, opening a page whose
// absolute-path assets load through the tunnel, in-page navigation,
// and closing the screen closing the tunnel. Guests never get a screen.
import { describe, expect, it } from "vitest";
import { SessionRoute } from "../src/session-route.js";
import { createFakeTunnel, FAKE_TUNNEL_PORT } from "../src/fake-tunnel.js";
import { WebView } from "../src/web-view.js";

interface Harness {
  root: HTMLElement;
  view: WebView;
  delivered: unknown[];
  sent: () => Record<string, unknown>[];
  cleanup: () => void;
}

function setup(): Harness {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const delivered: unknown[] = [];
  const raw: string[] = [];
  const fake = createFakeTunnel((frame) => {
    delivered.push(frame);
  });
  const view = new WebView({
    send: (data) => {
      raw.push(data);
      fake.handle(JSON.parse(data));
      return true;
    },
  });
  return {
    root,
    view,
    delivered,
    sent: () => raw.map((entry) => JSON.parse(entry) as Record<string, unknown>),
    cleanup: () => {
      view.unmount();
      root.remove();
    },
  };
}

/** Pump the fake's answers into the screen until the fetches settle. */
async function settle(harness: Harness): Promise<void> {
  for (let round = 0; round < 25; round += 1) {
    for (const frame of harness.delivered.splice(0)) {
      harness.view.handleFrame(frame);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  for (const frame of harness.delivered.splice(0)) {
    harness.view.handleFrame(frame);
  }
}

function frameTypes(harness: Harness): string[] {
  return harness.sent().map((frame) => String(frame.t));
}

describe("the tunnel screen", () => {
  it("lists the forwarded ports", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      expect(frameTypes(harness)).toContain("tunnel_ports");
      await settle(harness);
      expect(harness.root.querySelector(".web-row")?.textContent).toContain(`127.0.0.1:${FAKE_TUNNEL_PORT}`);
    } finally {
      harness.cleanup();
    }
  });

  it("opens a port and renders the page with absolute-path assets inlined", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.root.querySelector<HTMLButtonElement>(".web-open")?.click();
      await settle(harness);
      // The open round-trip and the page fetch went out on the tunnel.
      expect(frameTypes(harness)).toContain("tunnel_open");
      const gets = harness.sent().filter((frame) => frame.t === "http_req");
      expect(gets.map((frame) => frame.path)).toContain("/");
      const frame = harness.root.querySelector<HTMLIFrameElement>("iframe.web-frame");
      expect(frame).not.toBeNull();
      // Sandboxed with scripts, but opaque: no same-origin, so the page
      // shares nothing with the Remote (no storage, no cookies).
      expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
      expect(frame?.getAttribute("src")).toBeNull();
      const srcdoc = frame?.getAttribute("srcdoc") ?? "";
      expect(srcdoc).toContain("from the tunnel");
      // The stylesheet came through the tunnel and was inlined; the
      // background it references Resolve through the tunnel too.
      expect(srcdoc).toContain("color:red");
      expect(srcdoc).not.toContain('href="/style.css"');
      expect(srcdoc).not.toContain('src="/img.png"');
      expect(srcdoc).not.toContain('src="/app.js"');
      expect(srcdoc).not.toContain("/bg.png");
      // The in-page navigation hook is in the document.
      expect(srcdoc).toContain("tunnel-nav");
    } finally {
      harness.cleanup();
    }
  });

  it("inlines srcset candidates and inline-style urls through the tunnel", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      await settle(harness);
      const srcdoc = harness.root.querySelector("iframe.web-frame")?.getAttribute("srcdoc") ?? "";
      expect(srcdoc).not.toContain('srcset="/photo.png');
      expect(srcdoc).not.toContain("url(/bg.png)");
      // Both candidates ride the tunnel with their descriptors intact.
      expect(srcdoc).toMatch(/srcset="(blob:|data:)[^"]* 1x, (blob:|data:)[^"]* 2x"/);
      expect(srcdoc).toMatch(/style="background:url\((&quot;|")(blob:|data:)/);
    } finally {
      harness.cleanup();
    }
  });

  it("a Refresh while opening still opens the page", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      harness.view.requestPorts();
      await settle(harness);
      expect(harness.root.querySelector("iframe.web-frame")?.getAttribute("srcdoc") ?? "").toContain(
        "from the tunnel",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("navigates in-page through the same forward", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      await settle(harness);
      const frame = harness.root.querySelector<HTMLIFrameElement>("iframe.web-frame");
      expect(frame?.getAttribute("srcdoc") ?? "").toContain("from the tunnel");
      // A tap inside the page posts its path; the screen fetches it.
      const event = new MessageEvent("message", {
        // The source must be the page's own frame, never a stranger.
        source: frame?.contentWindow,
        data: { t: "tunnel-nav", path: "/about" },
      });
      window.dispatchEvent(event);
      await settle(harness);
      const gets = harness.sent().filter((frame) => frame.t === "http_req");
      expect(gets.map((frame) => frame.path)).toContain("/about");
      expect(harness.root.querySelector("iframe.web-frame")?.getAttribute("srcdoc") ?? "").toContain(
        "about the tunnel",
      );
    } finally {
      harness.cleanup();
    }
  });

  it("ignores tunnel-nav posts from a foreign source", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      await settle(harness);
      const before = harness.sent().filter((frame) => frame.t === "http_req").length;
      window.dispatchEvent(
        new MessageEvent("message", { source: null, data: { t: "tunnel-nav", path: "/about" } }),
      );
      await settle(harness);
      expect(harness.sent().filter((frame) => frame.t === "http_req")).toHaveLength(before);
    } finally {
      harness.cleanup();
    }
  });

  it("closing the screen closes the tunnel and shows the list again", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      await settle(harness);
      expect(harness.root.querySelector("iframe.web-frame")).not.toBeNull();
      harness.root.querySelector<HTMLButtonElement>(".web-close")?.click();
      await settle(harness);
      const closes = harness.sent().filter((frame) => frame.t === "tunnel_close");
      expect(closes).toHaveLength(1);
      expect(closes[0]?.port).toBe(FAKE_TUNNEL_PORT);
      expect(harness.root.querySelector("iframe.web-frame")).toBeNull();
      expect(harness.root.querySelector(".web-list")).not.toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it("shows a refused open instead of a page", async () => {
    const harness = setup();
    try {
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.openPortView(9999);
      await settle(harness);
      expect(harness.root.querySelector("iframe.web-frame")).toBeNull();
      expect(harness.root.querySelector(".web-error")?.textContent ?? "").toContain("9999");
    } finally {
      harness.cleanup();
    }
  });
});

describe("the tunnel screen and the guest", () => {
  function routeHarness(guest: boolean): { route: SessionRoute; sent: () => Record<string, unknown>[] } {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const raw: string[] = [];
    const route = new SessionRoute(
      root,
      {
        terminalFactory: () => {
          throw new Error("never mounted in this test");
        },
        shelf: null,
        guest,
      },
      {
        onKeyPress: () => {},
        onTerminalInput: () => {},
        onControlSize: () => {},
        onReleaseSize: () => {},
        onKill: () => true,
        onLeaveSession: () => {},
        onAttach: () => {},
        onDetach: () => {},
        onTunnelSend: (data) => {
          raw.push(data);
          return true;
        },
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
    return { route, sent: () => raw.map((entry) => JSON.parse(entry) as Record<string, unknown>) };
  }

  it("mounts the screen only when the viewer is not a guest", () => {
    const guest = routeHarness(true);
    expect(guest.route.webView).toBeNull();
    guest.route.dispose();
    const owner = routeHarness(false);
    expect(owner.route.webView).not.toBeNull();
    owner.route.dispose();
    document.body.innerHTML = "";
  });

  it("leaving the session closes an open tunnel", async () => {
    const { route, sent } = routeHarness(false);
    try {
      route.open("s1", "smoke");
      route.webView?.openPortView(FAKE_TUNNEL_PORT);
      // The open's tunnel_close must go out even with no slot mounted.
      route.leave();
      expect(sent().filter((frame) => frame.t === "tunnel_close")).toHaveLength(1);
    } finally {
      route.dispose();
      document.body.innerHTML = "";
    }
  });
});

describe("the tunnel screen on an old host", () => {
  it("names the update instead of loading forever or an empty list", () => {
    const harness = setup();
    try {
      harness.view.handleHello([]);
      harness.view.mount(harness.root);
      // Nothing goes out: the host never offered the tunnel.
      expect(harness.sent().filter((frame) => frame.t === "tunnel_ports")).toHaveLength(0);
      expect(harness.root.querySelector(".web-update")?.textContent).toContain("Update Canopy");
      expect(harness.root.querySelector(".web-empty")).toBeNull();
      expect(harness.root.querySelector(".web-loading")).toBeNull();
      expect(harness.root.querySelector(".web-row")).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it("drops an open page for the update message when the host turns out old", () => {
    const harness = setup();
    try {
      harness.view.handleHello(["tunnel"]);
      harness.view.mount(harness.root);
      harness.view.openPortView(FAKE_TUNNEL_PORT);
      expect(harness.root.querySelector(".web-screen")).not.toBeNull();
      harness.view.handleHello([]);
      expect(harness.root.querySelector(".web-update")?.textContent).toContain("Update Canopy");
      expect(harness.root.querySelector(".web-screen")).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it("lists ports once the host speaks the tunnel", async () => {
    const harness = setup();
    try {
      harness.view.handleHello(["tunnel"]);
      harness.view.mount(harness.root);
      expect(harness.sent().filter((frame) => frame.t === "tunnel_ports")).toHaveLength(1);
      await settle(harness);
      expect(harness.root.querySelector(".web-update")).toBeNull();
      expect(harness.root.querySelector(".web-row")?.textContent).toContain(`127.0.0.1:${FAKE_TUNNEL_PORT}`);
    } finally {
      harness.cleanup();
    }
  });

  it("keeps the no-ports message when the tunnel offers nothing", async () => {
    const harness = setup();
    try {
      harness.view.handleHello(["tunnel"]);
      harness.view.mount(harness.root);
      await settle(harness);
      harness.view.handleFrame({ t: "tunnel_list", req: "stale", ports: [] });
      expect(harness.root.querySelector(".web-update")).toBeNull();
      expect(harness.root.querySelector(".web-empty")?.textContent).toContain("No forwarded ports");
    } finally {
      harness.cleanup();
    }
  });
});
