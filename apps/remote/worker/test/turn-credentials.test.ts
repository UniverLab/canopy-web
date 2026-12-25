// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomAttachment } from "../src/protocol.js";
import {
  normalizeDevice,
  parseStoredTurnCredentials,
} from "../src/room-turn-credentials.js";
import { UserRoom, newConnId, type RoomEnv } from "../src/room.js";
import { revokeCredential } from "../src/turn-revoke.js";
import type { RoomNamespace, RoomStub } from "../src/ws.js";
import { FakeRoomState, type FakeRoomSocket } from "./fakes.js";

const ENV = { TURN_KEY_ID: "key-1", TURN_KEY_API_TOKEN: "secret-token" };

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** Stub Cloudflare's revoke endpoint; returns the URLs it was asked for. */
function stubRevoke(status = 204): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(null, { status });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A user room named `name` (its uid) over a fresh fake state. */
async function roomFor(name: string, env: RoomEnv = ENV): Promise<{ state: FakeRoomState; room: UserRoom }> {
  const state = new FakeRoomState();
  Object.assign(state, { id: { name } });
  const room = new UserRoom(state, env);
  await room.ready;
  return { state, room };
}

/** File credentials the way the Worker does after a mint. */
async function issue(
  room: UserRoom,
  state: FakeRoomState,
  ids: string[],
  params: Record<string, string> = {},
): Promise<void> {
  const query = new URLSearchParams({ ids: ids.join(","), exp: String(nowSec() + 3600), ...params });
  const response = (await room.fetch(new Request(`https://user-room/internal/turn-issued?${query}`, { method: "POST" })));
  expect(response.status).toBe(200);
  await state.drainWrites();
}

/** A session's sign-out, as the Worker sends it to the caller's room. */
async function logout(room: UserRoom, state: FakeRoomState, jti: string): Promise<Response> {
  const response = (await room.fetch(
    new Request(`https://user-room/internal/session-logout?jti=${jti}`, { method: "POST" }),
  ));
  await state.drainWrites();
  return response;
}

/** A host socket attached to `room`, carrying the host id the frames name. */
function attachHost(state: FakeRoomState, hostId: string): FakeRoomSocket {
  const socket = state.makeSocket();
  state.acceptWebSocket(socket);
  const attachment: RoomAttachment = { role: "host", conn: newConnId(), host_id: hostId };
  socket.serializeAttachment(attachment);
  return socket;
}

/** Deliver a management frame from a host socket and drain what it scheduled. */
async function hostFrame(
  room: UserRoom,
  state: FakeRoomState,
  host: FakeRoomSocket,
  body: Record<string, unknown>,
): Promise<void> {
  room.webSocketMessage(host, JSON.stringify({ to: "room", body }));
  await state.drainWrites();
}

describe("TURN credential ledger rules", () => {
  it("keeps only unexpired, well-formed records and drops the rest", () => {
    const now = nowSec();
    const stored = [
      { id: "expired", device: "d", exp: now - 1 },
      { id: "", device: "d", exp: now + 60 },
      { id: "fresh", device: "dev-1", jti: "s1", exp: now + 60 },
    ];
    const parsed = parseStoredTurnCredentials(stored, now);
    expect(parsed).toEqual([{ id: "fresh", device: "dev-1", jti: "s1", exp: now + 60 }]);
  });

  it("accepts only the documented device id shape", () => {
    expect(normalizeDevice("a1b2c3d4e5f60708")).toBe("a1b2c3d4e5f60708");
    expect(normalizeDevice("has space")).toBe("");
    expect(normalizeDevice("x".repeat(65))).toBe("");
    expect(normalizeDevice(undefined)).toBe("");
  });
});

describe("revokeCredential", () => {
  it("posts the revoke call for one identifier with the key and bearer token", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    await revokeCredential(ENV, "cred-a", fetchImpl);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/cred-a/revoke");
    expect(seen[0]?.init?.method).toBe("POST");
    expect(seen[0]?.init?.headers).toEqual({ authorization: "Bearer secret-token" });
  });

  it("logs the failure without the identifier and never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rejecting = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    await expect(revokeCredential(ENV, "cred-secret-id", rejecting)).resolves.toBeUndefined();
    const broken = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    await expect(revokeCredential(ENV, "cred-secret-id", broken)).resolves.toBeUndefined();
    const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("remote: TURN revoke failed");
    expect(logged).not.toContain("cred-secret-id");
  });
});

