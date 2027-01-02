// SPDX-License-Identifier: Apache-2.0
// The one attachment path: queued texts are written once, in order, only
// into the attached session they belong to, and never into another one.

import { describe, expect, it } from "vitest";
import { AttachPending, canOffer, canType } from "../src/attach-pending.js";
import type { AttachTarget } from "../src/attach-pending.js";

function harness(overrides: Partial<AttachTarget> = {}) {
  const written: { text: string; id: string }[] = [];
  const target: AttachTarget = {
    openId: "s1",
    isGuest: false,
    attached: true,
    status: () => "running",
    ...overrides,
  };
  const pending = new AttachPending({
    target: () => target,
    write: (text, id) => written.push({ text, id }),
  });
  return { pending, written, target };
}

describe("AttachPending", () => {
  it("writes each queued text once, in the order queued, with one trailing space", () => {
    const { pending, written } = harness();
    pending.queue("s1", "u1", "a.txt");
    pending.queue("s1", "u2", "b.txt");
    pending.flush("s1");
    pending.flush("s1");
    expect(written).toEqual([
      { text: "Attachment: a.txt ", id: "u1" },
      { text: "Attachment: b.txt ", id: "u2" },
    ]);
  });

  it("is idempotent by id: a second queue of the same file adds nothing", () => {
    const { pending, written } = harness();
    pending.queue("s1", "u1", "a.txt");
    pending.queue("s1", "u1", "a.txt");
    pending.flush("s1");
    expect(written).toHaveLength(1);
  });

  it("keeps waiting while the session is not attached, then writes on attach", () => {
    const { pending, written, target } = harness({ attached: false });
    pending.queue("s1", "u1", "a.txt");
    pending.flush("s1");
    expect(written).toEqual([]);
    expect(pending.has("u1")).toBe(true);
    target.attached = true;
    pending.flush("s1");
    expect(written).toEqual([{ text: "Attachment: a.txt ", id: "u1" }]);
    expect(pending.has("u1")).toBe(false);
  });

  it("never writes one session's text into another session", () => {
    const { pending, written } = harness();
    pending.queue("s2", "u1", "a.txt");
    pending.flush("s1");
    expect(written).toEqual([]);
    expect(pending.list("s2")).toEqual([{ id: "u1", path: "a.txt", mime: null }]);
  });

  it("does not re-queue an id while its flush is still writing it", () => {
    // Taking a written file repaints the tray, which re-offers the session's
    // other done uploads; that re-queue must not land or they type twice.
    const written: string[] = [];
    const target: AttachTarget = { openId: "s1", isGuest: false, attached: true, status: () => "running" };
    const pending = new AttachPending({
      target: () => target,
      write: (text, id) => {
        written.push(text);
        if (id === "u1") {
          pending.queue("s1", "u2", "b.txt");
        }
      },
    });
    pending.queue("s1", "u1", "a.txt");
    pending.queue("s1", "u2", "b.txt");
    pending.flush("s1");
    pending.flush("s1");
    expect(written).toEqual(["Attachment: a.txt ", "Attachment: b.txt "]);
    expect(pending.list("s1")).toEqual([]);
  });

  it("drops a session's waiting attachments once it has exited", () => {
    const written: string[] = [];
    const target: AttachTarget = { openId: "s1", isGuest: false, attached: true, status: () => "exited" };
    const pending = new AttachPending({
      target: () => target,
      write: (text) => written.push(text),
    });
    pending.queue("s1", "u1", "a.txt");
    expect(pending.offers("s1")).toBe(false);
    expect(pending.list("s1")).toEqual([]);
    pending.flush("s1");
    expect(written).toEqual([]);
  });

  it("does not write for a guest, an ended session, or a session not open", () => {
    const guest = harness({ isGuest: true });
    guest.pending.queue("s1", "u1", "a.txt");
    guest.pending.flush("s1");
    expect(guest.written).toEqual([]);

    const ended = harness({ status: () => "exited" });
    ended.pending.queue("s1", "u1", "a.txt");
    ended.pending.flush("s1");
    expect(ended.written).toEqual([]);

    const home = harness({ openId: null });
    home.pending.queue("s1", "u1", "a.txt");
    home.pending.flush("s1");
    expect(home.written).toEqual([]);
  });
});

