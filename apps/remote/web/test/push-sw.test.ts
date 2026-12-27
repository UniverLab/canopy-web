// SPDX-License-Identifier: Apache-2.0
// The push worker's file_received handling: the payload it accepts, the tag
// that keeps different sessions and files apart, and the tap's target.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(join(process.cwd(), "apps/remote/web/public/push-sw.js"), "utf8");
const ORIGIN = "https://remote.univerlab.org";

interface Harness {
  handlers: Record<string, (event: unknown) => void>;
  showNotification: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
  waits: Promise<unknown>[];
}

function load(windows: Array<{ url: string; navigate: () => Promise<void>; focus: () => Promise<void> }> = []): Harness {
  const handlers: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => undefined);
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      handlers[type] = fn;
    },
    registration: { showNotification },
    clients: { matchAll: async () => windows, openWindow },
    location: { origin: ORIGIN },
  };
  // The worker is a plain script over `self`; run it with a stand-in global.
  new Function("self", SOURCE)(self);
  return { handlers, showNotification, openWindow, waits: [] };
}

function push(h: Harness, data: unknown): void {
  const event = {
    data: { json: () => data },
    waitUntil: (p: Promise<unknown>) => h.waits.push(p),
  };
  h.handlers.push(event);
}

async function tap(h: Harness, data: Record<string, unknown>): Promise<void> {
  const event = {
    notification: { data, close: () => undefined },
    waitUntil: (p: Promise<unknown>) => h.waits.push(p),
  };
  h.handlers.notificationclick(event);
  await Promise.all(h.waits);
}

describe("push worker file_received", () => {
  it("accepts a file_received payload and tags it by its session and file, so subjects never replace each other", async () => {
    const h = load();
    push(h, { v: 1, kind: "file_received", title: "File", body: "sent a.png", session_id: "s1", file_id: "f1" });
    await Promise.all(h.waits);
    expect(h.showNotification).toHaveBeenCalledTimes(1);
    const [, options] = h.showNotification.mock.calls[0] as unknown as [string, { tag: string; data: Record<string, unknown> }];
    expect(options.tag).toBe("file_received:s1:f1");
    expect(options.data).toMatchObject({ session_id: "s1", file_id: "f1" });
    // A second file of the same session is another subject, not a replacement.
    push(h, { v: 1, kind: "file_received", title: "File", body: "sent b.png", session_id: "s1", file_id: "f2" });
    await Promise.all(h.waits);
    const [, second] = h.showNotification.mock.calls[1] as unknown as [string, { tag: string }];
    expect(second.tag).toBe("file_received:s1:f2");
  });

  it("drops a file_received whose file_id has the wrong type to the generic notification", async () => {
    const h = load();
    push(h, { v: 1, kind: "file_received", title: "File", body: "b", file_id: 7 });
    await Promise.all(h.waits);
    expect(h.showNotification).toHaveBeenCalledWith("Canopy", expect.objectContaining({ tag: "canopy" }));
  });

  it("a tap with no open window opens the Remote on that file in its session", async () => {
    const h = load();
    await tap(h, { graph_id: null, session_id: "s1", file_id: "f1" });
    expect(h.openWindow).toHaveBeenCalledWith("/?file=f1&session=s1");
  });

  it("a tap with no session opens the home Files on that file", async () => {
    const h = load();
    await tap(h, { graph_id: null, session_id: null, file_id: "f1" });
    expect(h.openWindow).toHaveBeenCalledWith("/?file=f1");
  });

  it("an open Remote on the same origin takes the tap and navigates to the file", async () => {
    const navigate = vi.fn(async () => undefined);
    const focus = vi.fn(async () => undefined);
    const h = load([{ url: `${ORIGIN}/`, navigate, focus }]);
    await tap(h, { graph_id: null, session_id: "s2", file_id: "f9" });
    expect(navigate).toHaveBeenCalledWith("/?file=f9&session=s2");
    expect(focus).toHaveBeenCalled();
    expect(h.openWindow).not.toHaveBeenCalled();
  });
});

describe("push worker agent_message", () => {
  it("accepts an agent_message payload and tags it by its session", async () => {
    const h = load();
    push(h, { v: 1, kind: "agent_message", title: "Build bot", body: "Repo · Build bot: done", session_id: "s1" });
    await Promise.all(h.waits);
    expect(h.showNotification).toHaveBeenCalledTimes(1);
    const [title, options] = h.showNotification.mock.calls[0] as unknown as [string, { tag: string; data: Record<string, unknown> }];
    expect(title).toBe("Build bot");
    expect(options.tag).toBe("agent_message:s1");
    expect(options.data).toMatchObject({ kind: "agent_message", session_id: "s1" });
  });

  it("a tap on an agent_message with a session opens that session", async () => {
    const h = load();
    await tap(h, { kind: "agent_message", graph_id: null, session_id: "s 1&x", file_id: null });
    expect(h.openWindow).toHaveBeenCalledWith("/?session=s%201%26x");
  });

  it("a tap on an agent_message with no session opens the Remote's root", async () => {
    const h = load();
    await tap(h, { kind: "agent_message", graph_id: null, session_id: null, file_id: null });
    expect(h.openWindow).toHaveBeenCalledWith("/");
  });

  it("an open Remote on the same origin takes an agent_message tap and navigates to its session", async () => {
    const navigate = vi.fn(async () => undefined);
    const focus = vi.fn(async () => undefined);
    const h = load([{ url: `${ORIGIN}/`, navigate, focus }]);
    await tap(h, { kind: "agent_message", graph_id: null, session_id: "s7", file_id: null });
    expect(navigate).toHaveBeenCalledWith("/?session=s7");
    expect(focus).toHaveBeenCalled();
  });
});
