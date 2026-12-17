// SPDX-License-Identifier: Apache-2.0
/**
 * Logout and expiry close live sockets: the device door records the
 * session jti and exp on the attachment, POST /auth/logout tells the
 * caller's room to close that session's sockets, the room alarm closes
 * expired sessions and re-arms to the nearest exp, and a SESSION_REVOKED
 * read failure answers 503 at the doors instead of passing.
 */
import { describe, expect, it } from "vitest";
import {
  handleLogout,
  handleMe,
  signSession,
  verifySession,
  verifySessionDetailed,
  type AuthEnv,
} from "../src/auth.js";
import { b64urlDecode, b64urlEncode } from "../src/codec.js";
import { SESSION_LOGOUT_PATH, type RoomAttachment } from "../src/protocol.js";
import { UserRoom } from "../src/room.js";
import { handleTurn, type TurnEnv } from "../src/turn.js";
import { handleDeviceWs, type RoomNamespace, type RoomStub, type WsEnv } from "../src/ws.js";
import { FakeRevokedKV, FakeRoomState, FakeTurnNamespace } from "./fakes.js";

const ORIGIN = "https://remote.univerlab.org";
const SECRET = "test-session-secret-that-is-long-enough";
const HOST_ID = "0123456789abcdef";

/** A revocation set whose reads fail: the outage the doors fail closed on. */
class ThrowingRevokedKV extends FakeRevokedKV {
  override get(): Promise<string | null> {
    return Promise.reject(new Error("kv down"));
  }
}

/** A room binding that records every fetch and answers through a real room. */
class RoomBackedNamespace implements RoomNamespace {
  readonly fetched: Request[] = [];

  constructor(private readonly room: UserRoom) {}

  idFromName(name: string): unknown {
    return name;
  }

  get(id: unknown): RoomStub {
    void id;
    const room = this.room;
    return {
      fetch: (request: Request): Promise<Response> => {
        this.fetched.push(request);
        return Promise.resolve(room.fetch(request));
      },
    };
  }
}

/** A room binding that records forwards without running a room. */
class RecordingNamespace implements RoomNamespace {
  readonly forwarded: Request[] = [];

  idFromName(name: string): unknown {
    return name;
  }

  get(id: unknown): RoomStub {
    void id;
    return {
      fetch: (request: Request): Promise<Response> => {
        this.forwarded.push(request);
        return Promise.resolve(new Response("forwarded"));
      },
    };
  }
}

