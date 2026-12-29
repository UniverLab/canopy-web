// SPDX-License-Identifier: Apache-2.0
/**
 * One UserRoom per GitHub user: it forwards opaque signaling envelopes
 * between that user's devices, guests and hosts. Connection ids are random
 * UUIDs, so an evicted room never reissues an id a live socket still
 * holds. State lives in per-socket attachments plus the guest allowlist,
 * the guest invites and pair-init counters in storage, reloaded before the
 * first event, so a fresh instance over warm storage behaves like the
 * evicted one. Guests are another user's browsers, admitted through the
 * `guest_of` door: they route like devices but never see the hosts list,
 * never pair, and every one is announced to the hosts — with its GitHub
 * identity — so the hub can authorize it. The relay enforces admission:
 * only guests with a live invite for their uid connect, one socket per
 * guest login, a republished allowlist kicks the guests it drops, every
 * socket gets a frame budget, and every frame to a host carries the
 * door-attested login/uid; what an invited guest may do is the hub's
 * call, from the injected identity.
 */
import { decodeLabel } from "./codec.js";
import { echoCloseAndLog } from "./room-close.js";
import {
  FRAME_MAX_BYTES,
  HOST_DIRECTORY_KEY,
  HOST_REJECTED_KEY,
  HOSTS_DELAY_MS,
  LOST_HOSTS_KEY,
  MAX_DEVICES,
  MAX_GUESTS,
  MAX_HOSTS,
  PAIR_INIT_MAX,
  PAIR_INIT_WINDOW_MS,
  RELAY_HOST_ID_HEADER,
  RELAY_INVITE_HASH_HEADER,
  RELAY_LABEL_HEADER,
  RELAY_LOGIN_HEADER,
  RELAY_ROLE_HEADER,
  RELAY_UID_HEADER,
  SOCKET_RATE_MAX,
  SOCKET_RATE_WINDOW_MS,
  type RoomAttachment,
} from "./protocol.js";
import {
  handleHostAuthRequest,
  parseStoredDirectory,
  parseStoredRejected,
  type DirectoryMap,
  type RejectedMap,
} from "./room-host-auth.js";
import { closeHost, hasHostId, hostCount, hostItemsOf, noteHostAttach, noteHostLost, parseStoredLostHosts, rearmForReconnect, type LostHostsMap } from "./room-hosts.js";
import {
  errorFrame,
  hostsFrame,
  identityFrame,
  json,
  parseUid,
  pongFrame,
  upgradeResponse,
} from "./room-frames.js";
import { INTERNAL_NOTIFY_PATH, isNotifyFrame, notifyFromUrl } from "./room-notify.js";
import { isTokenSync, MCP_INTERNAL_PATH, MCP_TOKENS_KEY, McpRelay } from "./room-mcp.js";
import { OAUTH_INTERNAL_PATH, grantSyncBody, sendChangedGrants } from "./oauth-internal.js";
import { OAUTH_TOKENS_KEY } from "./oauth-store.js";
import * as sessions from "./room-sessions.js";
import * as guests from "./room-guests.js";
import {
  parseStoredGrants,
  pruneTurnGrants,
  serializeTurnGrants,
  TURN_GRANTS_KEY,
  TURN_PROBE_PATH,
} from "./room-turn.js";
import {
  applyDeviceRemoved,
  parseStoredTurnCredentials,
  revokeDroppedGuests,
  revokeIdsInBackground,
  serveTurnLedgerRequest,
  TURN_CREDENTIALS_KEY,
  type TurnCredentialRecord,
} from "./room-turn-credentials.js";
import type { TurnRevokeEnv } from "./turn-revoke.js";
import type { RoomNamespace } from "./ws.js";

export {
  TURN_GRANT_PATH,
  TURN_GRANTS_MAX,
  TURN_GRANTS_WINDOW_MS,
  TURN_PROBE_PATH,
} from "./room-turn.js";
export type { GuestInvite } from "./room-guests.js";

