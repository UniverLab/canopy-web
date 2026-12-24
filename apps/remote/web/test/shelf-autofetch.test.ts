// SPDX-License-Identifier: Apache-2.0
// The Files sheet downloads by itself only images and small files; any other
// file waits until the user opens it or asks to download it.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createShell } from "../src/app.js";
import type { ShellCallbacks } from "../src/app.js";
import type { SessionItem, ShelfItem } from "../src/protocol.js";
import { ShelfController } from "../src/shelf-controller.js";
import { SessionStore } from "../src/sessions.js";

const CALLBACKS: ShellCallbacks = {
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
  onGraphsRequest: () => {},
  onWatchGraph: () => {},
  onUnwatchGraph: () => {},
  onGraphControl: () => true,
};

function shelfItem(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    file_id: "f1",
    session_id: "s1",
    name: "gradient.png",
    mime: "image/png",
    size: 4096,
    caption: "colour wash",
    from: "muse",
    created_at: 1793100000_000,
    ...overrides,
  };
}

function session(id: string, name: string): SessionItem {
  return {
    id,
    name,
    cli: "muse",
    model: "spark",
    workdir: "/home/u/demo",
    status: "running",
    kind: "agent",
    lastOutputAt: 1793100000_000,
  };
}

function shellHarness(): { root: HTMLDivElement; sessions: SessionStore; shelf: ShelfController; sent: string[] } {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const sessions = new SessionStore();
  const sent: string[] = [];
  const shelf = new ShelfController({
    send: (data) => {
      sent.push(data);
      return true;
    },
    sessions,
  });
  createShell(root, sessions, CALLBACKS, { shelf });
  return { root, sessions, shelf, sent };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("shelf automatic downloads", () => {
  it("auto-fetches only images and small files near the viewport, leaving large non-images to open or download", () => {
    const observed: Element[] = [];
    let fire: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {
      throw new Error("IntersectionObserver callback was not registered");
    };
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: { isIntersecting: boolean; target: Element }[]) => void) {
          fire = cb;
        }
        observe(el: Element): void {
          observed.push(el);
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    try {
      const { root, sessions, shelf, sent } = shellHarness();
      sessions.replace([session("s1", "build")]);
      shelf.handleHello(["shelf"]);
      const items = [
        shelfItem({ file_id: "small-doc", name: "note.pdf", mime: "application/pdf", size: 256 * 1024 }),
        shelfItem({ file_id: "big-img", name: "photo.png", mime: "image/png", size: 2 * 1024 * 1024 }),
        shelfItem({ file_id: "big-vid", name: "clip.mp4", mime: "video/mp4", size: 10 * 1024 * 1024 }),
        shelfItem({ file_id: "big-aud", name: "track.mp3", mime: "audio/mpeg", size: 5 * 1024 * 1024 }),
        shelfItem({ file_id: "big-doc", name: "report.pdf", mime: "application/pdf", size: 5 * 1024 * 1024 }),
      ];
      shelf.handleList({ req: null, id: "s1", items });
      shelf.open(root);
      const gets = (): string[] =>
        sent
          .filter((line) => (JSON.parse(line) as { t: string }).t === "shelf_get")
          .map((line) => (JSON.parse(line) as { file_id: string }).file_id);
      // Small file fetched eagerly; large image and non-images wait.
      expect(gets()).toEqual(["small-doc"]);

      // Even if every cell intersects, only images and small files are fetched.
      const allItems = [...root.querySelectorAll(".shelf-item")];
      expect(observed.map((el) => (el as HTMLElement).dataset.fileId)).toEqual([
        "big-img",
        "small-doc",
      ]);
      fire(allItems.map((target) => ({ isIntersecting: true, target })));
      expect(gets()).toEqual(["small-doc", "big-img"]);

      const getReq = (fileId: string): string => {
        const match = sent
          .map((line) => JSON.parse(line) as { t: string; req: string; file_id: string })
          .filter((frame) => frame.t === "shelf_get" && frame.file_id === fileId)
          .pop();
        expect(match).toBeDefined();
        return match!.req;
      };
      const finish = (fileId: string): void => {
        shelf.handlePart({
          req: getReq(fileId),
          file_id: fileId,
          part: 0,
          data: new Uint8Array([1, 2, 3]),
          last: true,
        });
      };

      // Complete the two in-flight auto-fetches so MAX_TRANSFERS frees slots.
      finish("small-doc");
      finish("big-img");

      // Tapping a large non-image's download control fetches it and populates its link.
      const docLink = root.querySelector<HTMLAnchorElement>('.shelf-download[data-file-id="big-doc"]');
      docLink?.click();
      expect(gets()).toEqual(["small-doc", "big-img", "big-doc"]);
      const clickSpy = vi.spyOn(docLink!, "click");
      finish("big-doc");
      expect(docLink?.getAttribute("href")).toMatch(/^blob:/);
      expect(clickSpy).toHaveBeenCalledTimes(1);

      // Opening a large video in the viewer fetches it.
      root.querySelector<HTMLButtonElement>('.shelf-cell[data-file-id="big-vid"]')?.click();
      expect(gets()).toEqual(["small-doc", "big-img", "big-doc", "big-vid"]);
      finish("big-vid");
      expect(document.querySelector<HTMLVideoElement>("#shelf-viewer-video")?.getAttribute("src")).toMatch(/^blob:/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("auto-fetches only images and small files when IntersectionObserver is unavailable", () => {
    const prev = globalThis.IntersectionObserver;
    vi.stubGlobal("IntersectionObserver", undefined);
    try {
      const { root, sessions, shelf, sent } = shellHarness();
      sessions.replace([session("s1", "build")]);
      shelf.handleHello(["shelf"]);
      shelf.handleList({
        req: null,
        id: "s1",
        items: [
          shelfItem({ file_id: "small-doc", name: "note.pdf", mime: "application/pdf", size: 256 * 1024 }),
          shelfItem({ file_id: "big-img", name: "photo.png", mime: "image/png", size: 2 * 1024 * 1024 }),
          shelfItem({ file_id: "big-vid", name: "clip.mp4", mime: "video/mp4", size: 10 * 1024 * 1024 }),
        ],
      });
      shelf.open(root);
      const gets = (): string[] =>
        sent
          .filter((line) => (JSON.parse(line) as { t: string }).t === "shelf_get")
          .map((line) => (JSON.parse(line) as { file_id: string }).file_id);
      // Equal times keep a stable order by file_id: big-img before small-doc.
      expect(gets()).toEqual(["big-img", "small-doc"]);
    } finally {
      vi.stubGlobal("IntersectionObserver", prev);
    }
  });
});
