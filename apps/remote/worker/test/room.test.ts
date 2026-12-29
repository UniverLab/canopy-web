// SPDX-License-Identifier: Apache-2.0
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/codec.js";
import type { Env } from "../src/index.js";
import { parseStoredDirectory } from "../src/room-host-auth.js";
import { HOSTS_PROBE_PATH, TURN_GRANT_PATH, TURN_GRANTS_WINDOW_MS, TURN_PROBE_PATH, UserRoom, newConnId } from "../src/room.js";
import type { RoomAttachment } from "../src/protocol.js";
import { HOSTS_DELAY_MS, RECONNECT_GRACE_MS } from "../src/protocol.js";
import { FakeRoomState, FakeRoomSocket } from "./fakes.js";

const HOST_ID = "0123456789abcdef";
const OTHER_HOST_ID = "fedcba9876543210";
const GUEST_UID = 222;
const GUEST_LOGIN = "evicted-guest";

/** A bare v4 UUID, the room's connection id without its `d:` prefix. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

/** The conn of an attached fake socket, failing the test when missing. */
function connOf(socket: FakeRoomSocket): string {
  const conn = socket.deserializeAttachment()?.conn;
  if (conn === undefined) {
    throw new Error("expected the socket to carry a conn");
  }
  return conn;
}

function upgradeRequest(role: string, extra: Record<string, string> = {}): Request {
  const headers = new Headers({ upgrade: "websocket", "x-relay-role": role, ...extra });
  return new Request("https://user-room/", { headers });
}

/** A distinct 16-hex-char host id per index, like the room's directory keys. */
function hostId(index: number): string {
  return String(index).padStart(16, "0");
}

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

function nextClose(client: TestClient): Promise<number> {
  return new Promise((resolve) => {
    client.addEventListener(
      "close",
      (event) => resolve((event as unknown as { code: number }).code),
      { once: true },
    );
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("room fetch", () => {
  it("answers 426 without a websocket upgrade", async () => {
    const { room } = await setup();
    const response = (await room.fetch(new Request("https://user-room/")));
    expect(response.status).toBe(426);
  });

  it("answers 400 for a missing role or a host without an id", async () => {
    const { room } = await setup();
    const noRole = (await room.fetch(upgradeRequest("browser")));
    expect(noRole.status).toBe(400);
    const noId = (await room.fetch(upgradeRequest("host", { "x-relay-label": "devbox" })));
    expect(noId.status).toBe(400);
  });

  it("accepts a device and sends it the hosts list", async () => {
    const { state, room } = await setup();
    const response = (await room.fetch(upgradeRequest("device")));
    expect(response.status).toBe(101);
    expect(state.getWebSockets()).toHaveLength(1);
    const attachment = state.getWebSockets()[0]?.deserializeAttachment();
    expect(attachment?.role).toBe("device");
    expect(attachment?.conn).toMatch(UUID_PATTERN);
    const client = clientOf(response);
    client.accept();
    expect(JSON.parse(await nextMessage(client))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
  });

  it("broadcasts to every device when a host connects", async () => {
    const { room } = await setup();
    const first = clientOf((await room.fetch(upgradeRequest("device"))));
    first.accept();
    expect(JSON.parse(await nextMessage(first))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
    const hostResponse = (await room.fetch(
      upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" }),
    ));
    expect(hostResponse.status).toBe(101);
    await room.alarm();
    expect(JSON.parse(await nextMessage(first))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox" }] },
    });
    const second = clientOf((await room.fetch(upgradeRequest("device"))));
    second.accept();
    expect(JSON.parse(await nextMessage(second))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox" }] },
    });
  });

  it("broadcasts to every device when a host disconnects", async () => {
    const { state, room } = await setup();
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    await nextMessage(device);
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" })));
    await room.alarm();
    await nextMessage(device);
    const hostSocket = state.getWebSockets().find(
      (socket) => socket.deserializeAttachment()?.role === "host",
    );
    if (hostSocket === undefined) {
      throw new Error("expected the host socket to be attached");
    }
    // The runtime drops a closed socket before calling webSocketClose.
    hostSocket.close(1000, "gone");
    state.remove(hostSocket);
    room.webSocketClose(hostSocket);
    await room.alarm();
    // A dropped host stays listed as reconnecting until its grace window ends.
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
    });
  });

  it("replaces a host that reconnects with the same id", async () => {
    const { state, room } = await setup();
    const first = clientOf(
      (await room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "old" }))),
    );
    first.accept();
    const replaced = state.getWebSockets();
    const closed = nextClose(first);
    const second = clientOf(
      (await room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "new" }))),
    );
    second.accept();
    expect(await closed).toBe(4000);
    // Mirror the runtime: the replaced socket leaves before its close lands.
    for (const socket of replaced) {
      state.remove(socket);
      room.webSocketClose(socket);
    }
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "new" }] },
    });
  });

  it("decodes a percent-encoded accented label on ingest", async () => {
    const { room } = await setup();
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
    const label = "caf\u00e9-\u00f1and\u00fa \u4e2d\u6587";
    const seen = nextMessage(device);
    const hostResponse = (await room.fetch(
      upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": encodeURIComponent(label) }),
    ));
    expect(hostResponse.status).toBe(101);
    await room.alarm();
    expect(JSON.parse(await seen)).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label }] },
    });
  });

  it("leaves plain ASCII and plus signs untouched", async () => {
    for (const label of ["devbox", "devbox+v2", "a+b c"]) {
      const { room } = await setup();
      const device = clientOf((await room.fetch(upgradeRequest("device"))));
      device.accept();
      expect(JSON.parse(await nextMessage(device))).toEqual({
        from: "relay",
        body: { t: "hosts", items: [] },
      });
      const seen = nextMessage(device);
      const hostResponse = (await room.fetch(
        upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": label }),
      ));
      expect(hostResponse.status).toBe(101);
      await room.alarm();
      expect(JSON.parse(await seen)).toEqual({
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label }] },
      });
    }
  });

  it("falls back to the raw string on malformed sequences without a 400", async () => {
    for (const raw of ["100%", "bad%2", "%ZZ", "%E0%A4%A", "caf%C3%A9%zz"]) {
      const { room } = await setup();
      const device = clientOf((await room.fetch(upgradeRequest("device"))));
      device.accept();
      expect(JSON.parse(await nextMessage(device))).toEqual({
        from: "relay",
        body: { t: "hosts", items: [] },
      });
      const seen = nextMessage(device);
      const hostResponse = (await room.fetch(
        upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": raw }),
      ));
      expect(hostResponse.status).toBe(101);
      await room.alarm();
      expect(JSON.parse(await seen)).toEqual({
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: raw }] },
      });
    }
  });

  it("refuses the 9th device with 429 before the upgrade", async () => {
    const { state, room } = await setup();
    for (let index = 0; index < 8; index += 1) {
      const response = (await room.fetch(upgradeRequest("device")));
      expect(response.status).toBe(101);
    }
    expect(state.getWebSockets()).toHaveLength(8);
    const started = Date.now();
    const ninth = (await room.fetch(upgradeRequest("device")));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(ninth.status).toBe(429);
    expect(await ninth.json()).toEqual({ error: "too_many_devices" });
    // No 101, so no socket to open: the browser never sees an open event.
    expect((ninth as unknown as { webSocket?: unknown }).webSocket ?? null).toBeNull();
    expect(state.getWebSockets()).toHaveLength(8);
  });

  it("refuses the 9th host with 429 before the upgrade", async () => {
    const { state, room } = await setup();
    for (let index = 0; index < 8; index += 1) {
      const response = (await room.fetch(
        upgradeRequest("host", { "x-relay-host-id": hostId(index), "x-relay-label": `host-${index}` }),
      ));
      expect(response.status).toBe(101);
    }
    expect(state.getWebSockets()).toHaveLength(8);
    const ninth = (await room.fetch(
      upgradeRequest("host", { "x-relay-host-id": hostId(8), "x-relay-label": "host-8" }),
    ));
    expect(ninth.status).toBe(429);
    expect(await ninth.json()).toEqual({ error: "too_many_hosts" });
    // No 101, so no socket to open: the browser never sees an open event.
    expect((ninth as unknown as { webSocket?: unknown }).webSocket ?? null).toBeNull();
    expect(state.getWebSockets()).toHaveLength(8);
  });

  it("accepts a reconnecting host id at the cap and closes the old socket", async () => {
    const { state, room } = await setup();
    const old = attachFake(state, "host", { host_id: hostId(0), label: "devbox" });
    for (let index = 1; index < 8; index += 1) {
      const response = (await room.fetch(
        upgradeRequest("host", { "x-relay-host-id": hostId(index), "x-relay-label": `host-${index}` }),
      ));
      expect(response.status).toBe(101);
    }
    expect(state.getWebSockets()).toHaveLength(8);
    const again = (await room.fetch(
      upgradeRequest("host", { "x-relay-host-id": hostId(0), "x-relay-label": "devbox" }),
    ));
    expect(again.status).toBe(101);
    expect(old.closed).toEqual([{ code: 4000, reason: "replaced" }]);
    expect(state.getWebSockets()).toHaveLength(8);
  });
});