/** A hibernating socket, narrowed to what the room uses. */
export interface RoomSocket {
  accept(): void;
  serializeAttachment(attachment: RoomAttachment): void;
  deserializeAttachment(): RoomAttachment | null;
  send(message: string): void;
  close(code?: number, reason?: string): void;
}

/** A hibernation auto-response pair, narrowed to its two getters. */
export interface AutoResponsePair {
  readonly request: string;
  readonly response: string;
}

/** The Durable Object's bindings the room uses: the TURN key and the room namespace. */
export interface RoomEnv extends TurnRevokeEnv {
  USER_ROOM?: RoomNamespace;
}

/** The object's storage, narrowed to the calls the room makes. */
export interface RoomStorage {
  get(keys: string[]): Promise<Map<string, unknown>>;
  put(entries: Record<string, unknown>): Promise<void>;
  /** The object's single alarm slot: hosts pushes coalesce through it. */
  setAlarm(scheduledTime: number | Date): Promise<void>;
  getAlarm(): Promise<number | null>;
  deleteAlarm(): Promise<void>;
}

/** The hibernation state, narrowed to what the room uses. */
export interface RoomState {
  readonly storage: RoomStorage;
  readonly id?: { readonly name?: string }; // the object's name: this room's uid
  acceptWebSocket(socket: RoomSocket): void;
  getWebSockets(): RoomSocket[];
  setWebSocketAutoResponse(pair?: AutoResponsePair): void;
  getWebSocketAutoResponse(): AutoResponsePair | null;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  waitUntil(promise: Promise<unknown>): void;
}

/** A freshly split WebSocket pair: index 0 is the client side. */
interface WebSocketPairLike {
  0: RoomSocket;
  1: RoomSocket;
}

/** The runtime's pair constructor, declared narrowly for this module. */
declare const WebSocketPair: new () => WebSocketPairLike;

/** The runtime's auto-response pair constructor, declared narrowly. */
declare const WebSocketRequestResponsePair: new (
  request: string,
  response: string,
) => AutoResponsePair;

/**
 * The Worker's internal probe: `GET /internal/hosts` answers whether this
 * room holds at least one connected host. Served before the upgrade check;
 * only the Worker binding calls it, never a browser.
 */
export const HOSTS_PROBE_PATH = "/internal/hosts";

/** The storage key holding the pair-init stamps. */
const PAIR_INIT_KEY = "pairInit";

/**
 * A fresh connection id: a bare UUID, serialized on the wire as `d:<uuid>`.
 * Random, so a room woken from eviction never reissues an id a carried
 * socket still holds.
 */
export function newConnId(): string {
  return crypto.randomUUID();
}

/** Stored pair-init stamps, or empty when the stored value is malformed. */
function parseStoredStamps(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((stamp): stamp is number => typeof stamp === "number" && Number.isFinite(stamp));
}

export class UserRoom {
  pairInit: number[] = [];
  /** Per-host guest allowlists and invites; `""` holds pre-upgrade legacy lists. */
  guestAllowByHost: Map<string, number[]> = new Map();
  guestInvitesByHost: Map<string, guests.GuestInvite[]> = new Map();
  /** True once per-host keys were loaded from storage or written by `guest_allow`. */
  hasPerHostGuestState = false;
  get guestAllow(): number[] {
    return guests.flattenUids(this.guestAllowByHost);
  }
  set guestAllow(uids: number[]) {
    this.guestAllowByHost = uids.length > 0 ? new Map([[guests.LEGACY_HOST_KEY, uids]]) : new Map();
  }
  get guestInvites(): guests.GuestInvite[] {
    return guests.flattenInvites(this.guestInvitesByHost);
  }
  set guestInvites(invites: guests.GuestInvite[]) {
    this.guestInvitesByHost = invites.length > 0 ? new Map([[guests.LEGACY_HOST_KEY, invites]]) : new Map();
  }
  /** Offline hosts last rejected with a 401, cleared on connect. */
  rejected: RejectedMap = {};
  /** Recently dropped hosts still named as `reconnecting`, by host id. */
  lostHosts: LostHostsMap = {};
  /** Host ids to owners, kept only in the `host-directory` room. */
  directory: DirectoryMap = {};
  /** Granted-at TURN stamps per uid, newest last; pruned on read and write. */
  turnGrants: Map<number, number[]> = new Map();
  /** TURN credentials this room's users were issued: identifiers and expiries only. */
  turnCredentials: TurnCredentialRecord[] = [];
  /** The synced MCP tokens and the in-flight MCP calls to this user's hosts. */
  readonly mcp = new McpRelay();
  /** Owner rooms each guest session joined, kept in the guest's own room. */
  guestSessions: sessions.GuestSessionsMap = {};
  /** Resolves once the stored guest lists and pair counters have loaded. */
  readonly ready: Promise<void>;