/** The decoded payload of a session cookie. */
function payloadOf(value: string): Record<string, unknown> {
  const payload = value.split(".")[0] as string;
  const bytes = b64urlDecode(payload);
  if (bytes === null) {
    throw new Error("undecodable test payload");
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

/** A pre-jti session: {uid, login, exp} signed the same way signSession signs. */
async function signLegacy(uid: number, login: string, secret: string, nowSec: number): Promise<string> {
  const payload = b64urlEncode(
    new TextEncoder().encode(JSON.stringify({ uid, login, exp: nowSec + 43200 })),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${b64urlEncode(new Uint8Array(signature))}`;
}

function upgradeRequest(role: string, extra: Record<string, string> = {}): Request {
  const headers = new Headers({ upgrade: "websocket", "x-relay-role": role, ...extra });
  return new Request("https://user-room/", { headers });
}

function deviceRequest(cookie: string): Request {
  const headers = new Headers({ upgrade: "websocket", origin: ORIGIN, cookie });
  return new Request(new URL("/ws/device", ORIGIN), { headers });
}

function logoutRequest(cookie: string): Request {
  const headers = new Headers({ origin: ORIGIN, cookie });
  return new Request(new URL("/auth/logout", ORIGIN), { method: "POST", headers });
}

/** A real client socket, narrowed to what the tests drive. */
interface TestClient {
  accept(): void;
  addEventListener(type: string, listener: (event: unknown) => void, options?: { once?: boolean }): void;
}

function clientOf(response: Response): TestClient {
  const client = (response as unknown as { webSocket?: TestClient }).webSocket;
  if (!client) {
    throw new Error("expected a 101 carrying a client socket");
  }
  return client;
}

function nextClose(client: TestClient): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    client.addEventListener(
      "close",
      (event) => {
        const close = event as unknown as { code: number; reason: string };
        resolve({ code: close.code, reason: close.reason });
      },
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

function turnEnv(revoked: ThrowingRevokedKV): TurnEnv {
  return {
    SESSION_SECRET: SECRET,
    TURN_KEY_ID: "turn-key-id",
    TURN_KEY_API_TOKEN: "turn-api-token",
    USER_ROOM: new FakeTurnNamespace(true),
    SESSION_REVOKED: revoked,
  };
}

describe("device attachment records the session", () => {
  it("stores jti and exp from the door headers", async () => {
    const { state, room } = await setup();
    room.fetch(upgradeRequest("device", { "x-relay-jti": "jti-a", "x-relay-exp": "1793100000" }));
    const attachment = state.getWebSockets()[0]?.deserializeAttachment();
    expect(attachment?.jti).toBe("jti-a");
    expect(attachment?.exp).toBe(1793100000);
  });

  it("stores nothing without the door headers, like before", async () => {
    const { state, room } = await setup();
    room.fetch(upgradeRequest("device"));
    const attachment = state.getWebSockets()[0]?.deserializeAttachment();
    expect(attachment?.jti).toBeUndefined();
    expect(attachment?.exp).toBeUndefined();
  });

  it("arms the alarm to the nearest exp among open sockets", async () => {
    const { state, room } = await setup();
    const near = Math.floor(Date.now() / 1000) + 600;
    const far = Math.floor(Date.now() / 1000) + 3600;
    room.fetch(upgradeRequest("device", { "x-relay-jti": "jti-far", "x-relay-exp": String(far) }));
    room.fetch(upgradeRequest("device", { "x-relay-jti": "jti-near", "x-relay-exp": String(near) }));
    await state.drainWrites();
    expect(await state.storage.getAlarm()).toBe(near * 1000);
  });
});

describe("POST /internal/session-logout", () => {
  async function roomWithSessions(): Promise<{
    state: FakeRoomState;
    room: UserRoom;
    jtis: [string, string];
    clients: [TestClient, TestClient];
  }> {
    const { state, room } = await setup();
    const nowSec = Math.floor(Date.now() / 1000);
    const jtis: [string, string] = ["jti-first", "jti-second"];
    const exps = [nowSec + 3600, nowSec + 3600];
    const clients: TestClient[] = [];
    for (let index = 0; index < 2; index += 1) {
      const client = clientOf(
        room.fetch(
          upgradeRequest("device", {
            "x-relay-login": "octo",
            "x-relay-uid": "123",
            "x-relay-jti": jtis[index] as string,
            "x-relay-exp": String(exps[index]),
          }),
        ),
      );
      client.accept();
      clients.push(client);
    }
    return { state, room, jtis, clients: clients as [TestClient, TestClient] };
  }

  it("closes only the revoked session, leaving the same uid's other session open", async () => {
    const { state, room, jtis, clients } = await roomWithSessions();
    const closedFirst = nextClose(clients[0] as TestClient);
    const params = new URLSearchParams({ jti: jtis[0] as string });
    const response = room.fetch(
      new Request(`https://user-room${SESSION_LOGOUT_PATH}?${params}`, { method: "POST" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ closed: 1 });
    expect(await closedFirst).toEqual({ code: 4401, reason: "logged_out" });
    // Mirror the runtime: the closed socket leaves before its close lands.
    for (const socket of state.getWebSockets()) {
      if (socket.deserializeAttachment()?.jti === jtis[0]) {
        state.remove(socket);
        room.webSocketClose(socket);
      }
    }
    const remaining = state.getWebSockets();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.deserializeAttachment()?.jti).toBe(jtis[1]);
  });

  it("closes with 4401 logged_out", async () => {
    const { state, room } = await setup();
    const socket = state.makeSocket();
    state.acceptWebSocket(socket);
    const attachment: RoomAttachment = { role: "device", conn: "conn-a", jti: "jti-a", exp: 1793100000 };
    socket.serializeAttachment(attachment);
    const params = new URLSearchParams({ jti: "jti-a" });
    room.fetch(new Request(`https://user-room${SESSION_LOGOUT_PATH}?${params}`, { method: "POST" }));
    expect(socket.closed).toEqual([{ code: 4401, reason: "logged_out" }]);
  });

  it("answers 400 without a jti and closes nothing unknown", async () => {
    const { room } = await setup();
    const missing = room.fetch(
      new Request(`https://user-room${SESSION_LOGOUT_PATH}`, { method: "POST" }),
    );
    expect(missing.status).toBe(400);
    const params = new URLSearchParams({ jti: "jti-unknown" });
    const unknown = room.fetch(
      new Request(`https://user-room${SESSION_LOGOUT_PATH}?${params}`, { method: "POST" }),
    );
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ closed: 0 });
  });
});