describe("hosts coalescing", () => {
  /** Drop a real host socket the way the runtime does before its close lands. */
  function dropHost(state: FakeRoomState, hostIdValue: string, room: UserRoom): void {
    const socket = state.getWebSockets().find(
      (candidate) => candidate.deserializeAttachment()?.host_id === hostIdValue,
    );
    if (socket === undefined) {
      throw new Error(`expected host ${hostIdValue} to be attached`);
    }
    socket.close(1000, "gone");
    state.remove(socket);
    room.webSocketClose(socket);
  }

  it("coalesces ten rapid host events into one frame with the final list", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    for (let index = 0; index < 8; index += 1) {
      const response = (await room.fetch(
        upgradeRequest("host", { "x-relay-host-id": hostId(index), "x-relay-label": `host-${index}` }),
      ));
      expect(response.status).toBe(101);
    }
    dropHost(state, hostId(0), room);
    dropHost(state, hostId(1), room);
    // Nothing was pushed eagerly: all ten events are still coalescing.
    expect(device.frames()).toEqual([]);
    await state.drainWrites();
    expect(await state.storage.getAlarm()).not.toBeNull();
    await room.alarm();
    // The slot carries the oldest drop's grace-window end, so the phones
    // drop it once more; the two dropped hosts stay listed until then.
    const rearmed = await state.storage.getAlarm();
    expect(rearmed).not.toBeNull();
    expect(rearmed as number).toBeGreaterThan(Date.now());
    const remaining = [2, 3, 4, 5, 6, 7].map((index) => ({
      host_id: hostId(index),
      label: `host-${index}`,
    }));
    const reconnecting = [0, 1].map((index) => ({
      host_id: hostId(index),
      label: `host-${index}`,
      state: "reconnecting",
    }));
    expect(device.frames()).toEqual([{ from: "relay", body: { t: "hosts", items: [...remaining, ...reconnecting] } }]);
  });

  it("sends an attaching device the current list without waiting for the alarm", async () => {
    const { state, room } = await setup();
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" })));
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": OTHER_HOST_ID, "x-relay-label": "live" })));
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: {
        t: "hosts",
        items: [
          { host_id: HOST_ID, label: "devbox" },
          { host_id: OTHER_HOST_ID, label: "live" },
        ],
      },
    });
    // The coalesced push is still pending: the attach never waited for it.
    await state.drainWrites();
    expect(await state.storage.getAlarm()).not.toBeNull();
  });

  it("schedules the alarm one coalescing window out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    host.close(1000, "gone");
    state.remove(host);
    room.webSocketClose(host, 1000, "gone");
    await state.drainWrites();
    expect(await state.storage.getAlarm()).toBe(1700000000000 + HOSTS_DELAY_MS);
    await room.alarm();
    // The drop stays listed as reconnecting, and the alarm re-arms to the
    // end of its grace window for one last push that drops it.
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
    ]);
    expect(await state.storage.getAlarm()).toBe(1700000000000 + RECONNECT_GRACE_MS);
  });
});

