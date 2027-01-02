// SPDX-License-Identifier: Apache-2.0
// "Attach to session" in the Files viewer: it types the shelf reference
// into the open session, submits nothing, closes the viewer and shows the
// session. It is absent on the home, for a guest, and once the session has
// ended or gone. The session side's rule is tested on its own too.
import { afterEach, describe, expect, it } from "vitest";
import { AttachPending } from "../src/attach-pending.js";
import { createShell } from "../src/app.js";
import type { Shell, ShellCallbacks } from "../src/app.js";
import { HOME_TAB_KEY } from "../src/graph-route.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { sessionAttach } from "../src/session-attach.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore } from "../src/sessions.js";

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "gradient.png",
    mime: "image/png",
    size: 4096,
    caption: null,
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

function session(id: string, name: string, status: SessionItem["status"] = "running"): SessionItem {
  return {
    id,
    name,
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status,
    kind: "agent",
    lastOutputAt: 1793100000_000,
  };
}

/** Every callback the shell takes; key bytes are recorded as text. */
function callbacks(typed: string[]): ShellCallbacks {
  return {
    onPair: () => {},
    onConnect: () => {},
    onDisconnect: () => {},
    onRetry: () => {},
    onPairAgain: () => {},
    onOpenSession: () => {},
    onLeaveSession: () => {},
    onSignOut: () => {},
    onForgetDevice: () => {},
    onKeyPress: (bytes) => {
      typed.push(new TextDecoder().decode(bytes));
    },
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
    onGraphsRequest: () => {},
    onWatchGraph: () => {},
    onUnwatchGraph: () => {},
    onGraphControl: () => true,
  };
}

interface AttachHarness {
  root: HTMLDivElement;
  sessions: SessionStore;
  shelf: ShelfController;
  shell: Shell;
  sent: string[];
  typed: string[];
}

function attachHarness(): AttachHarness {
  localStorage.removeItem(HOME_TAB_KEY);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sessions = new SessionStore();
  const sent: string[] = [];
  const typed: string[] = [];
  const shelf = new ShelfController({
    send: (data) => {
      sent.push(data);
      return true;
    },
    sessions,
  });
  const shell = createShell(root, sessions, callbacks(typed), { shelf });
  return { root, sessions, shelf, shell, sent, typed };
}

afterEach(() => {
  document.body.innerHTML = "";
});

/** Let the zero-delay timers that re-attach and type run. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Open the Files viewer on the first cell of the open Files page. */
function openViewerOnFirstCell(root: HTMLElement): HTMLElement {
  root.querySelector<HTMLButtonElement>(".shelf-cell")?.click();
  const viewer = document.querySelector<HTMLElement>("#shelf-viewer");
  expect(viewer).not.toBeNull();
  return viewer!;
}

describe("Attach to session in a session's Files viewer", () => {
  it("types the reference once with no newline, submits nothing, closes and shows the session", async () => {
    const h = attachHarness();
    h.sessions.replace([session("s1", "build")]);
    h.shelf.handleHello(["shelf", "shelf_upload"]);
    h.shell.showSession("s1", "build");
    h.root.querySelector<HTMLElement>("#pane-tab-files")?.click();
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem()] });
    h.typed.length = 0;

    const viewer = openViewerOnFirstCell(h.root);
    const attach = viewer.querySelector<HTMLButtonElement>("#shelf-attach");
    expect(attach?.textContent).toBe("Attach to session");
    expect(attach?.hidden).toBe(false);
    attach?.click();
    await tick();

    expect(document.querySelector("#shelf-viewer")).toBeNull();
    expect(h.typed).toEqual(["Attachment: gradient.png "]);
    expect(h.sent.some((frame) => frame.includes("shelf_put"))).toBe(false);
    expect(h.root.querySelector<HTMLElement>("#session-pane")?.hidden).toBe(false);
    h.shell.dispose();
  });

  it("is absent on the home, where there is no session", () => {
    // The Files tab is the phone layout: the test window reports a wide
    // viewport with a fine pointer, which would hide the tab switch for
    // the computer column instead.
    const realMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof globalThis.matchMedia;
    const h = attachHarness();
    h.sessions.replace([session("s1", "build")]);
    h.shelf.handleHello(["shelf", "shelf_upload"]);
    h.shell.showSessions();
    h.root.querySelector<HTMLButtonElement>('[data-tab="files"]')?.click();
    h.shelf.handleList({ req: null, id: "s1", items: [shelfItem()] });

    const viewer = openViewerOnFirstCell(h.root);
    expect(viewer.querySelector("#shelf-attach")).toBeNull();
    expect(viewer.querySelector("#shelf-download")).not.toBeNull();
    h.shell.dispose();
    globalThis.matchMedia = realMatchMedia;
  });
});

describe("sessionAttach, the session side of the button", () => {
  const item = shelfItem({ path: "/home/u/shelf/gradient.png" });

  /**
   * The route's attach event is modelled by `showSession`: the session
   * pane shows, the terminal attaches, and only then may text be written.
   */
  function attachFor(openId: string | null, isGuest: boolean, store: SessionStore) {
    const typed: string[] = [];
    const shown = { count: 0 };
    let attached = false;
    const attachments = new AttachPending({
      target: () => ({
        openId,
        isGuest,
        attached,
        status: (id) => store.get(id)?.status ?? null,
      }),
      write: (text) => typed.push(text),
    });
    const attach = sessionAttach({
      route: { openId },
      attachments,
      showSession: () => {
        shown.count += 1;
        attached = true;
      },
    });
    return { canAttach: attach.canAttach, onAttach: attach.onAttach, typed, shown };
  }

  it("offers the button for a running session the viewer can write to", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build")]);
    expect(attachFor("s1", false, store).canAttach()).toBe(true);
  });

  it("hides the button for a guest, with no session open, or for an ended session", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build"), session("s2", "old", "exited")]);
    expect(attachFor("s1", true, store).canAttach()).toBe(false);
    expect(attachFor(null, false, store).canAttach()).toBe(false);
    expect(attachFor("s2", false, store).canAttach()).toBe(false);
  });

  it("hides the button once the session has been removed", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build")]);
    store.remove("s1");
    expect(attachFor("s1", false, store).canAttach()).toBe(false);
  });

  it("shows the session, then writes the image path as its own bracketed paste", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build")]);
    const probe = attachFor("s1", false, store);
    probe.onAttach(item);
    expect(probe.shown.count).toBe(1);
    expect(probe.typed).toEqual(["\x1b[200~/home/u/shelf/gradient.png\x1b[201~"]);
  });

  it("writes the Attachment text for a non-image file with a host path", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build")]);
    const probe = attachFor("s1", false, store);
    probe.onAttach(shelfItem({ path: "/home/u/shelf/notes.txt", mime: "text/plain", name: "notes.txt" }));
    expect(probe.shown.count).toBe(1);
    expect(probe.typed).toEqual(["Attachment: /home/u/shelf/notes.txt "]);
  });

  it("writes today's text when the host sends no path", () => {
    const store = new SessionStore();
    store.replace([session("s1", "build")]);
    const probe = attachFor("s1", false, store);
    probe.onAttach(shelfItem());
    expect(probe.shown.count).toBe(1);
    expect(probe.typed).toEqual(["Attachment: gradient.png "]);
  });
});
