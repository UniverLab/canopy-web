// SPDX-License-Identifier: Apache-2.0
// The visible session stays attached: mounting attaches once, hiding the
// page detaches, showing it reattaches for a fresh snapshot, and two
// quick toggles send one attach. The list itself needs no attach.
import { afterEach, describe, expect, it } from "vitest";
import { createChannelHandler } from "../src/channel.js";
import { b64encode } from "../src/crypto.js";
import { parseSessions } from "../src/protocol.js";
import { SessionController } from "../src/session.js";
import { SessionRoute } from "../src/session-route.js";
import { renderSessions, SessionStore } from "../src/sessions.js";
import { textOf } from "./fakes.js";

function setVisible(visible: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

function snapshotFrames(id: string, seq: number, text: string): unknown[] {
  const raw = new TextEncoder().encode(text);
  const cut = Math.min(3, raw.length);
  return [
    { t: "snapshot", id, cols: 80, rows: 24, seq, data: b64encode(raw.slice(0, cut)) },
    { t: "snapshot_more", id, data: b64encode(raw.slice(cut)), last: true },
  ];
}

interface Harness {
  route: SessionRoute;
  sent: () => unknown[];
  hostSend: (frame: unknown) => void;
  painted: () => string;
  paints: () => number;
}

function setup(): Harness {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const raw: string[] = [];
  let chunks: Uint8Array[] = [];
  let paints = 0;
  const controller = new SessionController({
    send: (data) => {
      raw.push(data);
      return true;
    },
    terminal: () => ({
      write: (data) => chunks.push(data),
      clear: () => {
        paints += 1;
        chunks = [];
      },
    }),
  });
  const store = new SessionStore();
  const route = new SessionRoute(
    root,
    {
      terminalFactory: () => {
        throw new Error("never mounted in this test");
      },
      shelf: null,
    },
    {
      onKeyPress: () => {},
      onTerminalInput: () => {},
      onControlSize: () => {},
      onReleaseSize: () => {},
      onKill: () => true,
      onLeaveSession: () => {},
      onAttach: (id) => controller.open(id),
      onDetach: () => controller.close(),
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
  const frames = createChannelHandler({
    onSnapshot: (snapshot) => controller.handleSnapshot(snapshot),
    onFrame: (frame) => {
      const sessions = parseSessions(frame);
      if (sessions) {
        store.replace(sessions);
      }
    },
  });
  return {
    route,
    sent: () => raw.map((entry) => JSON.parse(entry) as unknown),
    hostSend: (frame) => frames.push(JSON.stringify(frame)),
    painted: () => textOf(chunks),
    paints: () => paints,
  };
}

afterEach(() => {
  setVisible(true);
  document.body.innerHTML = "";
});

describe("visible-session attach", () => {
  it("mounting attaches once", () => {
    const h = setup();
    h.route.open("s1", "s1");
    expect(h.sent()).toEqual([]);
    h.route.render();
    expect(h.sent()).toEqual([{ t: "attach", id: "s1" }]);
    h.route.dispose();
  });

  it("hiding detaches and showing reattaches for a fresh snapshot", async () => {
    const h = setup();
    h.route.open("s1", "s1");
    h.route.render();
    for (const frame of snapshotFrames("s1", 7, "hello")) {
      h.hostSend(frame);
    }
    expect(h.painted()).toBe("hello");

    setVisible(false);
    expect(h.sent()).toContainEqual({ t: "detach", id: "s1" });

    setVisible(true);
    await flush();
    expect(h.sent().filter((frame) => (frame as { t: string }).t === "attach")).toHaveLength(2);
    for (const frame of snapshotFrames("s1", 8, "hello again")) {
      h.hostSend(frame);
    }
    expect(h.paints()).toBe(2);
    expect(h.painted()).toBe("hello again");
    h.route.dispose();
  });

  it("two quick toggles produce one attach", async () => {
    const h = setup();
    h.route.open("s1", "s1");
    h.route.render();
    const mounted = h.sent().length;
    setVisible(false);
    setVisible(true);
    setVisible(false);
    setVisible(true);
    await flush();
    const attaches = h.sent().slice(mounted).filter((frame) => (frame as { t: string }).t === "attach");
    expect(attaches).toEqual([{ t: "attach", id: "s1" }]);
    h.route.dispose();
  });

  it("leaving the route detaches", () => {
    const h = setup();
    h.route.open("s1", "s1");
    h.route.render();
    h.route.leave();
    expect(h.sent()).toContainEqual({ t: "detach", id: "s1" });
  });

  it("visibilitychange while the session pane is hidden stays detached", async () => {
    const h = setup();
    h.route.open("s1", "s1");
    h.route.render();
    expect(h.sent()).toEqual([{ t: "attach", id: "s1" }]);

    h.route.setPaneVisible(false);
    expect(h.sent()).toEqual([{ t: "attach", id: "s1" }, { t: "detach", id: "s1" }]);

    setVisible(false);
    setVisible(true);
    await flush();
    expect(h.sent()).toEqual([{ t: "attach", id: "s1" }, { t: "detach", id: "s1" }]);
    h.route.dispose();
  });

  it("the sessions list works from metadata and never attaches", () => {
    const h = setup();
    h.hostSend({
      t: "sessions",
      req: "r1",
      items: [{ id: "s1", name: "build", cli: "muse", status: "running" }],
    });
    expect(h.sent()).toEqual([]);
    const root = document.createElement("div");
    renderSessions(
      root,
      [{ id: "s1", name: "build", cli: "muse", model: "", workdir: "", status: "running", kind: "agent", lastOutputAt: null }],
      Date.now(),
      { onOpen: () => {}, onNew: () => {} },
    );
    expect(root.querySelectorAll("[data-session]")).toHaveLength(1);
    expect(h.sent()).toEqual([]);
  });
});