describe("hosts probe", () => {
  it("answers false with no host attached, without needing an upgrade", async () => {
    const { state, room } = await setup();
    attachFake(state, "device");
    const response = (await room.fetch(new Request(`https://user-room${HOSTS_PROBE_PATH}`)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ hasHost: false });
  });

  it("answers true while a host is attached and false after it leaves", async () => {
    const { state, room } = await setup();
    attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const present = (await room.fetch(new Request(`https://user-room${HOSTS_PROBE_PATH}`)));
    expect(present.status).toBe(200);
    expect(await present.json()).toEqual({ hasHost: true });
    host.close();
    const gone = (await room.fetch(new Request(`https://user-room${HOSTS_PROBE_PATH}`)));
    expect(gone.status).toBe(200);
    expect(await gone.json()).toEqual({ hasHost: false });
  });

  it("keeps the upgrade check for every other non-upgrade path", async () => {
    const { room } = await setup();
    expect((await room.fetch(new Request("https://user-room/"))).status).toBe(426);
    const post = (await room.fetch(new Request(`https://user-room${HOSTS_PROBE_PATH}`, { method: "POST" })));
    expect(post.status).toBe(426);
  });
});

describe("turn probe", () => {
  it("reports a device socket's uid as in room with a paired device and no host", async () => {
    const { state, room } = await setup();
    attachFake(state, "device", { login: "octo", uid: 123 });
    const response = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=123&login=octo`)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inRoom: true, hasPairedDevice: true, hasHost: false });
  });

  it("reports hasHost true once a verified host socket is attached", async () => {
    const { state, room } = await setup();
    attachFake(state, "device", { login: "octo", uid: 123 });
    const deviceOnly = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=123&login=octo`)));
    expect(await deviceOnly.json()).toEqual({ inRoom: true, hasPairedDevice: true, hasHost: false });
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const withHost = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=123&login=octo`)));
    expect(await withHost.json()).toEqual({ inRoom: true, hasPairedDevice: true, hasHost: true });
  });

  it("reports an empty room as neither in room nor paired", async () => {
    const { room } = await setup();
    const response = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=123&login=octo`)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inRoom: false, hasPairedDevice: false, hasHost: false });
  });

  it("reports a missing uid as out of room", async () => {
    const { state, room } = await setup();
    attachFake(state, "device", { login: "octo", uid: 123 });
    const response = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}`)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inRoom: false, hasPairedDevice: true, hasHost: false });
  });

  it("admits allowlisted and invited guests without a paired device", async () => {
    const { room } = await setup();
    room.guestAllow = [222];
    const allowed = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=222&login=guest`)));
    expect(await allowed.json()).toEqual({ inRoom: true, hasPairedDevice: false, hasHost: false });
    room.guestInvites = [
      { code_hash: "a".repeat(64), uid: 333, expires: Math.floor(Date.now() / 1000) + 3600 },
      { code_hash: "b".repeat(64), uid: 444, expires: Math.floor(Date.now() / 1000) - 10 },
    ];
    const invited = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=333&login=invited`)));
    expect(await invited.json()).toEqual({ inRoom: true, hasPairedDevice: false, hasHost: false });
    const expired = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=444&login=stale`)));
    expect(await expired.json()).toEqual({ inRoom: false, hasPairedDevice: false, hasHost: false });
  });

  it("admits an attached guest socket by uid", async () => {
    const { state, room } = await setup();
    attachFake(state, "guest", { login: "guest", uid: 222 });
    const response = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=222&login=guest`)));
    expect(await response.json()).toEqual({ inRoom: true, hasPairedDevice: false, hasHost: false });
  });

  it("keeps the upgrade check for a non-GET probe", async () => {
    const { room } = await setup();
    const post = (await room.fetch(new Request(`https://user-room${TURN_PROBE_PATH}?uid=123`, { method: "POST" })));
    expect(post.status).toBe(426);
  });
});

