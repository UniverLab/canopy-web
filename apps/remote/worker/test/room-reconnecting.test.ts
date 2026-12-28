// SPDX-License-Identifier: Apache-2.0
/**
 * A host whose relay socket drops stays in the computers list as
 * `reconnecting` for one grace window instead of vanishing until it
 * comes back. These tests drive the room through a drop, a reconnect,
 * the window's end, a second live socket, an eviction and a 401, all on
 * the fake clock the existing tests use.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RECONNECT_GRACE_MS } from "../src/protocol.js";
import type { RoomAttachment } from "../src/protocol.js";
import { UserRoom, newConnId, type RoomSocket } from "../src/room.js";
import { handleHostAuthRequest } from "../src/room-host-auth.js";
import { hostItemsOf, recordLost } from "../src/room-hosts.js";
import { FakeRoomState, FakeRoomSocket } from "./fakes.js";

const HOST_ID = "0123456789abcdef";
const OTHER_HOST_ID = "fedcba9876543210";

/** A real client socket, narrowed to what the tests drive. */
interface TestClient {
  accept(): void;
  send(message: string): void;
  addEventListener(type: string, listener: (event: unknown) => void, options?: { once?: boolean }): void;
}

function clientOf(response: Response): TestClient {
  const client = (response as unknown as { webSocket?: TestClient }).webSocket;
  if (!client) {
    throw new Error("expected a 101 carrying a client socket");
  }
  return client;
}

function nextMessage(client: TestClient): Promise<string> {
  return new Promise((resolve) => {
    client.addEventListener(
      "message",
      (event) => resolve(String((event as unknown as { data: unknown }).data)),
      { once: true },
    );
  });
}

async function setup(): Promise<{ state: FakeRoomState; room: UserRoom }> {
  const state = new FakeRoomState();
  const room = new UserRoom(state);
  await room.ready;
  return { state, room };
}

/**
 * An accepted fake socket, with a fresh id like fetch assigns.
 * Mirrors fetch's accept path without the real pair.
 */
function attachFake(
  state: FakeRoomState,
  role: "device" | "host" | "guest",
  extra: { host_id?: string; label?: string; login?: string; uid?: number } = {},
): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  const attachment: RoomAttachment = { role, conn: newConnId(), ...extra };
  socket.serializeAttachment(attachment);
  return socket;
}

function upgradeRequest(role: string, extra: Record<string, string> = {}): Request {
  const headers = new Headers({ upgrade: "websocket", "x-relay-role": role, ...extra });
  return new Request("https://user-room/", { headers });
}

/** A distinct 16-hex-char host id per index, like the room's directory keys. */
function hostId(index: number): string {
  return String(index).padStart(16, "0");
}

/** Mirror the runtime: the closed socket leaves before its close lands. */
function dropHost(state: FakeRoomState, room: UserRoom, host: RoomSocket): void {
  host.close(1000, "gone");
  state.remove(host);
  room.webSocketClose(host, 1000, "gone");
}

/** A bare attached socket carrying one attachment, for hostItemsOf order checks. */
function bareSocket(attachment: RoomAttachment): RoomSocket {
  return {
    accept: () => undefined,
    serializeAttachment: () => undefined,
    deserializeAttachment: () => attachment,
    send: () => undefined,
    close: () => undefined,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("reconnecting hosts", () => {
  it("lists a dropped host as reconnecting on the next push", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    dropHost(state, room, host);
    expect(room.lostHosts).toEqual({ [HOST_ID]: { label: "devbox", lost_at: 1700000000000 } });
    await state.drainWrites();
    await room.alarm();
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
    ]);
    // One last push is armed at the end of the grace window.
    expect(await state.storage.getAlarm()).toBe(1700000000000 + RECONNECT_GRACE_MS);
  });

  it("shows the host online again after it reconnects, with no entry left", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    dropHost(state, room, host);
    await room.alarm();
    expect(device.frames()).toHaveLength(1);
    const upgraded = await room.fetch(
      upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" }),
    );
    expect(upgraded.status).toBe(101);
    expect(room.lostHosts).toEqual({});
    await room.alarm();
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
      { from: "relay", body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox" }] } },
    ]);
  });

  it("stops listing the host once the grace window ends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    dropHost(state, room, host);
    await room.alarm();
    expect(device.frames()).toHaveLength(1);
    vi.setSystemTime(1700000000000 + RECONNECT_GRACE_MS);
    await room.alarm();
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
      { from: "relay", body: { t: "hosts", items: [] } },
    ]);
    expect(room.lostHosts).toEqual({});
    expect(await state.storage.getAlarm()).toBeNull();
  });

  it("keeps a host with a second live socket online through an error close", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const first = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    // The runtime drops a closed socket before calling webSocketError.
    state.remove(first);
    room.webSocketError(first);
    await room.alarm();
    expect(room.lostHosts).toEqual({});
    expect(device.frames()).toEqual([
      { from: "relay", body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox" }] } },
    ]);
  });

  it("keeps the drop across an eviction onto the same storage", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    dropHost(firstState, first, attachFake(firstState, "host", { host_id: HOST_ID, label: "devbox" }));
    await firstState.drainWrites();
    const second = new UserRoom(new FakeRoomState(shared));
    await second.ready;
    expect(second.lostHosts).toEqual({ [HOST_ID]: { label: "devbox", lost_at: 1700000000000 } });
    const device = clientOf(await second.fetch(upgradeRequest("device")));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
    });
  });

  it("never lists a rejected host as reconnecting", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": OTHER_HOST_ID, "x-relay-label": "live" })));
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    dropHost(state, room, host);
    expect(room.lostHosts[HOST_ID]).not.toBeUndefined();
    const rejected = await handleHostAuthRequest(
      new Request(
        `https://user-room/internal/host-rejected?${new URLSearchParams({ host_id: HOST_ID, label: "devbox", rejected_at: "1700000000" })}`,
        { method: "POST" },
      ),
      room,
      () => {},
      () => {},
    );
    expect(rejected?.status).toBe(200);
    await state.drainWrites();
    await room.alarm();
    // Live first, then the expired sign-in: the drop is gone.
    expect(room.lostHosts).toEqual({});
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: {
          t: "hosts",
          items: [
            { host_id: OTHER_HOST_ID, label: "live" },
            { host_id: HOST_ID, label: "devbox", state: "needs_login" },
          ],
        },
      },
    ]);
  });

  it("orders live hosts before reconnecting ones before expired ones", () => {
    const live = bareSocket({ role: "host", conn: "1", host_id: "b", label: "B" });
    const items = hostItemsOf(
      [live],
      { c: { rejected_at: 1700000000, label: "C" } },
      { a: { label: "A", lost_at: 1700000000000 } },
      1700000000000,
    );
    expect(items).toEqual([
      { host_id: "b", label: "B" },
      { host_id: "a", label: "A", state: "reconnecting" },
      { host_id: "c", label: "C", state: "needs_login" },
    ]);
  });

  it("forgets the longest-gone drop past the host cap", () => {
    const lost: Record<string, { label: string; lost_at: number }> = {};
    for (let index = 0; index <= 8; index += 1) {
      recordLost(lost, hostId(index), `host-${index}`, 1700000000000 + index);
    }
    expect(Object.keys(lost)).toHaveLength(8);
    expect(lost[hostId(0)]).toBeUndefined();
    expect(lost[hostId(8)]).toEqual({ label: "host-8", lost_at: 1700000000008 });
  });
});