describe("alarm closes expired sessions", () => {
  it("closes past expiries, keeps live and legacy sockets, and re-arms to the nearest exp", async () => {
    const { state, room } = await setup();
    const nowMs = Date.now();
    const past = state.makeSocket();
    state.acceptWebSocket(past);
    past.serializeAttachment({ role: "device", conn: "past", jti: "jti-past", exp: nowMs / 1000 - 10 });
    const live = state.makeSocket();
    state.acceptWebSocket(live);
    const liveExp = Math.floor(nowMs / 1000) + 3600;
    live.serializeAttachment({ role: "device", conn: "live", jti: "jti-live", exp: liveExp });
    const legacy = state.makeSocket();
    state.acceptWebSocket(legacy);
    legacy.serializeAttachment({ role: "device", conn: "legacy" });
    await room.alarm();
    expect(past.closed).toEqual([{ code: 4401, reason: "session_expired" }]);
    expect(live.closed).toEqual([]);
    expect(legacy.closed).toEqual([]);
    expect(await state.storage.getAlarm()).toBe(liveExp * 1000);
  });

  it("leaves the alarm cleared when no expiry remains", async () => {
    const { state, room } = await setup();
    const socket = state.makeSocket();
    state.acceptWebSocket(socket);
    socket.serializeAttachment({ role: "device", conn: "legacy" });
    await room.alarm();
    expect(socket.closed).toEqual([]);
    expect(await state.storage.getAlarm()).toBeNull();
  });

  it("a hosts push never strands behind a far expiry", async () => {
    const { state, room } = await setup();
    const far = Math.floor(Date.now() / 1000) + 3600;
    room.fetch(upgradeRequest("device", { "x-relay-jti": "jti-far", "x-relay-exp": String(far) }));
    await state.drainWrites();
    expect(await state.storage.getAlarm()).toBe(far * 1000);
    room.fetch(upgradeRequest("host", { "x-relay-host-id": HOST_ID, "x-relay-label": "devbox" }));
    await state.drainWrites();
    const hostsAlarm = await state.storage.getAlarm();
    expect(hostsAlarm).not.toBeNull();
    expect(hostsAlarm as number).toBeLessThan(far * 1000);
    await room.alarm();
    expect(await state.storage.getAlarm()).toBe(far * 1000);
  });
});

describe("revocation outage fails closed", () => {
  it("verifySession refuses when the revocation read throws", async () => {
    const now = Math.floor(Date.now() / 1000);
    const value = await signSession(123, "octo", SECRET, now);
    expect(await verifySession(value, SECRET, now + 60, new ThrowingRevokedKV())).toBeNull();
  });

  it("verifySessionDetailed carries jti and exp for the door", async () => {
    const now = Math.floor(Date.now() / 1000);
    const value = await signSession(123, "octo", SECRET, now);
    const detailed = await verifySessionDetailed(value, SECRET, now + 60, new FakeRevokedKV());
    expect(detailed?.uid).toBe(123);
    expect(typeof detailed?.jti).toBe("string");
    expect(detailed?.exp).toBe(now + 2592000);
  });

  it("GET /auth/me answers 503", async () => {
    const now = Math.floor(Date.now() / 1000);
    const value = await signSession(123, "octo", SECRET, now);
    const env: AuthEnv = { SESSION_SECRET: SECRET, SESSION_REVOKED: new ThrowingRevokedKV() };
    const response = await handleMe(
      new Request(new URL("/auth/me", ORIGIN), {
        headers: { cookie: `__Host-cr_session=${value}`, origin: ORIGIN },
      }),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "revocation_unavailable" });
  });

  it("GET /ws/device answers 503", async () => {
    const now = Math.floor(Date.now() / 1000);
    const value = await signSession(123, "octo", SECRET, now);
    const namespace = new RecordingNamespace();
    const env: WsEnv = {
      USER_ROOM: namespace,
      SESSION_SECRET: SECRET,
      SESSION_REVOKED: new ThrowingRevokedKV(),
    };
    const response = await handleDeviceWs(deviceRequest(`__Host-cr_session=${value}`), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "revocation_unavailable" });
    expect(namespace.forwarded).toHaveLength(0);
  });

  it("GET /turn answers 503", async () => {
    const now = Math.floor(Date.now() / 1000);
    const value = await signSession(123, "octo", SECRET, now);
    const response = await handleTurn(
      new Request(new URL("/turn", ORIGIN), {
        headers: { cookie: `__Host-cr_session=${value}`, origin: ORIGIN },
      }),
      turnEnv(new ThrowingRevokedKV()),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "revocation_unavailable" });
  });
});

