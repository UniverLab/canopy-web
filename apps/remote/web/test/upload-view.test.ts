// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttachPending } from "../src/attach-pending.js";
import type { ShelfHandle } from "../src/shelf-controller.js";
import { mountUploads } from "../src/upload-view.js";

function stubShelf(overrides: Partial<ShelfHandle> = {}): ShelfHandle & { started: File[][] } {
  const started: File[][] = [];
  return {
    subscribe: () => () => {},
    enabled: () => true,
    unseenTotal: () => 0,
    isOpen: () => false,
    open: () => {},
    connectionDropped: () => {},
    close: () => {},
    mountPage: () => {},
    closePage: () => {},
    setPageVisible: () => {},
    uploadEnabled: () => true,
    uploads: () => [],
    startUploads: (files) => {
      started.push(files);
    },
    cancelUpload: () => {},
    retryUpload: () => {},
    takeAttachment: () => null,
    hasFile: () => false,
    openPageFile: () => false,
    ...overrides,
    started,
  };
}

function mount(typed: string[], shelf = stubShelf(), bracketed = false): HTMLElement {
  const root = document.createElement("div");
  root.className = "session-view";
  document.body.appendChild(root);
  mountUploads({
    root,
    shelf,
    sessionId: () => "s1",
    origin: "session",
    attachments: new AttachPending({
      target: () => ({ openId: "s1", isGuest: false, attached: true, status: () => "running" }),
      write: (text) => typed.push(text),
    }),
    typeText: (text) => typed.push(text),
    bracketedPasteOn: () => bracketed,
  });
  return root;
}

function pasteEvent(text: string): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  (event as unknown as { clipboardData: unknown }).clipboardData = {
    items: [],
    getData: (type: string) => (type === "text/plain" || type === "text" ? text : ""),
  };
  return event;
}