describe("turn grants", () => {
  async function grant(room: UserRoom, uid: number, method: string): Promise<{ limited: boolean }> {
    const response = (await room.fetch(new Request(`https://user-room${TURN_GRANT_PATH}?uid=${uid}`, { method })));
    return response.json() as Promise<{ limited: boolean }>;
  }

  it("round-trips the quota: 20 records pass, the 21st is limited, others are untouched", async () => {
    const { room } = await setup();
    expect(await grant(room, 123, "GET")).toEqual({ limited: false });
    for (let index = 0; index < 20; index += 1) {
      expect(await grant(room, 123, "POST")).toEqual({ limited: false });
    }
    expect(await grant(room, 123, "GET")).toEqual({ limited: true });
    expect(await grant(room, 123, "POST")).toEqual({ limited: true });
    expect(await grant(room, 456, "GET")).toEqual({ limited: false });
  });

  it("persists grants across eviction", async () => {
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    for (let index = 0; index < 20; index += 1) {
      expect(await grant(first, 123, "POST")).toEqual({ limited: false });
    }
    await firstState.drainWrites();
    const second = new UserRoom(new FakeRoomState(shared));
    await second.ready;
    expect(await grant(second, 123, "GET")).toEqual({ limited: true });
    expect(await grant(second, 456, "GET")).toEqual({ limited: false });
  });

  it("prunes expired stamps back under the limit", async () => {
    vi.useFakeTimers();
    const { room } = await setup();
    expect(await grant(room, 123, "POST")).toEqual({ limited: false });
    vi.setSystemTime(Date.now() + TURN_GRANTS_WINDOW_MS + 1000);
    expect(await grant(room, 123, "GET")).toEqual({ limited: false });
    expect(await grant(room, 123, "POST")).toEqual({ limited: false });
  });
});

describe("close handshake", () => {
  it("echoes the client's close code and reason", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    room.webSocketClose(device, 1000, "gone");
    expect(device.closed).toEqual([{ code: 1000, reason: "gone" }]);
  });

  it("still announces the gone socket after echoing its close", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const hostSocket = state.getWebSockets().find(
      (socket) => socket.deserializeAttachment()?.role === "host",
    );
    if (hostSocket === undefined) {
      throw new Error("expected the host socket to be attached");
    }
    room.webSocketClose(hostSocket, 1001, "away");
    await room.alarm();
    // The echo drops the socket, so the gone host is named as reconnecting.
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
    ]);
  });

  it("still announces the gone socket when the echo throws", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    host.close = () => {
      state.remove(host);
      throw new Error("echo failed");
    };
    expect(() => room.webSocketClose(host, 1000, "gone")).not.toThrow();
    await room.alarm();
    // The gone socket's drop is recorded, so the hosts push still names it.
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
    ]);
  });
});

describe("routing", () => {
  it("delivers device to host and host to device with rewritten sources", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const deviceConn = connOf(device);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer", sdp: "v=0" } }));
    expect(host.frames()).toEqual([{ from: `d:${deviceConn}`, body: { t: "offer", sdp: "v=0" } }]);
    room.webSocketMessage(host, JSON.stringify({ to: `d:${deviceConn}`, body: { t: "answer", sdp: "v=0" } }));
    expect(device.frames()).toEqual([{ from: `h:${HOST_ID}`, body: { t: "answer", sdp: "v=0" } }]);
  });

  it("bounces unknown targets and role-mismatched prefixes", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const deviceConn = connOf(device);
    room.webSocketMessage(device, JSON.stringify({ to: "h:deadbeefdeadbeef", body: { t: "offer" } }));
    room.webSocketMessage(device, JSON.stringify({ to: `d:${deviceConn}`, body: { t: "offer" } }));
    room.webSocketMessage(host, JSON.stringify({ to: `d:${newConnId()}`, body: { t: "answer" } }));
    room.webSocketMessage(host, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "answer" } }));
    const errors = [{ from: "relay", body: { t: "error", code: "no_target" } }];
    expect(device.frames()).toEqual([...errors, ...errors]);
    expect(host.frames()).toEqual([...errors, ...errors]);
  });

  it("drops frames over 64 KiB and delivers frames of exactly 64 KiB", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const prefix = `{"to":"h:${HOST_ID}","body":"`;
    const suffix = `"}`;
    const fitting = `${prefix}${"x".repeat(65536 - prefix.length - suffix.length)}${suffix}`;
    expect(new TextEncoder().encode(fitting).length).toBe(65536);
    room.webSocketMessage(device, fitting);
    expect(host.sent).toHaveLength(1);
    const oversized = `${fitting}x`;
    room.webSocketMessage(device, oversized);
    expect(host.sent).toHaveLength(1);
    expect(device.frames()).toEqual([{ from: "relay", body: { t: "error", code: "too_large" } }]);
  });

  it("pins the exact envelope bytes a host matches", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const deviceConn = connOf(device);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer", sdp: "v=0" } }));
    expect(host.sent).toEqual([`{"from":"d:${deviceConn}","body":{"t":"offer","sdp":"v=0"}}`]);
    room.webSocketMessage(host, JSON.stringify({ to: `d:${deviceConn}`, body: { t: "answer" } }));
    room.webSocketMessage(device, JSON.stringify({ to: "h:deadbeefdeadbeef", body: { t: "offer" } }));
    expect(device.sent).toEqual([
      `{"from":"h:${HOST_ID}","body":{"t":"answer"}}`,
      `{"from":"relay","body":{"t":"error","code":"no_target"}}`,
    ]);
  });

  it("pins the exact hosts notice bytes", async () => {
    const { room } = await setup();
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(await nextMessage(device)).toBe(`{"from":"relay","body":{"t":"hosts","items":[]}}`);
    const seen = nextMessage(device);
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" })));
    await room.alarm();
    expect(await seen).toBe(
      `{"from":"relay","body":{"t":"hosts","items":[{"host_id":"${HOST_ID}","label":"devbox"}]}}`,
    );
  });

  it("rejects malformed and binary frames", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    room.webSocketMessage(device, "not json");
    room.webSocketMessage(device, JSON.stringify({ body: 1 }));
    room.webSocketMessage(device, JSON.stringify({ to: 42 }));
    room.webSocketMessage(device, new ArrayBuffer(4));
    const errors = [{ from: "relay", body: { t: "error", code: "bad_frame" } }];
    expect(device.frames()).toEqual([...errors, ...errors, ...errors, ...errors]);
  });
});

