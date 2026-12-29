// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomAttachment } from "../src/protocol.js";
import { closeCodeToEcho } from "../src/room-close.js";
import { UserRoom, newConnId } from "../src/room.js";
import { FakeRoomState, FakeRoomSocket } from "./fakes.js";

const HOST_ID = "0123456789abcdef";
const GUEST_LOGIN = "close-test-guest";
const GUEST_UID = 424242;

async function setup(): Promise<{ state: FakeRoomState; room: UserRoom }> {
  const state = new FakeRoomState();
  const room = new UserRoom(state);
  await room.ready;
  return { state, room };
}

/** An accepted fake socket, with a fresh id like fetch assigns. */
function attach(
  state: FakeRoomState,
  role: "device" | "host" | "guest",
  extra: { host_id?: string; label?: string; login?: string; uid?: number; opened_at?: number } = {},
): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  const attachment: RoomAttachment = { role, conn: newConnId(), ...extra };
  socket.serializeAttachment(attachment);
  return socket;
}

/** Every console.warn line the room wrote since the test began. */
let logs: string[] = [];

beforeEach(() => {
  logs = [];
  vi.spyOn(console, "warn").mockImplementation((message?: unknown) => {
    logs.push(String(message));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("closeCodeToEcho", () => {
  it("echoes sendable codes and drops the rest", () => {
    const cases: Array<{ code: number | undefined; expected: number | undefined }> = [
      { code: 1000, expected: 1000 },
      { code: 1001, expected: 1001 },
      { code: 1002, expected: 1002 },
      { code: 3000, expected: 3000 },
      { code: 4003, expected: 4003 },
      { code: 4999, expected: 4999 },
      { code: 1005, expected: undefined },
      { code: 1006, expected: undefined },
      { code: 1015, expected: undefined },
      { code: 5000, expected: undefined },
      { code: 999, expected: undefined },
      { code: undefined, expected: undefined },
    ];
    for (const { code, expected } of cases) {
      expect(closeCodeToEcho(code)).toBe(expected);
    }
  });
});

describe("webSocketClose echo", () => {
  it("never throws for unsendable codes and closes without code or reason", async () => {
    const { room, state } = await setup();
    for (const code of [1005, 1006, 1015]) {
      const socket = attach(state, "device");
      expect(() => room.webSocketClose(socket, code, "lost")).not.toThrow();
      expect(socket.closed).toEqual([{ code: undefined, reason: undefined }]);
    }
  });

  it("echoes sendable codes with their reason", async () => {
    const { room, state } = await setup();
    for (const [code, reason] of [
      [1001, "away"],
      [1000, "gone"],
    ] as Array<[number, string]>) {
      const socket = attach(state, "device");
      expect(() => room.webSocketClose(socket, code, reason)).not.toThrow();
      expect(socket.closed).toEqual([{ code, reason }]);
    }
  });

  it("leaves the hosts list when a host closes with 1006", async () => {
    const { state, room } = await setup();
    const device = attach(state, "device");
    attach(state, "host", { host_id: HOST_ID, label: "devbox" });
    const host = state.getWebSockets().find((socket) => socket.deserializeAttachment()?.role === "host");
    if (host === undefined) {
      throw new Error("expected the host socket to be attached");
    }
    expect(() => room.webSocketClose(host, 1006, "lost")).not.toThrow();
    await room.alarm();
    // The echo drops the socket, so the gone host stays named as reconnecting.
    expect(device.frames()).toEqual([
      {
        from: "relay",
        body: { t: "hosts", items: [{ host_id: HOST_ID, label: "devbox", state: "reconnecting" }] },
      },
    ]);
  });

  it("announces device_left when a guest closes with 1006", async () => {
    const { state, room } = await setup();
    const host = attach(state, "host", { host_id: HOST_ID, label: "devbox" });
    const guest = attach(state, "guest", { login: GUEST_LOGIN, uid: GUEST_UID });
    const guestConn = guest.deserializeAttachment()?.conn;
    if (guestConn === undefined) {
      throw new Error("expected the guest socket to carry a conn");
    }
    expect(() => room.webSocketClose(guest, 1006, "lost")).not.toThrow();
    expect(host.frames()).toEqual([
      {
        from: "relay",
        body: { t: "device_left", conn: guestConn, role: "guest", login: GUEST_LOGIN, uid: GUEST_UID },
      },
    ]);
  });
});

describe("socket_close log line", () => {
  it("logs a host closing with 1006 after a known lifetime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const { state, room } = await setup();
    const host = attach(state, "host", {
      host_id: "abcdef0123456789",
      label: "secret-label",
      opened_at: Date.now() - 125_000,
    });
    room.webSocketClose(host, 1006, "connection reset");
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["event", "role", "code", "clean", "seconds", "via"]);
    expect(parsed).toEqual({
      event: "socket_close",
      role: "host",
      code: 1006,
      clean: null,
      seconds: 125,
      via: "close",
    });
    for (const secret of ["abcdef0123456789", "secret-label", "connection reset"]) {
      expect(logs[0]).not.toContain(secret);
    }
  });

  it("logs a guest closing clean with 1000", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const { state, room } = await setup();
    const guest = attach(state, "guest", { login: "secret-login", uid: GUEST_UID, opened_at: Date.now() });
    room.webSocketClose(guest, 1000, "bye", true);
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["event", "role", "code", "clean", "seconds", "via"]);
    expect(parsed).toEqual({
      event: "socket_close",
      role: "guest",
      code: 1000,
      clean: true,
      seconds: 0,
      via: "close",
    });
    for (const secret of ["secret-login", String(GUEST_UID), "bye"]) {
      expect(logs[0]).not.toContain(secret);
    }
  });

  it("logs an error close without a code", async () => {
    const { state, room } = await setup();
    const device = attach(state, "device");
    room.webSocketError(device);
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["event", "role", "code", "clean", "seconds", "via"]);
    expect(parsed).toEqual({
      event: "socket_close",
      role: "device",
      code: null,
      clean: false,
      seconds: null,
      via: "error",
    });
  });
});