  constructor(
    private readonly state: RoomState,
    private readonly env: RoomEnv = {},
  ) {
    // Hosts ping with plain-text pings (protocol pings never reach us):
    // the edge answers without waking this room.
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    // Hibernation evicts this object while its sockets stay connected and
    // replays the constructor on wake: the guest lists and pair counters
    // reload here, gated before the first event, so a fresh instance over
    // warm storage behaves exactly like the evicted one.
    this.ready = this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.get([
        guests.GUEST_ALLOW_KEY,
        guests.GUEST_INVITES_KEY,
        guests.GUEST_ALLOW_BY_HOST_KEY,
        guests.GUEST_INVITES_BY_HOST_KEY,
        PAIR_INIT_KEY,
        HOST_REJECTED_KEY,
        LOST_HOSTS_KEY,
        HOST_DIRECTORY_KEY,
        TURN_GRANTS_KEY,
        TURN_CREDENTIALS_KEY,
        sessions.GUEST_SESSIONS_KEY,
        MCP_TOKENS_KEY,
        OAUTH_TOKENS_KEY,
      ]);
      const loaded = guests.loadGuestState(stored);
      this.guestAllowByHost = loaded.allow;
      this.guestInvitesByHost = loaded.invites;
      this.hasPerHostGuestState = loaded.hasPerHost;
      this.pairInit = parseStoredStamps(stored.get(PAIR_INIT_KEY));
      this.turnGrants = parseStoredGrants(stored.get(TURN_GRANTS_KEY));
      this.turnCredentials = parseStoredTurnCredentials(stored.get(TURN_CREDENTIALS_KEY), Math.floor(Date.now() / 1000));
      pruneTurnGrants(this.turnGrants, Date.now());
      this.guestSessions = sessions.parseGuestSessions(stored.get(sessions.GUEST_SESSIONS_KEY));
      sessions.pruneGuestSessions(this.guestSessions, Math.floor(Date.now() / 1000));
      this.rejected = parseStoredRejected(stored.get(HOST_REJECTED_KEY));
      this.lostHosts = parseStoredLostHosts(stored.get(LOST_HOSTS_KEY));
      this.directory = parseStoredDirectory(stored.get(HOST_DIRECTORY_KEY));
      this.mcp.load(stored.get(MCP_TOKENS_KEY));
      this.mcp.oauth.load(stored.get(OAUTH_TOKENS_KEY));
    });
  }

  fetch(request: Request): Response | Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === HOSTS_PROBE_PATH) {
      return json({ hasHost: this.hasHost() }, 200);
    }
    if (request.method === "GET" && url.pathname === TURN_PROBE_PATH) {
      const uid = parseUid(url.searchParams.get("uid"));
      return json(
        { inRoom: this.isRoomMember(uid), hasPairedDevice: this.deviceCount() > 0, hasHost: this.hasHost() },
        200,
      );
    }
    const ledger = serveTurnLedgerRequest(this, request, url, Date.now());
    if (ledger !== null) {
      return ledger;
    }
    if (request.method === "POST" && url.pathname === INTERNAL_NOTIFY_PATH) {
      return notifyFromUrl(this.state.getWebSockets(), url);
    }
    if ((request.method === "POST" || request.method === "DELETE") && url.pathname === MCP_INTERNAL_PATH) {
      return this.mcp.handleHttp(request, this.state.getWebSockets());
    }
    if (request.method === "POST" && url.pathname === OAUTH_INTERNAL_PATH) {
      // Only an op that changed the OAuth state is saved; a refusal writes nothing.
      this.mcp.oauth.takeDirty();
      return this.mcp.handleOauth(request, this.state.getWebSockets()).then((answer) => {
        if (this.mcp.oauth.takeDirty()) this.save();
        return answer;
      });
    }
    // The host-auth endpoints live in room-host-auth.ts; this lends the maps.
    const internal = handleHostAuthRequest(
      request,
      this,
      () => this.save(),
      () => this.scheduleHosts(),
    );
    if (internal !== null) {
      return internal;
    }
    const sessionReply = sessions.handleSessionRequest(request, this.state, this, () => this.save());
    if (sessionReply !== null) {
      return sessionReply;
    }
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return json({ error: "upgrade_required" }, 426);
    }
    const role = request.headers.get(RELAY_ROLE_HEADER);
    if (role !== "device" && role !== "host" && role !== "guest") {
      return json({ error: "bad_request" }, 400);
    }
    const hostId = request.headers.get(RELAY_HOST_ID_HEADER);
    if (role === "host" && hostId === null) {
      return json({ error: "bad_request" }, 400);
    }
    // A guest without an identity is useless to the hub, which authorizes
    // from it: fail closed before accepting.
    const login = request.headers.get(RELAY_LOGIN_HEADER);
    const uid = parseUid(request.headers.get(RELAY_UID_HEADER));
    if (role === "guest" && (login === null || login === "" || uid === null)) {
      return json({ error: "bad_request" }, 400);
    }
    // Strangers cannot squat a room: the invite hash must match a live
    // invite bound to this uid. One error for every failure, no oracle.
    let invitedBy: string | null = null;
    if (role === "guest") {
      invitedBy = guests.findInviteHost(this.guestInvitesByHost, request.headers.get(RELAY_INVITE_HASH_HEADER), uid as number);
      if (invitedBy === null) {
        return this.refuse("bad_invite", 403);
      }
      // One socket per guest login per host: the newest duplicate is refused.
      if (guests.hasGuestLogin(this.state.getWebSockets(), login as string, invitedBy === "" ? undefined : invitedBy)) {
        return this.refuse("guest_duplicate", 409);
      }
    }
    if (role === "device" && this.deviceCount() >= MAX_DEVICES) {
      return this.refuse("too_many_devices", 429);
    }
    if (role === "guest" && this.guestCount() >= MAX_GUESTS) {
      return this.refuse("too_many_guests", 429);
    }
    if (role === "host") {
      // A reconnecting host replaces its old socket first, so it never
      // counts twice; a new id past the cap is refused before the upgrade.
      const sockets = this.state.getWebSockets();
      closeHost(sockets, hostId as string);
      const live = this.state.getWebSockets();
      if (!hasHostId(live, hostId as string) && hostCount(live) >= MAX_HOSTS) {
        return this.refuse("too_many_hosts", 429);
      }
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    this.state.acceptWebSocket(server);
    const attachment: RoomAttachment = {
      role,
      conn: newConnId(),
      opened_at: Date.now(),
    };
    if (role === "host") {
      attachment.host_id = hostId as string;
      attachment.label = decodeLabel(request.headers.get(RELAY_LABEL_HEADER) ?? "");
    }
    if (role === "guest") {
      attachment.login = login as string;
      attachment.uid = uid as number;
      if (invitedBy !== null && invitedBy !== "") {
        attachment.invited_by = invitedBy;
      }
    }
    if (role === "device" && login !== null && login !== "" && uid !== null) {
      attachment.login = login;
      attachment.uid = uid;
    }
    sessions.recordSessionAttachment(role, request, attachment);
    server.serializeAttachment(attachment);
    if (role === "device") {
      server.send(hostsFrame(hostItemsOf(this.state.getWebSockets(), this.rejected, this.lostHosts, Date.now())));
      sessions.scheduleSessionExpiry(this.state);
    } else if (role === "host") {
      if (noteHostAttach(this.rejected, this.lostHosts, hostId as string)) {
        this.save();
      }
      this.scheduleHosts();
      // A host that (re)connected missed every earlier announcement: hand
      // it the guests it must already be authorizing.
      for (const guest of this.guestAttachments()) {
        if (guests.guestMatchesHost(guest, hostId as string)) {
          server.send(identityFrame("device_identity", guest));
        }
      }
      // A joining host learns its live OAuth grants; an empty list when it has none.
      server.send(JSON.stringify({ from: "relay", body: grantSyncBody(this.mcp.oauth, hostId as string, Math.floor(Date.now() / 1000)) }));
    } else {
      // Guests never see the hosts list; the hosts see the guest instead.
      this.broadcastToGuestHosts(attachment, identityFrame("device_identity", attachment));
      sessions.scheduleSessionExpiry(this.state);
    }
    return upgradeResponse(pair[0]);
  }

  /** A refused socket never upgrades: no 101, no socket. */
  private refuse(reason: string, status: number): Response {
    return json({ error: reason }, status);
  }

  webSocketMessage(socket: RoomSocket, message: string | ArrayBuffer): void {
    // A host's answer to a pending MCP call is not budgeted: the call paid for it.
    const sender = socket.deserializeAttachment();
    if (sender?.role === "host" && typeof message === "string" && this.mcp.acceptReply(sender.host_id ?? "", message)) return;
    // Signaling is small: every frame costs one token, and a socket that
    // spends its budget is closed instead of answered.
    if (!this.spendToken(socket)) {
      return;
    }
    if (typeof message !== "string") {
      socket.send(errorFrame("bad_frame"));
      return;
    }
    if (new TextEncoder().encode(message).length > FRAME_MAX_BYTES) {
      socket.send(errorFrame("too_large"));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      socket.send(errorFrame("bad_frame"));
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      socket.send(errorFrame("bad_frame"));
      return;
    }
    const { to, body } = parsed as { to?: unknown; body?: unknown };
    if (typeof to !== "string") {
      socket.send(errorFrame("bad_frame"));
      return;
    }
    if (to === "relay") {
      // Browsers cannot send protocol pings, so they send an app ping the
      // edge cannot auto-answer: reply here and nowhere else. Anything
      // else to this reserved address dies quietly — the loop guard for
      // the identity notices, where an old hub answers an unknown notice
      // with an error addressed here.
      if (this.isPing(body)) {
        socket.send(pongFrame());
      }
      return;
    }
    if (to === "room") {
      // The host-to-room path: management frames for this room, handled
      // here and never routed.
      this.handleRoomFrame(socket, body);
      return;
    }
    // Guests never pair: pairing binds a device to the owner's hub, and a
    // guest's key must never land in that registry.
    if (this.isPairInit(body) && socket.deserializeAttachment()?.role === "guest") {
      socket.send(errorFrame("forbidden"));
      return;
    }
    if (this.isPairInit(body)) {
      const now = Date.now();
      this.pairInit = this.pairInit.filter((stamp) => now - stamp < PAIR_INIT_WINDOW_MS);
      if (this.pairInit.length >= PAIR_INIT_MAX) {
        socket.send(errorFrame("rate_limited"));
        return;
      }
      this.pairInit.push(now);
      this.save();
    }
    this.route(socket, to, body);
  }

  webSocketClose(socket: RoomSocket, code?: number, reason?: string, wasClean?: boolean): void {
    // Abrupt drops report unsendable codes; the echo never throws, the close
    // is logged, and the gone-notices run on every path.
    echoCloseAndLog(socket, socket.deserializeAttachment(), code, reason, wasClean ?? null, "close");
    this.onSocketGone(socket);
  }

  webSocketError(socket: RoomSocket): void {
    echoCloseAndLog(socket, socket.deserializeAttachment(), undefined, undefined, false, "error");
    this.onSocketGone(socket);
  }

  /** A closed socket leaves the hosts list, or a guest leaves the hub. */
  private onSocketGone(socket: RoomSocket): void {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role === "host") {
      this.mcp.onHostGone(attachment.host_id ?? "");
      if (noteHostLost(this.state.getWebSockets(), this.lostHosts, attachment, Date.now())) {
        this.save();
      }
      this.scheduleHosts();
    } else if (attachment?.role === "guest") {
      this.broadcastToGuestHosts(attachment, identityFrame("device_left", attachment));
    }
  }

  /**
   * Spend one frame token, refilling from the clock. True spends and the
   * frame proceeds; a socket past its budget is closed with 4009 and its
   * frame dropped, with no error frame. The attachment is re-serialized
   * on every spend so hibernation keeps the budget.
   */
  private spendToken(socket: RoomSocket): boolean {
    const attachment = socket.deserializeAttachment();
    if (attachment === null) {
      return true;
    }
    const now = Date.now();
    const rate = attachment.rate ?? { tokens: SOCKET_RATE_MAX, at: now };
    const refilled = Math.min(
      SOCKET_RATE_MAX,
      rate.tokens + ((now - rate.at) * SOCKET_RATE_MAX) / SOCKET_RATE_WINDOW_MS,
    );
    if (refilled < 1) {
      socket.close(4009, "rate_limited");
      return false;
    }
    attachment.rate = { tokens: refilled - 1, at: now };
    socket.serializeAttachment(attachment);
    return true;
  }

  /**
   * Mark a host's live socket as having synced MCP tokens, and send the
   * hosts list again so the browsers show the AI-chat section. The flag is
   * in the socket's attachment only: a closed socket takes it along.
   */
  private flagMcp(socket: RoomSocket, attachment: RoomAttachment): void {
    if (attachment.mcp === true) return;
    attachment.mcp = true;
    socket.serializeAttachment(attachment);
    this.scheduleHosts();
  }

  /**
   * A management frame for this room: the host's invite lists replace the
   * old ones, silently, and every connected guest whose uid left the list
   * is closed with 4003 (`not_invited`) — the relay's second barrier when
   * access is revoked. Anything else bounces. The runtime's webSocketClose
   * announces each kicked guest to the hosts as `device_left`, the normal
   * close path, so nothing is emitted here.
   */
  private handleRoomFrame(socket: RoomSocket, body: unknown): void {
    const attachment = socket.deserializeAttachment();
    if (attachment?.role !== "host") {
      socket.send(errorFrame("forbidden"));
      return;
    }
    const mcp = this.mcp.handleFrame(attachment.host_id ?? "", body);
    if (mcp === "stored") this.save();
    sendChangedGrants(this.mcp.oauth, this.state.getWebSockets(), Math.floor(Date.now() / 1000));
    if (mcp === "rejected") socket.send(errorFrame("bad_frame"));
    if (mcp === "stored" && isTokenSync(body)) this.flagMcp(socket, attachment);
    if (mcp !== "other") return;
    if (typeof body === "object" && body !== null && (body as Record<string, unknown>)["t"] === "device_removed") {
      const removed = applyDeviceRemoved(this, body as Record<string, unknown>, Math.floor(Date.now() / 1000));
      if (!removed) socket.send(errorFrame("bad_frame"));
      return;
    }
    const allow = guests.parseGuestAllow(body);
    if (allow === null) {
      socket.send(errorFrame("bad_frame"));
      return;
    }
    const hostId = attachment.host_id ?? guests.LEGACY_HOST_KEY;
    const before = this.guestAllow;
    guests.applyGuestAllow(this.guestAllowByHost, this.guestInvitesByHost, hostId, allow, this.hasPerHostGuestState);
    this.hasPerHostGuestState = true;
    this.save();
    guests.pruneRevokedGuests(this.state.getWebSockets(), hostId, allow.uids, this.guestAllowByHost);
    revokeDroppedGuests(this.env, this.state, before.filter((uid) => !this.guestAllow.includes(uid)));
  }

  /** Revoke the identifiers at Cloudflare; the room never waits on them. */
  revokeTurnIds(ids: string[]): void {
    revokeIdsInBackground(this.env, this.state, ids);
  }

  /**
   * Persist the guest lists, pair counters and TURN grants for the next
   * eviction. Called only on guest/pair/grant mutations — never per frame
   * or per ping.
   */
  save(): void {
    const entries: Record<string, unknown> = {
      [guests.GUEST_ALLOW_KEY]: [...this.guestAllow],
      [guests.GUEST_INVITES_KEY]: this.guestInvites.map((invite) => ({ ...invite })),
      [PAIR_INIT_KEY]: [...this.pairInit],
      [TURN_GRANTS_KEY]: serializeTurnGrants(this.turnGrants),
      [sessions.GUEST_SESSIONS_KEY]: sessions.serializeGuestSessions(this.guestSessions),
      [HOST_REJECTED_KEY]: { ...this.rejected },
      [LOST_HOSTS_KEY]: { ...this.lostHosts },
      [HOST_DIRECTORY_KEY]: { ...this.directory },
      [TURN_CREDENTIALS_KEY]: this.turnCredentials.map((record) => ({ ...record })),
      [MCP_TOKENS_KEY]: this.mcp.serialize(),
      [OAUTH_TOKENS_KEY]: this.mcp.oauth.serialize(),
    };
    if (this.hasPerHostGuestState) {
      entries[guests.GUEST_ALLOW_BY_HOST_KEY] = guests.serializeAllowByHost(this.guestAllowByHost);
      entries[guests.GUEST_INVITES_BY_HOST_KEY] = guests.serializeInvitesByHost(this.guestInvitesByHost);
    }
    this.state.waitUntil(this.state.storage.put(entries));
  }

  /**
   * True when `uid` belongs to this room: a device socket carries it, the
   * host allowlisted it, a live invite binds it, or a guest socket carries
   * it. A missing uid belongs nowhere.
   */
  private isRoomMember(uid: number | null): boolean {
    if (uid === null) {
      return false;
    }
    if (guests.isGuestListed(this.guestAllowByHost, this.guestInvitesByHost, uid)) {
      return true;
    }
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if (attachment?.uid !== uid) {
        continue;
      }
      if (attachment?.role === "device" || attachment?.role === "guest") {
        return true;
      }
    }
    return false;
  }

  /** True when the body is an object whose `t` is `pair_init`. */
  private isPairInit(body: unknown): boolean {
    return (
      typeof body === "object" &&
      body !== null &&
      (body as Record<string, unknown>)["t"] === "pair_init"
    );
  }

  /** True when the body is an object whose `t` is `ping`. */
  private isPing(body: unknown): boolean {
    return (
      typeof body === "object" &&
      body !== null &&
      (body as Record<string, unknown>)["t"] === "ping"
    );
  }

  /** How many device sockets are currently attached. */
  private deviceCount(): number {
    let count = 0;
    for (const socket of this.state.getWebSockets()) {
      if (socket.deserializeAttachment()?.role === "device") {
        count += 1;
      }
    }
    return count;
  }

  /** How many guest sockets are currently attached. */
  private guestCount(): number {
    let count = 0;
    for (const socket of this.state.getWebSockets()) {
      if (socket.deserializeAttachment()?.role === "guest") {
        count += 1;
      }
    }
    return count;
  }

  /** Every attached guest's attachment, for a (re)connected host. */
  private guestAttachments(): RoomAttachment[] {
    const guests: RoomAttachment[] = [];
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if (attachment?.role === "guest") {
        guests.push(attachment);
      }
    }
    return guests;
  }

  /** True when at least one host socket is attached. */
  private hasHost(): boolean {
    for (const socket of this.state.getWebSockets()) {
      if (socket.deserializeAttachment()?.role === "host") {
        return true;
      }
    }
    return false;
  }

  /**
   * The Durable Object alarm: flush one coalesced hosts frame carrying the
   * final list, close the sessions whose expiry passed, and re-arm to the
   * nearest expiry still open — an already-passed one fires again at once.
   */
  async alarm(): Promise<void> {
    await this.ready;
    await this.state.storage.deleteAlarm();
    this.broadcastHosts();
    await sessions.closeExpiredAndRearm(this.state);
    await rearmForReconnect(this.state.storage, this.lostHosts, Date.now());
  }

  /**
   * Point the alarm at the nearest session expiry, without disturbing a
   * nearer hosts push: the hosts run re-arms the expiry afterwards. The
   * object holds a single alarm slot, so rapid connects and closes share
   * one wakeup and the devices see one frame with the final list. A device
   * that attaches still gets the current list immediately on attach.
   */
  private scheduleHosts(): void {
    const run = (async () => {
      const target = Date.now() + HOSTS_DELAY_MS;
      const current = await this.state.storage.getAlarm();
      if (current === null || current > target) {
        await this.state.storage.setAlarm(target);
      }
    })();
    this.state.waitUntil(run);
  }

  /** Push the hosts list to every attached device. Guests never see it. */
  private broadcastHosts(): void {
    const frame = hostsFrame(hostItemsOf(this.state.getWebSockets(), this.rejected, this.lostHosts, Date.now()));
    for (const socket of this.state.getWebSockets()) {
      if (socket.deserializeAttachment()?.role === "device") {
        socket.send(frame);
      }
    }
  }

  /** Push one prebuilt frame to every attached host allowed to see `guest`. */
  private broadcastToGuestHosts(guest: RoomAttachment, frame: string): void {
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if (attachment?.role === "host" && attachment.host_id !== undefined && guests.guestMatchesHost(guest, attachment.host_id)) {
        socket.send(frame);
      }
    }
  }

  /** Deliver one envelope, rewriting its source; unknown targets bounce. */
  private route(socket: RoomSocket, to: string, body: unknown): void {
    const sender = socket.deserializeAttachment();
    if (sender === null) {
      socket.send(errorFrame("no_target"));
      return;
    }
    // Guests ride the same d:<conn> addresses as devices; the hub tells
    // them apart by the injected identity, not the address. The top-level
    // login/uid overwrite any client bytes — old hosts ignore the siblings.
    if ((sender.role === "device" || sender.role === "guest") && to.startsWith("h:")) {
      const targetId = to.slice(2);
      const target = sender.role !== "guest" || guests.guestMatchesHost(sender, targetId) ? this.findHost(targetId) : null;
      if (target !== null) {
        target.send(JSON.stringify({ from: `d:${sender.conn}`, login: sender.login, uid: sender.uid, body }));
        return;
      }
    } else if (sender.role === "host" && to.startsWith("d:")) {
      const target = this.findDevice(to.slice(2));
      const targetAtt = target?.deserializeAttachment() ?? null;
      if (target !== null && targetAtt !== null && sender.host_id !== undefined) {
        if (targetAtt.role === "guest") {
          if (!guests.guestMatchesHost(targetAtt, sender.host_id)) {
            socket.send(errorFrame("no_target"));
            return;
          }
          if (isNotifyFrame(body)) return;
        }
        target.send(JSON.stringify({ from: `h:${sender.host_id}`, body }));
        return;
      }
    }
    socket.send(errorFrame("no_target"));
  }

  /** The attached host socket holding `hostId`, if any. */
  private findHost(hostId: string): RoomSocket | null {
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if (attachment?.role === "host" && attachment.host_id === hostId) {
        return socket;
      }
    }
    return null;
  }

  /** The attached device or guest socket holding `conn`, if any. */
  private findDevice(conn: string): RoomSocket | null {
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if ((attachment?.role === "device" || attachment?.role === "guest") && attachment.conn === conn) {
        return socket;
      }
    }
    return null;
  }
}