describe("sign-out revokes the session's credentials", () => {
  it("revokes only the credentials issued to the signing-out session", async () => {
    const { state, room } = await roomFor("1");
    const calls = stubRevoke();
    await issue(room, state, ["cred-a"], { jti: "s1", device: "dev-1" });
    await issue(room, state, ["cred-b"], { jti: "s2", device: "dev-2" });

    const response = await logout(room, state, "s1");
    expect(response.status).toBe(200);
    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-a/revoke"]);

    await logout(room, state, "s2");
    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-a/revoke", "cred-b/revoke"]);
  });

  it("answers the sign-out and logs the failure when revocation fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { state, room } = await roomFor("1");
    stubRevoke(500);
    await issue(room, state, ["cred-fail-id"], { jti: "s1" });

    const response = await logout(room, state, "s1");
    expect(response.status).toBe(200);
    const logged = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("remote: TURN revoke failed");
    expect(logged).not.toContain("cred-fail-id");
  });
});

describe("requirement 5: a declared device is not trusted", () => {
  it("keeps another session's credential alive when a session declares its device", async () => {
    const { state, room } = await roomFor("1");
    const calls = stubRevoke();
    // Session s2 declares device dev-1, which belongs to session s1.
    await issue(room, state, ["cred-s2"], { jti: "s2", device: "dev-1" });

    await logout(room, state, "s1");
    expect(calls).toEqual([]);

    const host = attachHost(state, "host-1");
    await hostFrame(room, state, host, { t: "device_removed", device_id: "dev-1" });
    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-s2/revoke"]);
  });

  it("keeps the other account's credentials when a device is removed in this account", async () => {
    const accountA = await roomFor("1");
    const accountB = await roomFor("2");
    const calls = stubRevoke();
    await issue(accountA.room, accountA.state, ["cred-a"], { jti: "sa", device: "dev-1" });
    await issue(accountB.room, accountB.state, ["cred-b"], { jti: "sb", device: "dev-1" });

    const hostA = attachHost(accountA.state, "host-a");
    await hostFrame(accountA.room, accountA.state, hostA, { t: "device_removed", device_id: "dev-1" });
    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-a/revoke"]);

    const hostB = attachHost(accountB.state, "host-b");
    await hostFrame(accountB.room, accountB.state, hostB, { t: "device_removed", device_id: "dev-1" });
    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-a/revoke", "cred-b/revoke"]);
  });

  it("revokes a removed device's credentials minted for another owner room too", async () => {
    const { state, room } = await roomFor("1");
    const calls = stubRevoke();
    // The account's device dev-1 minted for room 7 (owner-tagged) and for itself.
    await issue(room, state, ["cred-for-7"], { jti: "s1", device: "dev-1", owner: "7" });
    await issue(room, state, ["cred-own"], { jti: "s1", device: "dev-1" });
    await issue(room, state, ["cred-other-device"], { jti: "s2", device: "dev-2", owner: "7" });

    const host = attachHost(state, "host-1");
    await hostFrame(room, state, host, { t: "device_removed", device_id: "dev-1" });
    expect(calls.map((url) => url.split("/credentials/")[1]).sort()).toEqual(["cred-for-7/revoke", "cred-own/revoke"]);
  });

  it("refuses a device_removed frame with a malformed device id", async () => {
    const { state, room } = await roomFor("1");
    const calls = stubRevoke();
    await issue(room, state, ["cred-keep"], { jti: "s1", device: "dev-1" });
    const host = attachHost(state, "host-1");
    room.webSocketMessage(host, JSON.stringify({ to: "room", body: { t: "device_removed", device_id: "bad id" } }));
    await state.drainWrites();
    expect(calls).toEqual([]);
  });
});

describe("guest drop revokes the owner's credentials held by the guest", () => {
  it("revokes owner-tagged credentials in the guest's room and keeps the guest's own", async () => {
    const owner = await roomFor("1");
    const guest = await roomFor("2");
    const calls = stubRevoke();
    const rooms: RoomNamespace = {
      idFromName: (name: string) => name,
      get: (id: unknown): RoomStub => ({
        fetch: async (request: Request) => (id === "2" ? (await guest.room.fetch(request)) : (await owner.room.fetch(request))),
      }),
    };
    const ownerWithRooms = new UserRoom(owner.state, { ...ENV, USER_ROOM: rooms });
    await ownerWithRooms.ready;

    // Guest uid 2 holds one credential for owner 1 and one of its own.
    await issue(guest.room, guest.state, ["cred-for-owner"], { jti: "g1", owner: "1", device: "" });
    await issue(guest.room, guest.state, ["cred-own"], { jti: "g1", device: "" });

    const host = attachHost(owner.state, "host-1");
    await hostFrame(ownerWithRooms, owner.state, host, { t: "guest_allow", uids: [2] });
    await hostFrame(ownerWithRooms, owner.state, host, { t: "guest_allow", uids: [] });
    await guest.state.drainWrites();
    await owner.state.drainWrites();

    expect(calls.map((url) => url.split("/credentials/")[1])).toEqual(["cred-for-owner/revoke"]);
  });
});