describe("notify routing", () => {
  const notifyBody = {
    t: "notify",
    id: "s1",
    title: "Needs your approval",
    body: "Board ready",
    kind: "approval_needed",
    at: 1793100000_000,
  };

  it("forwards a notify to a device unchanged", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const deviceConn = connOf(device);
    room.webSocketMessage(host, JSON.stringify({ to: `d:${deviceConn}`, body: notifyBody }));
    expect(device.frames()).toEqual([{ from: `h:${HOST_ID}`, body: notifyBody }]);
  });

  it("drops a notify addressed to a guest, silently", async () => {
    const { state, room } = await setup();
    const guest = attachFake(state, "guest", { login: GUEST_LOGIN, uid: GUEST_UID });
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const guestConn = connOf(guest);
    room.webSocketMessage(host, JSON.stringify({ to: `d:${guestConn}`, body: notifyBody }));
    expect(guest.frames()).toEqual([]);
    // Anything else still routes: only the notify dies.
    room.webSocketMessage(host, JSON.stringify({ to: `d:${guestConn}`, body: { t: "answer", sdp: "v=0" } }));
    expect(guest.frames()).toEqual([{ from: `h:${HOST_ID}`, body: { t: "answer", sdp: "v=0" } }]);
  });
});

describe("pair_init rate limit", () => {
  it("allows 20 pair_init frames per 10 minutes from either role", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const deviceConn = connOf(device);
    for (let index = 0; index < 19; index += 1) {
      room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    }
    room.webSocketMessage(host, JSON.stringify({ to: `d:${deviceConn}`, body: { t: "pair_init" } }));
    expect(host.sent).toHaveLength(19);
    expect(device.sent).toHaveLength(1);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    expect(device.frames()).toEqual([
      { from: `h:${HOST_ID}`, body: { t: "pair_init" } },
      { from: "relay", body: { t: "error", code: "rate_limited" } },
    ]);
    expect(host.sent).toHaveLength(19);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } }));
    expect(host.sent).toHaveLength(20);
  });

  it("opens the window again after 10 minutes", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    for (let index = 0; index < 20; index += 1) {
      room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    }
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    expect(device.sent).toHaveLength(1);
    vi.advanceTimersByTime(600001);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    expect(device.sent).toHaveLength(1);
  });
});

describe("per-socket frame budget", () => {
  it("passes 30 frames, then closes the 31st with 4009 without forwarding", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const frame = JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } });
    for (let index = 0; index < 30; index += 1) {
      room.webSocketMessage(device, frame);
    }
    expect(host.sent).toHaveLength(30);
    expect(device.closed).toEqual([]);
    room.webSocketMessage(device, frame);
    expect(device.closed).toEqual([{ code: 4009, reason: "rate_limited" }]);
    expect(host.sent).toHaveLength(30);
    expect(device.sent).toEqual([]);
  });

  it("passes a paced trickle of 60 frames over 30 seconds", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const frame = JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } });
    for (let index = 0; index < 60; index += 1) {
      room.webSocketMessage(device, frame);
      vi.advanceTimersByTime(500);
    }
    expect(host.sent).toHaveLength(60);
    expect(device.closed).toEqual([]);
  });

  it("budgets each socket apart: one burst never closes its neighbor", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const first = attachFake(state, "device");
    const second = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const frame = JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } });
    for (let index = 0; index < 31; index += 1) {
      room.webSocketMessage(first, frame);
    }
    expect(first.closed).toEqual([{ code: 4009, reason: "rate_limited" }]);
    room.webSocketMessage(second, frame);
    expect(second.closed).toEqual([]);
    expect(host.sent).toHaveLength(31);
  });

  it("charges binary and oversized frames against the budget too", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    for (let index = 0; index < 15; index += 1) {
      room.webSocketMessage(device, new ArrayBuffer(4));
      room.webSocketMessage(device, "x".repeat(65537));
    }
    expect(device.sent).toHaveLength(30);
    expect(device.closed).toEqual([]);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } }));
    expect(device.closed).toEqual([{ code: 4009, reason: "rate_limited" }]);
    expect(device.sent).toHaveLength(30);
  });

  it("refills the budget after the window passes", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    const host = attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    const frame = JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } });
    for (let index = 0; index < 30; index += 1) {
      room.webSocketMessage(device, frame);
    }
    vi.advanceTimersByTime(10000);
    room.webSocketMessage(device, frame);
    expect(device.closed).toEqual([]);
    expect(host.sent).toHaveLength(31);
  });
});

describe("keepalive", () => {
  it("enables auto-response for plain-text pings in the constructor", async () => {
    const { state } = await setup();
    const pair = state.getWebSocketAutoResponse();
    expect(pair?.request).toBe("ping");
    expect(pair?.response).toBe("pong");
  });

  it("answers app pings to the relay with a pong", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    room.webSocketMessage(device, JSON.stringify({ to: "relay", body: { t: "ping" } }));
    expect(device.frames()).toEqual([{ from: "relay", body: { t: "pong" } }]);
    expect(device.sent).toEqual([`{"from":"relay","body":{"t":"pong"}}`]);
  });

  it("keeps pings outside the pair_init quota", async () => {
    vi.useFakeTimers();
    const { state, room } = await setup();
    const device = attachFake(state, "device");
    attachFake(state, "host", { host_id: HOST_ID, label: "devbox" });
    for (let index = 0; index < 20; index += 1) {
      room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    }
    // The quota is spent, but a ping still pongs instead of rate-limiting.
    room.webSocketMessage(device, JSON.stringify({ to: "relay", body: { t: "ping" } }));
    expect(device.frames()).toEqual([{ from: "relay", body: { t: "pong" } }]);
    room.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    expect(device.frames()).toEqual([
      { from: "relay", body: { t: "pong" } },
      { from: "relay", body: { t: "error", code: "rate_limited" } },
    ]);
  });
});

