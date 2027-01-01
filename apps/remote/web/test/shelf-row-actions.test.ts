// SPDX-License-Identifier: Apache-2.0
// Every Files list's row: no Download, Send beside the trash at finger
// size — in the sheet, on the home page and on the session page, in the
// mosaic and the list alike. The home tab asks which admitting session
// takes the file; a session surface sends straight to its open session.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { AttachPending } from "../src/attach-pending.js";
import { attachToSessionId, listSendableSessions } from "../src/session-attach.js";
import { SHELF_VIEW_KEY, renderShelfSections } from "../src/shelf.js";
import type { ShelfGridOwner } from "../src/shelf.js";
import { ShelfController } from "../src/shelf-controller.js";
import type { ShelfPageSend } from "../src/shelf-page.js";
import { homeFilesSend } from "../src/attach-wiring.js";
import { openSendPicker } from "../src/shelf-send-picker.js";
import { SessionStore } from "../src/sessions.js";

function item(overrides: Partial<ShelfItem> = {}): ShelfItem {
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

function session(id: string, status = "running"): SessionItem {
  return {
    id,
    name: id === "s1" ? "build" : id,
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status,
    kind: "agent",
    lastOutputAt: 1793100000_000,
  };
}

/** Lucide's send arrow, as the row's Send icon draws it. */
const SEND_MARK = "m21.854 2.147";
/** The paperclip the viewer-only Attach button draws: never in the row. */
const PAPERCLIP_MARK = "8.485 8.485";
/** Lucide's trash, as both Delete buttons draw it. */
const TRASH_MARK = "M3 6h18";

function gridOwner(canSend: boolean, seen: { sent: ShelfItem[]; deleted: string[] }): ShelfGridOwner {
  return {
    blobUrl: () => null,
    isYours: () => false,
    onDelete: (deleted) => {
      seen.deleted.push(deleted.file_id);
    },
    isDeletePending: () => false,
    canSend: () => canSend,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.removeItem(SHELF_VIEW_KEY);
});

/** The row's two buttons, read back for every surface below. */
function rowButtons(holder: Element): { send: HTMLButtonElement; del: HTMLButtonElement } {
  const send = holder.querySelector<HTMLButtonElement>("button.shelf-send");
  const del = holder.querySelector<HTMLButtonElement>("button.shelf-del");
  expect(send).not.toBeNull();
  expect(del).not.toBeNull();
  return { send: send!, del: del! };
}

describe("row actions in the sheet", () => {
  for (const mode of ["mosaic", "list"] as const) {
    it(`shows Send beside the trash and no Download in ${mode}`, () => {
      const seen = { sent: [] as ShelfItem[], deleted: [] as string[] };
      const sent: ShelfItem[] = [];
      const sections = renderShelfSections(gridOwner(true, seen), [item()], {
        onTap: () => {},
        onSend: (picked) => {
          sent.push(picked);
        },
      });
      const host = document.createElement("div");
      host.className = mode === "list" ? "shelf-sections shelf-list" : "shelf-sections";
      host.append(...sections);
      document.body.append(host);
      const holder = host.querySelector('.shelf-item[data-file-id="f1"]');
      expect(holder).not.toBeNull();
      // Download lives in the viewer now, never in the row.
      expect(holder?.querySelector(".shelf-download")).toBeNull();
      const { send, del } = rowButtons(holder!);
      // Send uses the send icon, never the viewer-only paperclip.
      expect(send.innerHTML).toContain(SEND_MARK);
      expect(send.innerHTML).not.toContain(PAPERCLIP_MARK);
      expect(send.title).toBe("Send gradient.png to session");
      expect(send.getAttribute("aria-label")).toBe("Send gradient.png to session");
      expect(send.hidden).toBe(false);
      // The trash keeps its icon and its names.
      expect(del.innerHTML).toContain(TRASH_MARK);
      expect(del.title).toBe("Delete gradient.png");
      expect(del.getAttribute("aria-label")).toBe("Delete gradient.png");
      // Both ride one actions row under the cell, Send first.
      const actions = holder?.querySelector(".shelf-actions");
      expect(actions).not.toBeNull();
      expect(actions?.querySelector("button.shelf-send")).toBe(send);
      expect(actions?.querySelector("button.shelf-del")).toBe(del);
      expect(holder?.querySelector(".shelf-cell")?.nextElementSibling).toBe(actions);
      // A tap reaches its own handler with the row's file.
      send.click();
      expect(sent.map((row) => row.file_id)).toEqual(["f1"]);
      del.click();
      expect(seen.deleted).toEqual(["f1"]);
    });

    it(`hides Send in ${mode} with no session that admits it`, () => {
      const seen = { sent: [] as ShelfItem[], deleted: [] as string[] };
      const sections = renderShelfSections(gridOwner(false, seen), [item()], {
        onTap: () => {},
        onSend: () => {
          throw new Error("hidden Send must not fire");
        },
      });
      const host = document.createElement("div");
      host.className = mode === "list" ? "shelf-sections shelf-list" : "shelf-sections";
      host.append(...sections);
      document.body.append(host);
      const holder = host.querySelector('.shelf-item[data-file-id="f1"]');
      const { send, del } = rowButtons(holder!);
      expect(send.hidden).toBe(true);
      // The trash stays: delete needs no session.
      expect(del.hidden).toBe(false);
      expect(holder?.querySelector(".shelf-download")).toBeNull();
    });
  }

  it("gives both buttons a 44 px box with a 12 px gap, borderless", () => {
    const styles = readFileSync(join(process.cwd(), "apps/remote/web/src/styles.css"), "utf8");
    // One shared rule sizes both buttons; the hidden Send leaves the flow.
    expect(styles).toMatch(/\.shelf-send,\s*\.shelf-delete\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
    expect(styles).toMatch(/\.shelf-send\[hidden\]\s*\{\s*display:\s*none/);
    expect(styles).toMatch(/\.shelf-actions\s*\{[^}]*gap:\s*0\.75rem/s);
    expect(styles).not.toContain(".shelf-download");
  });
});

describe("row actions on the pages", () => {
  function pageHarness(send: ShelfPageSend | null, attach: { canAttach: () => boolean; onAttach: (item: ShelfItem) => void } | undefined) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const sent: string[] = [];
    const sessions = new SessionStore();
    const shelf = new ShelfController({
      send: (data) => {
        sent.push(data);
        return true;
      },
      sessions,
    });
    shelf.handleHello(["shelf"]);
    sessions.replace([session("s1")]);
    shelf.handleList({ req: null, id: "s1", items: [item()] });
    shelf.mountPage(root, () => "s1", attach, send);
    return { root, shelf, sent };
  }

  for (const mode of ["mosaic", "list"] as const) {
    it(`home page ${mode}: no Download, Send opens the chooser, trash deletes`, () => {
      localStorage.setItem(SHELF_VIEW_KEY, mode);
      const picked: ShelfItem[] = [];
      const send: ShelfPageSend = {
        canSend: () => true,
        onSend: (row) => {
          picked.push(row);
        },
      };
      const { root, sent } = pageHarness(send, undefined);
      try {
        expect(root.querySelector(".shelf-page")).not.toBeNull();
        expect(root.querySelector(".shelf-sections")?.classList.contains("shelf-list")).toBe(
          mode === "list",
        );
        const holder = root.querySelector('.shelf-item[data-file-id="f1"]');
        expect(holder?.querySelector(".shelf-download")).toBeNull();
        const { send: sendBtn, del } = rowButtons(holder!);
        expect(sendBtn.hidden).toBe(false);
        sendBtn.click();
        expect(picked.map((row) => row.file_id)).toEqual(["f1"]);
        del.click();
        expect(
          sent
            .map((line) => JSON.parse(line) as { t: string })
            .filter((frame) => frame.t === "shelf_delete"),
        ).toHaveLength(1);
      } finally {
        document.body.innerHTML = "";
      }
    });

    it(`session page ${mode}: Send targets the open session directly`, () => {
      localStorage.setItem(SHELF_VIEW_KEY, mode);
      const attached: ShelfItem[] = [];
      const { root } = pageHarness(null, {
        canAttach: () => true,
        onAttach: (row) => {
          attached.push(row);
        },
      });
      try {
        const holder = root.querySelector('.shelf-item[data-file-id="f1"]');
        expect(holder?.querySelector(".shelf-download")).toBeNull();
        const { send: sendBtn } = rowButtons(holder!);
        expect(sendBtn.hidden).toBe(false);
        sendBtn.click();
        expect(attached.map((row) => row.file_id)).toEqual(["f1"]);
      } finally {
        document.body.innerHTML = "";
      }
    });

    it(`session page ${mode}: Send hides while the session admits nothing`, () => {
      localStorage.setItem(SHELF_VIEW_KEY, mode);
      const { root } = pageHarness(null, {
        canAttach: () => false,
        onAttach: () => {
          throw new Error("hidden Send must not fire");
        },
      });
      try {
        const holder = root.querySelector('.shelf-item[data-file-id="f1"]');
        const { send: sendBtn, del } = rowButtons(holder!);
        expect(sendBtn.hidden).toBe(true);
        expect(del.hidden).toBe(false);
      } finally {
        document.body.innerHTML = "";
      }
    });
  }
});

describe("home session chooser", () => {
  function attachHarness(openId: string | null, ids: { id: string; status: string }[]) {
    const store = new SessionStore();
    store.replace(ids.map((row) => session(row.id, row.status)));
    const written: { text: string; id: string }[] = [];
    const target = {
      openId,
      isGuest: false,
      attached: false,
      status: (id: string) => store.get(id)?.status ?? null,
    };
    const attachments = new AttachPending({
      target: () => target,
      write: (text, id) => written.push({ text, id }),
    });
    return { store, attachments, written, target };
  }

  it("lists the running sessions, skipping the exited ones", () => {
    const { store, attachments } = attachHarness("s1", [
      { id: "s1", status: "running" },
      { id: "s2", status: "running" },
      { id: "gone", status: "exited" },
    ]);
    // The open session counts through offers(); the others through the
    // same status rule, queued until their terminal attaches.
    expect(listSendableSessions(store, attachments).map((row) => row.id)).toEqual(["s1", "s2"]);
    const home = attachHarness(null, [
      { id: "s1", status: "running" },
      { id: "gone", status: "exited" },
    ]);
    expect(listSendableSessions(home.store, home.attachments).map((row) => row.id)).toEqual([
      "s1",
    ]);
    const empty = attachHarness(null, []);
    expect(listSendableSessions(empty.store, empty.attachments)).toEqual([]);
  });

  it("opens the chooser and sends the file to the chosen session", () => {
    const { store, attachments, written, target } = attachHarness(null, [
      { id: "s1", status: "running" },
      { id: "s2", status: "running" },
    ]);
    const shown: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    openSendPicker(host, {
      item: item(),
      sessions: listSendableSessions(store, attachments),
      onPick: (sessionId) => {
        attachToSessionId(
          { route: { openId: null }, attachments, showSession: () => shown.push(sessionId) },
          sessionId,
          "f1",
          "gradient.png",
        );
      },
    });
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe("Send gradient.png to session");
    const rows = [...host.querySelectorAll<HTMLButtonElement>(".send-picker-row")];
    expect(rows.map((row) => row.dataset["sessionId"])).toEqual(["s1", "s2"]);
    rows[1]!.click();
    // The file queues for the chosen session through the attach flow, and
    // the surface shows that session; nothing is typed until it attaches.
    expect(shown).toEqual(["s2"]);
    expect(attachments.has("f1")).toBe(true);
    expect(written).toEqual([]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    // Once the terminal attaches, the queue flushes the same text.
    target.attached = true;
    target.openId = "s2";
    attachments.flush("s2");
    expect(written).toEqual([{ text: "Attachment: gradient.png ", id: "f1" }]);
  });

  it("shows the home Send while a session admits attachments, hides it with none", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const live = attachHarness(null, [{ id: "s1", status: "running" }]);
    const send = homeFilesSend({
      store: live.store,
      attachments: live.attachments,
      openSession: () => {},
      host,
    });
    expect(send.canSend("f1")).toBe(true);
    const gone = attachHarness(null, [{ id: "gone", status: "exited" }]);
    const hide = homeFilesSend({
      store: gone.store,
      attachments: gone.attachments,
      openSession: () => {},
      host,
    });
    expect(hide.canSend("f1")).toBe(false);
  });

  it("sends the home row through the chooser into the attach queue", () => {
    const { store, attachments, written, target } = attachHarness(null, [
      { id: "s1", status: "running" },
      { id: "s2", status: "running" },
    ]);
    const opened: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const send = homeFilesSend({
      store,
      attachments,
      openSession: (id) => opened.push(id),
      host,
    });
    send.onSend(item());
    const rows = [...host.querySelectorAll<HTMLButtonElement>(".send-picker-row")];
    expect(rows.map((row) => row.dataset["sessionId"])).toEqual(["s1", "s2"]);
    rows[0]!.click();
    // The chooser opens the picked session and queues the file there;
    // nothing is typed until that session's terminal attaches.
    expect(opened).toEqual(["s1"]);
    expect(attachments.has("f1")).toBe(true);
    expect(written).toEqual([]);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    target.attached = true;
    target.openId = "s1";
    attachments.flush("s1");
    expect(written).toEqual([{ text: "Attachment: gradient.png ", id: "f1" }]);
  });

  it("sends a host-pathed image from home as a bracketed paste", () => {
    const { store, attachments, written, target } = attachHarness(null, [
      { id: "s1", status: "running" },
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    const send = homeFilesSend({
      store,
      attachments,
      openSession: () => {},
      host,
    });
    send.onSend(item({ path: "/home/u/shelf/gradient.png", mime: "image/png" }));
    host.querySelector<HTMLButtonElement>(".send-picker-row")?.click();
    target.attached = true;
    target.openId = "s1";
    attachments.flush("s1");
    expect(written).toEqual([{ text: "\x1b[200~/home/u/shelf/gradient.png\x1b[201~", id: "f1" }]);
  });

  it("closes the chooser without sending on Cancel and on Escape", () => {
    const { store, attachments } = attachHarness(null, [{ id: "s1", status: "running" }]);
    let picks = 0;
    const host = document.createElement("div");
    document.body.append(host);
    const first = openSendPicker(host, {
      item: item(),
      sessions: listSendableSessions(store, attachments),
      onPick: () => {
        picks += 1;
      },
    });
    host.querySelector<HTMLButtonElement>(".send-picker-cancel")?.click();
    expect(picks).toBe(0);
    openSendPicker(host, {
      item: item(),
      sessions: listSendableSessions(store, attachments),
      onPick: () => {
        picks += 1;
      },
    });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(picks).toBe(0);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    first.close();
  });
});
