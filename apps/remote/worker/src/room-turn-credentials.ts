// SPDX-License-Identifier: Apache-2.0
/**
 * The TURN credential ledger a UserRoom keeps. For each credential the
 * Worker minted it keeps only the identifier (the TURN entry's username),
 * the expiry, and where it was issued: the session jti, the declared device
 * and, for a guest session, the owner room. Never the credential secret.
 * Sign-out revokes by jti, a removed device by device, a dropped guest by
 * owner. Expired records are dropped on every read and write. Pure rules
 * live here; the room owns storage and sockets.
 */
import type { TurnRevokeEnv } from "./turn-revoke.js";
import { revokeCredential } from "./turn-revoke.js";
import { applySecurityHeaders } from "./protocol.js";
import {
  TURN_GRANT_PATH,
  checkTurnLimited,
  recordTurnGrant as recordGrantStamp,
} from "./room-turn.js";
import type { RoomNamespace, RoomStub } from "./ws.js";

/** The storage key holding the ledger in a uid room. */
export const TURN_CREDENTIALS_KEY = "turnCredentials";

/** The Worker's internal call that files freshly minted credentials on the caller's room. */
export const TURN_ISSUED_PATH = "/internal/turn-issued";

/** The internal call that revokes the credentials a guest holds for one owner room. */
export const TURN_REVOKE_OWNER_PATH = "/internal/turn-revoke-owner";

/** Most ledger records one room keeps; the oldest drop first. */
export const MAX_TURN_CREDENTIALS = 200;

/** Most identifiers one issue call may file. */
const MAX_ISSUED_IDS = 10;

const DEVICE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** One issued credential's ledger entry: identifier, expiry, and where it was issued. */
export interface TurnCredentialRecord {
  id: string;
  jti?: string;
  device: string;
  owner?: number;
  exp: number;
}

/** The ledger slice a room hands to the rules: the entries, the grant stamps, persistence and the revoke hook. */
export interface TurnCredentialHost {
  turnCredentials: TurnCredentialRecord[];
  revokeTurnIds(ids: string[]): void;
}

/** The room state the ledger endpoints read and mutate. */
export interface TurnLedgerHost extends TurnCredentialHost {
  turnGrants: Map<number, number[]>;
  save(): void;
}

function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/** A positive safe-integer uid from a query value, or null. */
function parseUidParam(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]*$/.test(value)) {
    return null;
  }
  const uid = Number(value);
  return Number.isSafeInteger(uid) ? uid : null;
}

/** A declared device id, or "" when absent or malformed. */
export function normalizeDevice(value: unknown): string {
  return typeof value === "string" && DEVICE_PATTERN.test(value) ? value : "";
}

/** One record from unknown input, or null when malformed or already expired. */
function parseRecord(entry: unknown, nowSec: number): TurnCredentialRecord | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const id = record["id"];
  const exp = record["exp"];
  if (typeof id !== "string" || id === "" || typeof exp !== "number" || !Number.isFinite(exp) || exp <= nowSec) {
    return null;
  }
  const out: TurnCredentialRecord = { id, device: normalizeDevice(record["device"]), exp };
  const jti = record["jti"];
  if (typeof jti === "string" && jti !== "") {
    out.jti = jti;
  }
  const owner = record["owner"];
  if (typeof owner === "number" && Number.isSafeInteger(owner) && owner > 0) {
    out.owner = owner;
  }
  return out;
}

/** The stored ledger, unexpired and well-formed entries only, newest last. */
export function parseStoredTurnCredentials(value: unknown, nowSec: number): TurnCredentialRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: TurnCredentialRecord[] = [];
  for (const entry of value) {
    const record = parseRecord(entry, nowSec);
    if (record !== null) {
      out.push(record);
    }
  }
  return out.slice(-MAX_TURN_CREDENTIALS);
}

/**
 * The records an issue call names, from its query: `ids` comma-separated,
 * with the shared `jti`, `device`, `owner` and `exp`. Null when the call is
 * malformed: no ids, too many, or an `owner` that is present but not a uid.
 */
export function parseIssuedParams(params: URLSearchParams, nowSec: number): TurnCredentialRecord[] | null {
  const ids = (params.get("ids") ?? "").split(",").filter((id) => id !== "");
  if (ids.length === 0 || ids.length > MAX_ISSUED_IDS) {
    return null;
  }
  const ownerRaw = params.get("owner");
  const owner = ownerRaw === null ? undefined : Number(ownerRaw);
  if (owner !== undefined && (!/^[1-9][0-9]*$/.test(ownerRaw ?? "") || !Number.isSafeInteger(owner))) {
    return null;
  }
  const exp = Number(params.get("exp"));
  const jti = params.get("jti") ?? undefined;
  const device = normalizeDevice(params.get("device"));
  const records: TurnCredentialRecord[] = [];
  for (const id of ids) {
    const record = parseRecord({ id, jti, device, owner, exp }, nowSec);
    if (record !== null) {
      records.push(record);
    }
  }
  return records;
}

/** The ledger with `records` appended, expired entries dropped, the oldest trimmed past the cap. */
export function addTurnCredentials(
  list: TurnCredentialRecord[],
  records: TurnCredentialRecord[],
  nowSec: number,
): TurnCredentialRecord[] {
  return [...list, ...records].filter((record) => record.exp > nowSec).slice(-MAX_TURN_CREDENTIALS);
}