describe("connection ids", () => {
  it("conn_ids_are_unique_uuids", () => {
    const ids = Array.from({ length: 100 }, () => `d:${newConnId()}`);
    expect(new Set(ids).size).toBe(100);
    for (const id of ids) {
      expect(id).toMatch(/^d:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });
});

describe("eviction", () => {
  it("room_state_survives_eviction", async () => {
    // Workerd never evicts on demand, so the test replays one by hand: a
    // room populates its state, its writes drain, and a fresh room over
    // the same storage adopts the carried sockets.
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    const device = attachFake(firstState, "device");
    const deviceConn = connOf(device);
    const guest = attachFake(firstState, "guest", { login: GUEST_LOGIN, uid: GUEST_UID });
    const guestConn = connOf(guest);
    const host = attachFake(firstState, "host", { host_id: HOST_ID, label: "devbox" });
    const inviteHash = "e7".repeat(32);
    first.webSocketMessage(
      host,
      JSON.stringify({
        to: "room",
        body: {
          t: "guest_allow",
          uids: [GUEST_UID],
          invites: [{ code_hash: inviteHash, uid: GUEST_UID, expires: 9999999999 }],
        },
      }),
    );
    for (let index = 0; index < 20; index += 1) {
      first.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    }
    expect(host.sent).toHaveLength(20);
    await firstState.drainWrites();

    const secondState = new FakeRoomState(shared);
    secondState.adopt(firstState.getWebSockets());
    const second = new UserRoom(secondState);
    await second.ready;
    expect(second.guestAllow).toEqual([GUEST_UID]);
    expect(second.guestInvites).toEqual([{ code_hash: inviteHash, uid: GUEST_UID, expires: 9999999999 }]);
    expect(second.pairInit).toEqual(first.pairInit);
    expect(second.pairInit).toHaveLength(20);

    // Carried sockets keep routing under their old addresses.
    second.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } }));
    expect(host.frames().at(-1)).toEqual({ from: `d:${deviceConn}`, body: { t: "offer" } });
    second.webSocketMessage(host, JSON.stringify({ to: `d:${deviceConn}`, body: { t: "answer" } }));
    expect(device.frames().at(-1)).toEqual({ from: `h:${HOST_ID}`, body: { t: "answer" } });
    second.webSocketMessage(guest, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "offer" } }));
    expect(host.frames().at(-1)).toEqual({
      from: `d:${guestConn}`,
      login: GUEST_LOGIN,
      uid: GUEST_UID,
      body: { t: "offer" },
    });

    // The invites survived: the invited guest connects, a stranger 403s.
    const invited = (await second.fetch(
      upgradeRequest("guest", {
        "x-relay-login": "second",
        "x-relay-uid": String(GUEST_UID),
        "x-relay-invite-hash": inviteHash,
      }),
    ));
    expect(invited.status).toBe(101);
    const stranger = (await second.fetch(
      upgradeRequest("guest", {
        "x-relay-login": "stranger",
        "x-relay-uid": "999",
        "x-relay-invite-hash": inviteHash,
      }),
    ));
    expect(stranger.status).toBe(403);

    // The pair quota survived too: the next attempt rate-limits.
    second.webSocketMessage(device, JSON.stringify({ to: `h:${HOST_ID}`, body: { t: "pair_init" } }));
    expect(device.frames().at(-1)).toEqual({ from: "relay", body: { t: "error", code: "rate_limited" } });
  });
});

describe("live room", () => {
  it("round-trips through the real Durable Object", async () => {
    const namespace = (env as unknown as Env).USER_ROOM;
    const stub = namespace.get(namespace.idFromName("room-self-test"));
    const deviceResponse = await stub.fetch(upgradeRequest("device"));
    expect(deviceResponse.status).toBe(101);
    const device = clientOf(deviceResponse);
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
    // Listen before the host fetch: the broadcast can land while stub.fetch
    // itself is still resolving.
    const withHost = nextMessage(device);
    const hostResponse = await stub.fetch(
      upgradeRequest("host", { "x-relay-host-id": OTHER_HOST_ID, "x-relay-label": "live" }),
    );
    expect(hostResponse.status).toBe(101);
    const host = clientOf(hostResponse);
    host.accept();
    expect(JSON.parse(await withHost)).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: OTHER_HOST_ID, label: "live" }] },
    });
    const atHost = nextMessage(host);
    device.send(JSON.stringify({ to: `h:${OTHER_HOST_ID}`, body: { t: "offer" } }));
    const received = JSON.parse(await atHost) as { from: string; body: unknown };
    expect(received.body).toEqual({ t: "offer" });
    const atDevice = nextMessage(device);
    host.send(JSON.stringify({ to: received.from, body: { t: "answer" } }));
    expect(JSON.parse(await atDevice)).toEqual({
      from: `h:${OTHER_HOST_ID}`,
      body: { t: "answer" },
    });
  }, 30_000); // a cold real object under the full suite's load exceeds the 5 s default

  it("refuses the 9th device on the real object", async () => {
    const namespace = (env as unknown as Env).USER_ROOM;
    const stub = namespace.get(namespace.idFromName("room-self-ninth"));
    for (let index = 0; index < 8; index += 1) {
      const response = await stub.fetch(upgradeRequest("device"));
      expect(response.status).toBe(101);
      clientOf(response).accept();
    }
    const started = Date.now();
    const ninth = await stub.fetch(upgradeRequest("device"));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(ninth.status).toBe(429);
    expect(await ninth.json()).toEqual({ error: "too_many_devices" });
  });

  it("answers app pings on the real object", async () => {
    const namespace = (env as unknown as Env).USER_ROOM;
    const stub = namespace.get(namespace.idFromName("room-self-ping"));
    const deviceResponse = await stub.fetch(upgradeRequest("device"));
    expect(deviceResponse.status).toBe(101);
    const device = clientOf(deviceResponse);
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
    const pong = nextMessage(device);
    device.send(JSON.stringify({ to: "relay", body: { t: "ping" } }));
    expect(JSON.parse(await pong)).toEqual({
      from: "relay",
      body: { t: "pong" },
    });
  });

  it("closes a bursting socket with 4009 on the real object", async () => {
    const namespace = (env as unknown as Env).USER_ROOM;
    const stub = namespace.get(namespace.idFromName("room-self-budget"));
    const deviceResponse = await stub.fetch(upgradeRequest("device"));
    expect(deviceResponse.status).toBe(101);
    const device = clientOf(deviceResponse);
    device.accept();
    await nextMessage(device);
    const hostResponse = await stub.fetch(
      upgradeRequest("host", { "x-relay-host-id": OTHER_HOST_ID, "x-relay-label": "live" }),
    );
    expect(hostResponse.status).toBe(101);
    clientOf(hostResponse).accept();
    const closed = nextClose(device);
    const frame = JSON.stringify({ to: `h:${OTHER_HOST_ID}`, body: { t: "offer" } });
    for (let index = 0; index < 60; index += 1) {
      device.send(frame);
    }
    expect(await closed).toBe(4009);
  });
});

