// SPDX-License-Identifier: Apache-2.0
// The hosts list's `mcp` flag: present and true only for a live host whose
// socket synced its MCP tokens, absent for every other host, so an older
// client sees the list it always saw. The flag lives in the attachment only.
import { describe, expect, it } from "vitest";
import type { RoomAttachment } from "../src/protocol.js";
import { newConnId, UserRoom, type RoomSocket } from "../src/room.js";
import { hostItemsOf } from "../src/room-hosts.js";
import { isTokenSync } from "../src/room-mcp.js";
import { FakeRoomState, FakeRoomSocket } from "./fakes.js";

function socket(attachment: RoomAttachment): RoomSocket {
  return {
    accept: () => undefined,
    serializeAttachment: () => undefined,
    deserializeAttachment: () => attachment,
    send: () => undefined,
    close: () => undefined,
  };
}

const NO_REJECTIONS = {};

describe("the hosts list's mcp flag", () => {
  it("marks only the live host whose socket synced its MCP tokens", () => {
    const items = hostItemsOf(
      [
        socket({ role: "host", conn: "1", host_id: "b", label: "B", mcp: true }),
        socket({ role: "host", conn: "2", host_id: "a", label: "A" }),
      ],
      NO_REJECTIONS,
    );
    expect(items).toEqual([
      { host_id: "a", label: "A" },
      { host_id: "b", label: "B", mcp: true },
    ]);
  });

  it("omits the field entirely when no socket synced, so old clients see the same list", () => {
    const items = hostItemsOf([socket({ role: "host", conn: "1", host_id: "a", label: "A" })], NO_REJECTIONS);
    expect(Object.keys(items[0]!)).toEqual(["host_id", "label"]);
  });

  it("recognises the sync frame only", () => {
    expect(isTokenSync({ type: "mcp_token_sync", tokens: [] })).toBe(true);
    expect(isTokenSync({ type: "mcp_token_revoke", token_id: "x" })).toBe(false);
    expect(isTokenSync(null)).toBe(false);
  });
});

// The room half of the flag: an accepted mcp_token_sync on a host socket
// marks its attachment and pushes the hosts list again; the flag dies with
// the socket, so a reconnect without a sync shows no mcp.
async function setup(): Promise<{ state: FakeRoomState; room: UserRoom }> {
  const state = new FakeRoomState();
  const room = new UserRoom(state);
  await room.ready;
  return { state, room };
}

function attach(
  state: FakeRoomState,
  role: "device" | "host" | "guest",
  extra: Partial<RoomAttachment> = {},
): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  socket.serializeAttachment({ role, conn: newConnId(), ...extra });
  return socket;
}

function syncMessage(tokens: unknown): string {
  return JSON.stringify({ to: "room", body: { type: "mcp_token_sync", tokens } });
}

/** The items of the socket's latest hosts notice, or undefined when none arrived. */
function lastHostsItems(socket: FakeRoomSocket): unknown {
  const frames = socket.frames().filter((frame) => (frame.body as { t?: string }).t === "hosts");
  const last = frames[frames.length - 1];
  return (last?.body as { items?: unknown } | undefined)?.items;
}

describe("the flag on the wire", () => {
  it("marks only the synced host, even for an empty token list", async () => {
    const { state, room } = await setup();
    const device = attach(state, "device");
    const guest = attach(state, "guest", { uid: 7, login: "guest" });
    const synced = attach(state, "host", { host_id: "a", label: "A" });
    attach(state, "host", { host_id: "b", label: "B" });

    room.webSocketMessage(synced, syncMessage([]));
    await room.alarm();

    expect(lastHostsItems(device)).toEqual([
      { host_id: "a", label: "A", mcp: true },
      { host_id: "b", label: "B" },
    ]);
    // Guests never see the hosts list at all.
    expect(guest.frames().some((frame) => (frame.body as { t?: string }).t === "hosts")).toBe(false);
  });

  it("a rejected sync leaves every host unmarked", async () => {
    const { state, room } = await setup();
    const device = attach(state, "device");
    const host = attach(state, "host", { host_id: "a", label: "A" });

    room.webSocketMessage(host, syncMessage("not-a-list"));
    await room.alarm();

    expect(lastHostsItems(device)).toEqual([{ host_id: "a", label: "A" }]);
  });

  it("a reconnect without a new sync shows no mcp", async () => {
    const { state, room } = await setup();
    const device = attach(state, "device");
    const first = attach(state, "host", { host_id: "a", label: "A" });
    room.webSocketMessage(first, syncMessage([]));
    await room.alarm();
    expect(lastHostsItems(device)).toEqual([{ host_id: "a", label: "A", mcp: true }]);

    // The runtime drops a closed socket before calling webSocketClose.
    state.remove(first);
    room.webSocketClose(first, 1000, "gone");
    attach(state, "host", { host_id: "a", label: "A" });
    await room.alarm();

    expect(lastHostsItems(device)).toEqual([{ host_id: "a", label: "A" }]);
  });
});