describe("the device door forwards the session", () => {
  it("passes jti and exp to the room, and nothing for a pre-jti cookie", async () => {
    const now = Math.floor(Date.now() / 1000);
    const namespace = new RecordingNamespace();
    const env: WsEnv = {
      USER_ROOM: namespace,
      SESSION_SECRET: SECRET,
      SESSION_REVOKED: new FakeRevokedKV(),
    };
    const value = await signSession(123, "octo", SECRET, now);
    const response = await handleDeviceWs(deviceRequest(`__Host-cr_session=${value}`), env);
    expect(response.status).toBe(200);
    const payload = payloadOf(value);
    expect(namespace.forwarded[0]?.headers.get("x-relay-jti")).toBe(payload["jti"]);
    expect(namespace.forwarded[0]?.headers.get("x-relay-exp")).toBe(String(payload["exp"]));

    const legacy = await signLegacy(123, "octo", SECRET, now);
    const legacyResponse = await handleDeviceWs(deviceRequest(`__Host-cr_session=${legacy}`), env);
    expect(legacyResponse.status).toBe(200);
    expect(namespace.forwarded[1]?.headers.get("x-relay-jti")).toBeNull();
    expect(namespace.forwarded[1]?.headers.get("x-relay-exp")).toBeNull();
  });

  it("answers 401 for a forged or expired cookie and forwards nothing", async () => {
    const namespace = new RecordingNamespace();
    const env: WsEnv = {
      USER_ROOM: namespace,
      SESSION_SECRET: SECRET,
      SESSION_REVOKED: new FakeRevokedKV(),
    };
    const now = Math.floor(Date.now() / 1000);
    const forged = await signSession(123, "octo", "wrong-secret", now);
    const forgedResponse = await handleDeviceWs(deviceRequest(`__Host-cr_session=${forged}`), env);
    expect(forgedResponse.status).toBe(401);
    expect(await forgedResponse.json()).toEqual({ error: "unauthorized" });

    const expired = await signSession(123, "octo", SECRET, now - 2592000 - 60);
    const expiredResponse = await handleDeviceWs(deviceRequest(`__Host-cr_session=${expired}`), env);
    expect(expiredResponse.status).toBe(401);
    expect(await expiredResponse.json()).toEqual({ error: "unauthorized" });

    expect(namespace.forwarded).toHaveLength(0);
  });
});

describe("logout closes the session's live sockets", () => {
  it("drops only that session while the same uid's other session stays open", async () => {
    const { state, room } = await setup();
    const namespace = new RoomBackedNamespace(room);
    const now = Math.floor(Date.now() / 1000);
    const cookieA = await signSession(123, "octo", SECRET, now);
    const cookieB = await signSession(123, "octo", SECRET, now);
    const door: WsEnv = { USER_ROOM: namespace, SESSION_SECRET: SECRET };
    const first = await handleDeviceWs(deviceRequest(`__Host-cr_session=${cookieA}`), door);
    const second = await handleDeviceWs(deviceRequest(`__Host-cr_session=${cookieB}`), door);
    expect(first.status).toBe(101);
    expect(second.status).toBe(101);
    const clientA = clientOf(first);
    clientA.accept();
    const clientB = clientOf(second);
    clientB.accept();
    const closedA = nextClose(clientA);

    const revoked = new FakeRevokedKV();
    const logout = await handleLogout(logoutRequest(`__Host-cr_session=${cookieA}`), {
      SESSION_SECRET: SECRET,
      SESSION_REVOKED: revoked,
      USER_ROOM: namespace,
    });
    expect(logout.status).toBe(303);
    expect(await closedA).toEqual({ code: 4401, reason: "logged_out" });

    // Mirror the runtime: the closed socket leaves before its close lands.
    for (const socket of state.getWebSockets()) {
      if (socket.deserializeAttachment()?.jti === payloadOf(cookieA)["jti"]) {
        state.remove(socket);
        room.webSocketClose(socket);
      }
    }
    const remaining = state.getWebSockets();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.deserializeAttachment()?.jti).toBe(payloadOf(cookieB)["jti"]);
    expect(namespace.fetched.some((request) => request.url.includes(SESSION_LOGOUT_PATH))).toBe(true);

    // The survivor is still open: logging it out closes it too.
    const closedB = nextClose(clientB);
    const logoutB = await handleLogout(logoutRequest(`__Host-cr_session=${cookieB}`), {
      SESSION_SECRET: SECRET,
      SESSION_REVOKED: revoked,
      USER_ROOM: namespace,
    });
    expect(logoutB.status).toBe(303);
    expect(await closedB).toEqual({ code: 4401, reason: "logged_out" });
  });
});