describe("host paths and mime", () => {
  it("writes an image's host path as its own bracketed paste, with no prefix", () => {
    const { pending, written } = harness();
    pending.queue("s1", "f1", "/home/u/shelf/shot.png", "image/png");
    pending.flush("s1");
    expect(written).toEqual([{ text: "\x1b[200~/home/u/shelf/shot.png\x1b[201~", id: "f1" }]);
  });

  it("writes a text file's host path with the Attachment prefix", () => {
    const { pending, written } = harness();
    pending.queue("s1", "f1", "/home/u/shelf/notes.txt", "text/plain");
    pending.flush("s1");
    expect(written).toEqual([{ text: "Attachment: /home/u/shelf/notes.txt ", id: "f1" }]);
  });

  it("writes today's text when the item carries no mime", () => {
    const { pending, written } = harness();
    pending.queue("s1", "u1", "a.txt");
    pending.flush("s1");
    expect(written).toEqual([{ text: "Attachment: a.txt ", id: "u1" }]);
  });

  it("writes a repeated host path once, by id and across ids", () => {
    const { pending, written, target } = harness({ attached: false });
    pending.queue("s1", "f1", "/home/u/shelf/shot.png", "image/png");
    pending.queue("s1", "f1", "/home/u/shelf/shot.png", "image/png");
    pending.queue("s1", "f2", "/home/u/shelf/shot.png", "image/png");
    pending.flush("s1");
    expect(written).toEqual([]);
    target.attached = true;
    pending.flush("s1");
    pending.flush("s1");
    expect(written).toEqual([{ text: "\x1b[200~/home/u/shelf/shot.png\x1b[201~", id: "f1" }]);
  });

  it("ignores a re-entrant queue of the same host path under another id during flush", () => {
    const written: { text: string; id: string }[] = [];
    const target: AttachTarget = { openId: "s1", isGuest: false, attached: true, status: () => "running" };
    const pending = new AttachPending({
      target: () => target,
      write: (text, id) => {
        written.push({ text, id });
        pending.queue("s1", "f2", "/home/u/shelf/shot.png", "image/png");
      },
    });
    pending.queue("s1", "f1", "/home/u/shelf/shot.png", "image/png");
    pending.flush("s1");
    pending.flush("s1");
    expect(written).toEqual([{ text: "\x1b[200~/home/u/shelf/shot.png\x1b[201~", id: "f1" }]);
  });

  it("keeps spaces and non-ASCII in the path intact", () => {
    const path = "/home/u/mi m\u00fasica/caf\u00e9/\u65e5\u672c\u8a9e file.png";
    const { pending, written } = harness();
    pending.queue("s1", "f1", path, "image/png");
    pending.flush("s1");
    expect(written).toEqual([{ text: `\x1b[200~${path}\x1b[201~`, id: "f1" }]);
    const { pending: textPending, written: textWritten } = harness();
    textPending.queue("s1", "f1", path, "text/plain");
    textPending.flush("s1");
    expect(textWritten).toEqual([{ text: `Attachment: ${path} `, id: "f1" }]);
  });
});

describe("canOffer and canType", () => {
  it("offers only for the open, running, non-guest session; types only when attached", () => {
    const open = harness({ attached: false }).target;
    expect(canOffer(open, "s1")).toBe(true);
    expect(canType(open, "s1")).toBe(false);
    expect(canType({ ...open, attached: true }, "s1")).toBe(true);
    expect(canOffer(open, "s2")).toBe(false);
    expect(canOffer({ ...open, isGuest: true }, "s1")).toBe(false);
    expect(canOffer({ ...open, status: () => null }, "s1")).toBe(false);
  });
});