describe("host sign-in expiry", () => {
  const rejectedUrl = (hostId: string, label: string, at: number): string =>
    `https://user-room/internal/host-rejected?${new URLSearchParams({ host_id: hostId, label, rejected_at: String(at) })}`;
  const seenUrl = (hostId: string, uid: number, label: string): string =>
    `https://user-room/internal/host-seen?${new URLSearchParams({ host_id: hostId, uid: String(uid), label })}`;

  it("shows a rejected host as needs_login", async () => {
    const { room } = await setup();
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [] },
    });
    const pushed = nextMessage(device);
    const recorded = (await room.fetch(new Request(rejectedUrl(HOST_ID, "devbox", 1700000000), { method: "POST" })));
    expect(recorded.status).toBe(200);
    await room.alarm();
    expect(JSON.parse(await pushed)).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "needs_login" }] },
    });
  });

  it("lists live hosts first, then expired hosts sorted by id", async () => {
    const { room } = await setup();
    (await room.fetch(upgradeRequest("host", { "x-relay-host-id": OTHER_HOST_ID, "x-relay-label": "live" })));
    expect((await room.fetch(new Request(rejectedUrl(OTHER_HOST_ID, "live", 1700000001), { method: "POST" }))).status).toBe(
      200,
    );
    expect((await room.fetch(new Request(rejectedUrl(HOST_ID, "devbox", 1700000000), { method: "POST" }))).status).toBe(
      200,
    );
    const device = clientOf((await room.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: {
        t: "hosts",
        items: [
          { host_id: OTHER_HOST_ID, label: "live" },
          { host_id: HOST_ID, label: "devbox", state: "needs_login" },
        ],
      },
    });
  });

  it("clears the rejection when the host connects and keeps live items stateless", async () => {
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    const device = clientOf((await first.fetch(upgradeRequest("device"))));
    device.accept();
    await nextMessage(device);
    expect((await first.fetch(new Request(rejectedUrl(HOST_ID, "devbox", 1700000000), { method: "POST" }))).status).toBe(
      200,
    );
    await first.alarm();
    expect(JSON.parse(await nextMessage(device)).body.items).toEqual([
      { host_id: HOST_ID, label: "devbox", state: "needs_login" },
    ]);
    const cleared = nextMessage(device);
    (await first.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" })));
    await first.alarm();
    const frame = JSON.parse(await cleared);
    expect(frame).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox" }] },
    });
    expect("state" in frame.body.items[0]).toBe(false);
    expect(first.rejected).toEqual({});
    await firstState.drainWrites();
    const second = new UserRoom(new FakeRoomState(shared));
    await second.ready;
    expect(second.rejected).toEqual({});
  });

  it("persists rejections and the directory over a shared-map eviction", async () => {
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    expect((await first.fetch(new Request(seenUrl(HOST_ID, 456, "devbox"), { method: "POST" }))).status).toBe(200);
    expect((await first.fetch(new Request(rejectedUrl(HOST_ID, "devbox", 1700000000), { method: "POST" }))).status).toBe(
      200,
    );
    await firstState.drainWrites();
    const second = new UserRoom(new FakeRoomState(shared));
    await second.ready;
    expect(second.rejected).toEqual({ [HOST_ID]: { rejected_at: 1700000000, label: "devbox" } });
    expect(second.directory[HOST_ID]).toMatchObject({ uid: 456, label: "devbox" });
    const lookup = (await second.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}`)));
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toEqual({ uid: 456, label: "devbox" });
    const device = clientOf((await second.fetch(upgradeRequest("device"))));
    device.accept();
    expect(JSON.parse(await nextMessage(device))).toEqual({
      from: "relay",
      body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "needs_login" }] },
    });
  });

  it("answers the directory lookup and 404s unknown hosts", async () => {
    const { room } = await setup();
    expect((await room.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}`))).status).toBe(404);
    expect((await room.fetch(new Request(seenUrl(HOST_ID, 456, "devbox"), { method: "POST" }))).status).toBe(200);
    const found = (await room.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}`)));
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ uid: 456, label: "devbox" });
  });

  it("matches token_hash in the directory without exposing it and persists it across eviction", async () => {
    const shared = new Map<string, unknown>();
    const firstState = new FakeRoomState(shared);
    const first = new UserRoom(firstState);
    await first.ready;
    const goodHash = await sha256Hex("gho_real");
    const badHash = await sha256Hex("gho_junk");

    // Legacy row without token_hash never matches a bare 401 hash check.
    expect((await first.fetch(new Request(seenUrl(OTHER_HOST_ID, 456, "legacy"), { method: "POST" }))).status).toBe(200);
    const legacy = await (await first.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${OTHER_HOST_ID}&token_hash=${goodHash}`))).json();
    expect(legacy).toEqual({ uid: 456, label: "legacy", token_matched: false });

    // Malformed token_hash is rejected on both seen and lookup.
    expect(
      (await first.fetch(new Request(`${seenUrl(HOST_ID, 456, "devbox")}&token_hash=not-a-hash`, { method: "POST" }))).status,
    ).toBe(400);
    expect(
      (await first.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}&token_hash=not-a-hash`))).status,
    ).toBe(400);

    // Valid token_hash persists across eviction and never leaves the DO in lookup responses.
    expect(
      (await first.fetch(new Request(`${seenUrl(HOST_ID, 456, "devbox")}&token_hash=${goodHash}`, { method: "POST" }))).status,
    ).toBe(200);
    await firstState.drainWrites();
    const second = new UserRoom(new FakeRoomState(shared));
    await second.ready;

    const bare = await (await second.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}`))).json();
    expect(bare).toEqual({ uid: 456, label: "devbox" });

    const matched = await (await second.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}&token_hash=${goodHash}`))).json();
    expect(matched).toEqual({ uid: 456, label: "devbox", token_matched: true });
    expect("token_hash" in matched).toBe(false);

    const mismatched = await (await second.fetch(new Request(`https://user-room/internal/host-lookup?host_id=${HOST_ID}&token_hash=${badHash}`))).json();
    expect(mismatched).toEqual({ uid: 456, label: "devbox", token_matched: false });
    expect("token_hash" in mismatched).toBe(false);
  });

  it("parseStoredDirectory keeps rows without token_hash and skips malformed hashes", async () => {
    const validHash = await sha256Hex("gho_real");
    expect(
      parseStoredDirectory({
        [HOST_ID]: { uid: 456, label: "with-hash", seen_at: 1700000000, token_hash: validHash },
        [OTHER_HOST_ID]: { uid: 456, label: "legacy", seen_at: 1700000000 },
        "2222222222222222": { uid: 456, label: "bad-hash", seen_at: 1700000000, token_hash: "short" },
      }),
    ).toEqual({
      [HOST_ID]: { uid: 456, label: "with-hash", seen_at: 1700000000, token_hash: validHash },
      [OTHER_HOST_ID]: { uid: 456, label: "legacy", seen_at: 1700000000 },
    });
  });

  it("caps rejections at 20, pruning the oldest", async () => {
    const { room } = await setup();
    for (let index = 0; index < 21; index += 1) {
      const id = index.toString(16).padStart(16, "0");
      const recorded = (await room.fetch(new Request(rejectedUrl(id, "h", 1700000000 + index), { method: "POST" })));
      expect(recorded.status).toBe(200);
    }
    expect(Object.keys(room.rejected)).toHaveLength(20);
    expect(room.rejected["0000000000000000"]).toBeUndefined();
    expect(room.rejected["0000000000000014"]).toEqual({ rejected_at: 1700000020, label: "h" });
  });
});