function imagePasteEvent(file: File): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  (event as unknown as { clipboardData: unknown }).clipboardData = {
    items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
    getData: () => "",
  };
  return event;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("terminal pane text paste", () => {
  let prevClipboard: unknown;
  let hadClipboard = false;

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    if (hadClipboard) {
      Object.defineProperty(navigator, "clipboard", {
        value: prevClipboard,
        configurable: true,
        writable: true,
      });
    } else {
      delete (navigator as unknown as Record<string, unknown>)["clipboard"];
    }
  });

  it("types pasted text with no carriage return", () => {
    const typed: string[] = [];
    const root = mount(typed);
    root.dispatchEvent(pasteEvent("/resume abc123"));
    expect(typed).toEqual(["/resume abc123"]);
  });

  it("wraps the text when bracketed paste is on", () => {
    const typed: string[] = [];
    const root = mount(typed, stubShelf(), true);
    root.dispatchEvent(pasteEvent("a\nb"));
    expect(typed).toEqual(["\x1b[200~a\nb\x1b[201~"]);
  });

  it("asks once before a multiline paste without bracketed mode", () => {
    const typed: string[] = [];
    const confirm = vi.fn((): boolean => true);
    vi.stubGlobal("confirm", confirm);
    const root = mount(typed);
    root.dispatchEvent(pasteEvent("a\nb\nc"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(typed).toEqual(["a\nb\nc"]);
  });

  it("drops a declined multiline paste", () => {
    const typed: string[] = [];
    vi.stubGlobal("confirm", () => false);
    const root = mount(typed);
    root.dispatchEvent(pasteEvent("a\nb"));
    expect(typed).toEqual([]);
  });

  it("keeps starting image uploads as today, without typing", () => {
    const typed: string[] = [];
    const shelf = stubShelf();
    const root = mount(typed, shelf);
    const file = new File(["x"], "shot.png", { type: "image/png" });
    root.dispatchEvent(imagePasteEvent(file));
    expect(shelf.started).toEqual([[file]]);
    expect(typed).toEqual([]);
  });

  it("writes several finished session uploads once each when taking one repaints", () => {
    // The real takeAttachment notifies the shelf, which repaints this tray
    // synchronously; the repaint must not re-queue the uploads still waiting
    // or the flush types them a second time.
    const typed: string[] = [];
    const taken = new Set<string>();
    let finished = false;
    const tasks = [
      { id: "u1", name: "a.txt", path: "/s/a.txt" },
      { id: "u2", name: "b.txt", path: "/s/b.txt" },
    ];
    let view: { render: () => void } | null = null;
    const shelf = stubShelf({
      uploads: () =>
        tasks.map((task) => ({
          id: task.id,
          name: task.name,
          size: 1,
          status: finished ? ("done" as const) : ("uploading" as const),
          progress: finished ? 1 : 0.5,
          error: null,
          fileId: "f",
          path: task.path,
          taken: taken.has(task.id),
          origin: "session" as const,
          sessionId: "s1",
          mime: "text/plain",
          hostPath: task.path,
        })),
      takeAttachment: (id: string) => {
        if (taken.has(id)) {
          return null;
        }
        taken.add(id);
        view?.render();
        return null;
      },
    });
    const root = document.createElement("div");
    root.className = "session-view";
    const tray = document.createElement("div");
    tray.id = "upload-tray";
    root.append(tray);
    document.body.appendChild(root);
    const attachments = new AttachPending({
      target: () => ({ openId: "s1", isGuest: false, attached: true, status: () => "running" }),
      write: (text, id) => {
        typed.push(text);
        shelf.takeAttachment(id);
      },
    });
    view = mountUploads({
      root,
      shelf,
      sessionId: () => "s1",
      origin: "session",
      attachments,
      typeText: (text) => typed.push(text),
      bracketedPasteOn: () => false,
    });
    finished = true;
    view.render();
    view.render();
    expect(typed).toEqual(["Attachment: /s/a.txt ", "Attachment: /s/b.txt "]);
  });

  it("writes a finished session image with a host path as a bracketed paste", () => {
    const typed: string[] = [];
    const shelf = stubShelf({
      uploads: () => [
        {
          id: "u-img",
          name: "shot.png",
          size: 10,
          status: "done",
          progress: 1,
          error: null,
          fileId: "f1",
          path: "/home/u/shelf/shot.png",
          taken: false,
          origin: "session",
          sessionId: "s1",
          mime: "image/png",
          hostPath: "/home/u/shelf/shot.png",
        },
      ],
    });
    const root = document.createElement("div");
    root.className = "session-view";
    const tray = document.createElement("div");
    tray.id = "upload-tray";
    root.append(tray);
    document.body.appendChild(root);
    mountUploads({
      root,
      shelf,
      sessionId: () => "s1",
      origin: "session",
      attachments: new AttachPending({
        target: () => ({ openId: "s1", isGuest: false, attached: true, status: () => "running" }),
        write: (text) => typed.push(text),
      }),
      typeText: (text) => typed.push(text),
      bracketedPasteOn: () => false,
    });
    expect(typed).toEqual(["\x1b[200~/home/u/shelf/shot.png\x1b[201~"]);
  });

  it("keeps the Files chip and passes null mime when a finished image has no host path", () => {
    const attached: { id: string; path: string; mime: string | null }[] = [];
    const shelf = stubShelf({
      uploads: () => [
        {
          id: "u-old",
          name: "old.png",
          size: 10,
          status: "done",
          progress: 1,
          error: null,
          fileId: "f2",
          path: "old.png",
          taken: false,
          origin: "files",
          sessionId: "s1",
          mime: "image/png",
          hostPath: null,
        },
      ],
    });
    const root = document.createElement("div");
    root.className = "session-view";
    const tray = document.createElement("div");
    tray.id = "upload-tray";
    root.append(tray);
    document.body.appendChild(root);
    const attachments = new AttachPending({
      target: () => ({ openId: "s1", isGuest: false, attached: true, status: () => "running" }),
      write: () => {},
    });
    mountUploads({
      root,
      shelf,
      sessionId: () => "s1",
      origin: "files",
      attachments,
      attachFile: (id, path, mime) => attached.push({ id, path, mime }),
      typeText: () => {},
      bracketedPasteOn: () => false,
    });
    const chip = root.querySelector<HTMLButtonElement>(".upload-attach");
    expect(chip).not.toBeNull();
    chip?.click();
    expect(attached).toEqual([{ id: "u-old", path: "old.png", mime: null }]);
  });

  it("retries a failed upload from the tray without reselecting", () => {
    const typed: string[] = [];
    const retried: string[] = [];
    const shelf = stubShelf({
      uploads: () => [
        {
          id: "u1",
          name: "a.txt",
          size: 10,
          status: "error",
          progress: 0.5,
          error: "gone",
          fileId: null,
          path: null,
          taken: false,
      origin: "files",
      sessionId: null,
          mime: "text/plain",
          hostPath: null,
        },
      ],
      retryUpload: (id: string) => {
        retried.push(id);
      },
    });
    const root = document.createElement("div");
    root.className = "session-view";
    const tray = document.createElement("div");
    tray.className = "upload-tray";
    tray.id = "upload-tray";
    root.append(tray);
    document.body.appendChild(root);
    mountUploads({
      root,
      shelf,
      sessionId: () => "s1",
      origin: "files",
      typeText: (text) => typed.push(text),
      bracketedPasteOn: () => false,
    });
    const retry = root.querySelector<HTMLButtonElement>(".upload-retry");
    expect(retry?.textContent).toBe("Retry");
    expect(retry?.getAttribute("aria-label")).toBe("Retry upload of a.txt");
    retry?.click();
    expect(retried).toEqual(["u1"]);
  });

  it("draws the dismiss and cancel controls as trash cans that keep their names", () => {
    const shelf = stubShelf({
      uploads: () => [
        {
          id: "u1",
          name: "a.txt",
          size: 10,
          status: "uploading",
          progress: 0.5,
          error: null,
          fileId: null,
          path: null,
          taken: false,
          origin: "files",
          sessionId: null,
          mime: "text/plain",
          hostPath: null,
        },
        {
          id: "u2",
          name: "b.txt",
          size: 10,
          status: "error",
          progress: 0.5,
          error: "gone",
          fileId: null,
          path: null,
          taken: false,
          origin: "files",
          sessionId: null,
          mime: "text/plain",
          hostPath: null,
        },
      ],
    });
    const root = document.createElement("div");
    root.className = "session-view";
    const tray = document.createElement("div");
    tray.id = "upload-tray";
    root.append(tray);
    document.body.appendChild(root);
    mountUploads({
      root,
      shelf,
      sessionId: () => "s1",
      origin: "files",
      typeText: () => {},
      bracketedPasteOn: () => false,
    });
    const controls = [...tray.querySelectorAll<HTMLButtonElement>(".upload-cancel")];
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      expect(control.querySelector("svg")).not.toBeNull();
      expect(control.innerHTML).toContain("M3 6h18");
      expect(control.innerHTML).not.toContain("m12 9 6 6");
      expect(control.textContent).not.toContain("×");
    }
    expect(controls[0]?.getAttribute("aria-label")).toBe("Cancel upload of a.txt");
    expect(controls[1]?.getAttribute("aria-label")).toBe("Dismiss b.txt");
  });

  it("pastes on Ctrl+V through the clipboard, without a carriage return", async () => {
    const typed: string[] = [];
    hadClipboard = "clipboard" in navigator;
    prevClipboard = (navigator as unknown as Record<string, unknown>)["clipboard"];
    Object.defineProperty(navigator, "clipboard", {
      value: { readText: async (): Promise<string> => "from keys" },
      configurable: true,
      writable: true,
    });
    const root = mount(typed);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    await flush();
    expect(typed).toEqual(["from keys"]);
  });

  it("leaves the copy shortcut alone", async () => {
    const typed: string[] = [];
    const root = mount(typed);
    const copy = new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true });
    root.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);
    await flush();
    expect(typed).toEqual([]);
  });
});