/**
 * Split the live ledger into the records `matches` picks and the rest.
 * Expired records fall out of both.
 */
export function takeTurnCredentials(
  list: TurnCredentialRecord[],
  nowSec: number,
  matches: (record: TurnCredentialRecord) => boolean,
): { taken: TurnCredentialRecord[]; kept: TurnCredentialRecord[] } {
  const taken: TurnCredentialRecord[] = [];
  const kept: TurnCredentialRecord[] = [];
  for (const record of list) {
    if (record.exp <= nowSec) {
      continue;
    }
    (matches(record) ? taken : kept).push(record);
  }
  return { taken, kept };
}

/**
 * Drop the records `matches` picks (and any expired ones), revoking their
 * identifiers, then persist when the ledger changed.
 */
export function revokeMatchingTurnCredentials(
  host: TurnLedgerHost,
  nowSec: number,
  matches: (record: TurnCredentialRecord) => boolean,
): void {
  const before = host.turnCredentials.length;
  const { taken, kept } = takeTurnCredentials(host.turnCredentials, nowSec, matches);
  host.turnCredentials = kept;
  if (taken.length > 0) {
    host.revokeTurnIds(taken.map((record) => record.id));
  }
  if (kept.length !== before) {
    host.save();
  }
}

/**
 * A `device_removed` management frame: the host of this room drops every
 * credential this room's users were issued with that device, including the
 * ones minted for another owner room. The ledger is per account, so a
 * removal here never reaches another account's credentials. False when the
 * frame names no valid device.
 */
export function applyDeviceRemoved(host: TurnLedgerHost, body: Record<string, unknown>, nowSec: number): boolean {
  const device = normalizeDevice(body["device_id"]);
  if (device === "") {
    return false;
  }
  revokeMatchingTurnCredentials(host, nowSec, (record) => record.device === device);
  return true;
}

/**
 * The internal ledger endpoints, served before the upgrade check:
 * - `GET|POST /internal/turn-grant?uid=` reads or records the grant window.
 * - `POST /internal/turn-issued?ids=&jti=&device=&owner=&exp=` files
 *   freshly minted credentials on the caller's room.
 * - `POST /internal/turn-revoke-owner?owner=` revokes what this room's
 *   user holds for one owner room, when that owner dropped them.
 * Null when the request targets none of them, so the caller falls through.
 */
export function serveTurnLedgerRequest(host: TurnLedgerHost, request: Request, url: URL, nowMs: number): Response | null {
  const nowSec = Math.floor(nowMs / 1000);
  if (url.pathname === TURN_GRANT_PATH) {
    const uid = parseUidParam(url.searchParams.get("uid"));
    if (request.method === "GET") {
      return json({ limited: checkTurnLimited(host.turnGrants, uid, nowMs) }, 200);
    }
    if (request.method !== "POST") {
      return null;
    }
    const limited = recordGrantStamp(host.turnGrants, uid, nowMs);
    if (!limited) {
      host.save();
    }
    return json({ limited }, 200);
  }
  if (request.method !== "POST") {
    return null;
  }
  if (url.pathname === TURN_ISSUED_PATH) {
    const records = parseIssuedParams(url.searchParams, nowSec);
    if (records === null) {
      return json({ error: "bad_request" }, 400);
    }
    host.turnCredentials = addTurnCredentials(host.turnCredentials, records, nowSec);
    host.save();
    return json({ ok: true }, 200);
  }
  if (url.pathname === TURN_REVOKE_OWNER_PATH) {
    const owner = parseUidParam(url.searchParams.get("owner"));
    if (owner === null) {
      return json({ error: "bad_request" }, 400);
    }
    revokeMatchingTurnCredentials(host, nowSec, (record) => record.owner === owner);
    return json({ ok: true }, 200);
  }
  return null;
}

/** Revoke each identifier at Cloudflare, kept alive past the response by waitUntil. */
export function revokeIdsInBackground(
  env: TurnRevokeEnv,
  state: { waitUntil(promise: Promise<unknown>): void },
  ids: string[],
): void {
  for (const id of ids) {
    state.waitUntil(revokeCredential(env, id));
  }
}

/**
 * A guest uid lost its owner's allow list: tell the guest's own room to
 * revoke what it holds for `ownUid`. Best effort; skipped without a room
 * binding or without this room's own uid.
 */
export function revokeDroppedGuests(
  env: { USER_ROOM?: RoomNamespace },
  state: { id?: { readonly name?: string }; waitUntil(promise: Promise<unknown>): void },
  droppedUids: number[],
): void {
  const rooms = env.USER_ROOM;
  const ownUid = Number(state.id?.name);
  if (rooms === undefined || !Number.isSafeInteger(ownUid) || ownUid <= 0) {
    return;
  }
  for (const uid of droppedUids) {
    if (uid === ownUid) {
      continue;
    }
    const stub: RoomStub = rooms.get(rooms.idFromName(String(uid)));
    const request = new Request(`https://user-room${TURN_REVOKE_OWNER_PATH}?owner=${ownUid}`, { method: "POST" });
    state.waitUntil(stub.fetch(request).catch(() => undefined));
  }
}