describe("POST /internal/notify", () => {
  const payload = {
    id: "turn-daily-2026-12-22",
    title: "Relay TURN budget at 80%",
    body: "8 of 10 credentials issued today; resets 2026-12-23T00:00:00.000Z.",
    kind: "finished",
    at: 1793100000000,
  };

  function notifyRequest(fields: Record<string, string>): Request {
    return new Request(`https://user-room/internal/notify?${new URLSearchParams(fields)}`, {
      method: "POST",
    });
  }

  function notifyFields(overrides: Record<string, string> = {}): Record<string, string> {
    return {
      id: payload.id,
      title: payload.title,
      body: payload.body,
      kind: payload.kind,
      at: String(payload.at),
      ...overrides,
    };
  }

  it("fans the notification to devices but never to guests", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device", { login: "octo", uid: 123 });
    const guest = attachFake(state, "guest", { login: "invited", uid: 333 });
    const reply = (await room.fetch(notifyRequest(notifyFields())));
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ ok: true, delivered: 1 });
    expect(device.frames()).toEqual([
      { from: "relay", body: { t: "notify", ...payload } },
    ]);
    expect(guest.sent).toEqual([]);
  });

  it("refuses a malformed notification without fanning", async () => {
    const { state, room } = await setup();
    const device = attachFake(state, "device", { login: "octo", uid: 123 });
    const bad: Record<string, string>[] = [
      notifyFields({ kind: "unknown" }),
      notifyFields({ title: "" }),
      notifyFields({ body: "x".repeat(201) }),
      notifyFields({ at: "never" }),
      { id: payload.id },
    ];
    for (const fields of bad) {
      const reply = (await room.fetch(notifyRequest(fields)));
      expect(reply.status).toBe(400);
      expect(await reply.json()).toEqual({ error: "bad_notify" });
    }
    expect(device.sent).toEqual([]);
  });
});
