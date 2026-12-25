// SPDX-License-Identifier: Apache-2.0
/**
 * The OAuth state of one UserRoom: single-use authorization codes (120 s),
 * access tokens (1 h) and refresh tokens (30 d), grouped into grants (one
 * family each). Only hashes are kept, of the tokens and of the client_id. A
 * refresh token rotates on every use; a spent one stays for 24 h (at most 50
 * per grant) so its reuse can revoke the grant. A grant is one stable thing:
 * its `family_id` is the `grant_id` both the room and the host know.
 * The state is serialized under `oauthTokens` in the room's storage.
 *
 * Times are unix seconds, passed in by the caller so the store is testable.
 * Mutators mark the state dirty and the hosts whose grants changed; the
 * caller reads those marks once per op (see takeDirty / takeChangedHosts).
 */
import { sha256Hex, timingSafeEqual } from "./codec.js";
import { verifyS256 } from "./oauth-client.js";
import { mintToken, parseToken } from "./oauth-tokens.js";

/** The storage key holding the OAuth state. */
export const OAUTH_TOKENS_KEY = "oauthTokens";
/** How long an authorization code lives. */
export const CODE_TTL_S = 120;
/** How long an access token lives. */
export const ACCESS_TTL_S = 3600;
/** How long a refresh token lives. */
export const REFRESH_TTL_S = 2592000;
/** How long a spent refresh token is kept to detect its reuse. */
export const SPENT_WINDOW_S = 86400;
/** The most spent refresh tokens kept per grant. */
export const MAX_SPENT_PER_GRANT = 50;
/** The most pending codes kept per room. */
export const MAX_CODES = 20;
/** The most live grants kept per user. */
export const MAX_GRANTS = 20;
/** The longest client name kept. */
export const CLIENT_NAME_MAX = 128;

const ENCODER = new TextEncoder();

/** A pending authorization code: only its hashes, the grant it binds and its expiry. */
export interface CodeRecord {
  sha256_hash: string;
  client_hash: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
}

/** An access or refresh token record, with its grant and rotation state. */
export interface TokenRecord {
  token_id: string;
  kind: "oa" | "rt";
  sha256_hash: string;
  family_id: string;
  client_hash: string;
  client_name: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
  issued_at: number;
  used: boolean;
  spent_at: number | null;
  revoked: boolean;
}

/** One live grant as the host learns of it: no token, only the grant's id and limits. */
export interface LiveGrant {
  grant_id: string;
  client_name: string;
  scopes: string[];
  expires_at: number;
}

/** The token response of RFC 6749 section 5.1. */
export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** A successful grant or renewal. */
export interface GrantOk {
  ok: true;
  body: TokenResponse;
}

/** A refused grant: the RFC 6749 error code. */
export interface GrantError {
  ok: false;
  error: "invalid_grant";
}

/** What an exchange or refresh answered. */
export type GrantResult = GrantOk | GrantError;

/** The fields a new code binds. */
export interface CodeInput {
  uid: number;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  host_id: string;
  scopes: string[];
  now: number;
}

/** The access the relay authenticates `POST /mcp` against: the grant it belongs to. */
export interface OauthAccess {
  origin: "oauth";
  /** The grant's id; an `mcp_req` carries it as its token_id. */
  token_id: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
}

/** The grant fields a token inherits. */
type GrantFields = Pick<TokenRecord, "client_hash" | "client_name" | "host_id" | "scopes">;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Constant-time equality of two hex hashes. */
function sameHash(left: string, right: string): boolean {
  return timingSafeEqual(ENCODER.encode(left), ENCODER.encode(right));
}

/** A client name cut to the kept length. */
export function clampClientName(name: string): string {
  return name.slice(0, CLIENT_NAME_MAX);
}

/** A spent refresh token: one the grant has already rotated past. */
function isSpent(token: TokenRecord): boolean {
  return token.kind === "rt" && token.used;
}

/** A stored code, or null when a field is missing or mistyped. */
function parseCode(value: unknown): CodeRecord | null {
  const item = asRecord(value);
  if (item === null || typeof item["sha256_hash"] !== "string" || typeof item["client_hash"] !== "string") {
    return null;
  }
  if (typeof item["redirect_uri"] !== "string" || typeof item["code_challenge"] !== "string") {
    return null;
  }
  if (typeof item["host_id"] !== "string" || !isStringArray(item["scopes"]) || typeof item["expires_at"] !== "number") {
    return null;
  }
  return {
    sha256_hash: item["sha256_hash"],
    client_hash: item["client_hash"],
    client_name: typeof item["client_name"] === "string" ? item["client_name"] : "",
    redirect_uri: item["redirect_uri"],
    code_challenge: item["code_challenge"],
    host_id: item["host_id"],
    scopes: [...item["scopes"]],
    expires_at: item["expires_at"],
  };
}

/** A stored token, or null when a field is missing or mistyped. */
function parseTokenRecord(value: unknown): TokenRecord | null {
  const item = asRecord(value);
  if (item === null || (item["kind"] !== "oa" && item["kind"] !== "rt")) {
    return null;
  }
  const strings = ["token_id", "sha256_hash", "family_id", "client_hash", "host_id"].every(
    (key) => typeof item[key] === "string",
  );
  if (!strings || !isStringArray(item["scopes"]) || typeof item["expires_at"] !== "number") {
    return null;
  }
  return {
    token_id: item["token_id"] as string,
    kind: item["kind"],
    sha256_hash: item["sha256_hash"] as string,
    family_id: item["family_id"] as string,
    client_hash: item["client_hash"] as string,
    client_name: typeof item["client_name"] === "string" ? item["client_name"] : "",
    host_id: item["host_id"] as string,
    scopes: [...item["scopes"]],
    expires_at: item["expires_at"],
    issued_at: typeof item["issued_at"] === "number" ? item["issued_at"] : 0,
    used: item["used"] === true,
    spent_at: typeof item["spent_at"] === "number" ? item["spent_at"] : null,
    revoked: item["revoked"] === true,
  };
}

/** The OAuth codes and grants of one room. */
export class OauthStore {
  private codes: CodeRecord[] = [];
  private tokens: TokenRecord[] = [];
  private dirty = false;
  private readonly changedHosts = new Set<string>();

  /** Load the stored state; a malformed store loads as empty. */
  load(stored: unknown): void {
    const item = asRecord(stored);
    const codes = Array.isArray(item?.["codes"]) ? item["codes"] : [];
    const tokens = Array.isArray(item?.["tokens"]) ? item["tokens"] : [];
    this.codes = codes.map(parseCode).filter((code): code is CodeRecord => code !== null);
    this.tokens = tokens.map(parseTokenRecord).filter((token): token is TokenRecord => token !== null);
  }

  /** The state to persist: copies, so the store never shares its arrays. */
  serialize(): { codes: CodeRecord[]; tokens: TokenRecord[] } {
    return {
      codes: this.codes.map((code) => ({ ...code, scopes: [...code.scopes] })),
      tokens: this.tokens.map((token) => ({ ...token, scopes: [...token.scopes] })),
    };
  }

  /** Whether the state changed since the last call; clears the mark. */
  takeDirty(): boolean {
    const dirty = this.dirty;
    this.dirty = false;
    return dirty;
  }

  /** The hosts whose live grants changed since the last call; clears them. */
  takeChangedHosts(): string[] {
    const hosts = [...this.changedHosts];
    this.changedHosts.clear();
    return hosts;
  }

  /** The unexpired, unrevoked grants bound to `hostId`, one per refresh token. */
  liveGrants(hostId: string, now: number): LiveGrant[] {
    return this.liveRefreshTokens(now)
      .filter((token) => token.host_id === hostId)
      .map((token) => ({
        grant_id: token.family_id,
        client_name: token.client_name,
        scopes: [...token.scopes],
        expires_at: token.expires_at,
      }));
  }

  /** Issue a single-use code for a validated grant; returns the plaintext code once. */
  async issueCode(input: CodeInput): Promise<string> {
    this.prune(input.now);
    const code = mintToken("oc", input.uid);
    this.codes.push({
      sha256_hash: await sha256Hex(code),
      client_hash: await sha256Hex(input.client_id),
      client_name: clampClientName(input.client_name),
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      host_id: input.host_id,
      scopes: [...input.scopes],
      expires_at: input.now + CODE_TTL_S,
    });
    if (this.codes.length > MAX_CODES) {
      this.codes.splice(0, this.codes.length - MAX_CODES);
    }
    this.markDirty();
    return code;
  }

  /**
   * Redeem a code. The code is spent on the first attempt, right or wrong:
   * a replayed or mis-verified code is refused with invalid_grant.
   */
  async exchangeCode(input: {
    code: string;
    client_id: string;
    redirect_uri: string;
    code_verifier: string;
    now: number;
  }): Promise<GrantResult> {
    const parsed = parseToken(input.code);
    if (parsed === null || parsed.kind !== "oc") {
      return { ok: false, error: "invalid_grant" };
    }
    const hash = await sha256Hex(input.code);
    const index = this.codes.findIndex((code) => sameHash(code.sha256_hash, hash));
    if (index === -1) {
      return { ok: false, error: "invalid_grant" };
    }
    const [record] = this.codes.splice(index, 1);
    this.markDirty();
    if (record === undefined || record.expires_at <= input.now) {
      return { ok: false, error: "invalid_grant" };
    }
    const clientHash = await sha256Hex(input.client_id);
    if (!sameHash(record.client_hash, clientHash) || record.redirect_uri !== input.redirect_uri) {
      return { ok: false, error: "invalid_grant" };
    }
    if (!(await verifyS256(input.code_verifier, record.code_challenge))) {
      return { ok: false, error: "invalid_grant" };
    }
    return this.startGrant(parsed.uid, record, input.now);
  }

  /**
   * Rotate a refresh token: the presented one is spent and a new pair is
   * issued in the same grant. Presenting a spent one revokes the grant; an
   * unknown or long-spent one is refused and changes nothing.
   */
  async refresh(input: { refresh_token: string; client_id: string; now: number }): Promise<GrantResult> {
    const parsed = parseToken(input.refresh_token);
    if (parsed === null || parsed.kind !== "rt") {
      return { ok: false, error: "invalid_grant" };
    }
    this.pruneSpent(input.now);
    const hash = await sha256Hex(input.refresh_token);
    const record = this.tokens.find((token) => token.kind === "rt" && sameHash(token.sha256_hash, hash));
    if (record === undefined || !sameHash(record.client_hash, await sha256Hex(input.client_id))) {
      return { ok: false, error: "invalid_grant" };
    }
    if (record.used) {
      this.endGrant(record.family_id, record.host_id);
      return { ok: false, error: "invalid_grant" };
    }
    if (record.revoked || record.expires_at <= input.now) {
      return { ok: false, error: "invalid_grant" };
    }
    record.used = true;
    record.spent_at = input.now;
    const result = await this.issuePair(parsed.uid, record.family_id, record, input.now);
    this.markGrant(record.host_id);
    return result;
  }

  /**
   * RFC 7009 revocation: the token's whole grant is revoked. An unknown token
   * is a no-op that writes nothing.
   */
  async revoke(input: { token: string }): Promise<void> {
    const parsed = parseToken(input.token);
    if (parsed === null || (parsed.kind !== "oa" && parsed.kind !== "rt")) {
      return;
    }
    const hash = await sha256Hex(input.token);
    const record = this.tokens.find((token) => sameHash(token.sha256_hash, hash));
    if (record !== undefined) {
      this.endGrant(record.family_id, record.host_id);
    }
  }

  /**
   * A host ends one of its own grants by id. A grant bound to another host
   * is not touched; returns false then.
   */
  revokeGrant(hostId: string, grantId: string): boolean {
    const owned = this.tokens.some((token) => token.family_id === grantId && token.host_id === hostId);
    if (owned) {
      this.endGrant(grantId, hostId);
    }
    return owned;
  }

  /** The unexpired, unrevoked access whose hash matches, or null. */
  findAccess(hash: string, now: number): OauthAccess | null {
    for (const token of this.tokens) {
      if (token.kind === "oa" && !token.revoked && token.expires_at > now && sameHash(token.sha256_hash, hash)) {
        return {
          origin: "oauth",
          token_id: token.family_id,
          host_id: token.host_id,
          scopes: [...token.scopes],
          expires_at: token.expires_at,
        };
      }
    }
    return null;
  }

  /** A new grant from a redeemed code, then the live-grant cap. */
  private async startGrant(uid: number, grant: GrantFields, now: number): Promise<GrantResult> {
    const result = await this.issuePair(uid, crypto.randomUUID(), grant, now);
    this.markGrant(grant.host_id);
    this.enforceGrantCap(now);
    return result;
  }

  /** Mint an access and a refresh token for `uid` in `family`. The access is the only one kept. */
  private async issuePair(uid: number, family: string, grant: GrantFields, now: number): Promise<GrantOk> {
    this.prune(now);
    const accessToken = mintToken("oa", uid);
    const refreshToken = mintToken("rt", uid);
    const base = {
      family_id: family,
      client_hash: grant.client_hash,
      client_name: grant.client_name,
      host_id: grant.host_id,
      scopes: [...grant.scopes],
      issued_at: now,
      used: false,
      spent_at: null,
      revoked: false,
    };
    this.tokens = this.tokens.filter((token) => token.family_id !== family || token.kind !== "oa");
    this.tokens.push(
      {
        ...base,
        token_id: crypto.randomUUID(),
        kind: "oa",
        sha256_hash: await sha256Hex(accessToken),
        expires_at: now + ACCESS_TTL_S,
      },
      {
        ...base,
        token_id: crypto.randomUUID(),
        kind: "rt",
        sha256_hash: await sha256Hex(refreshToken),
        expires_at: now + REFRESH_TTL_S,
      },
    );
    return {
      ok: true,
      body: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TTL_S,
        refresh_token: refreshToken,
        scope: grant.scopes.join(" "),
      },
    };
  }

  /** End a grant and tell its host, if anything changed. */
  private endGrant(family: string, hostId: string): void {
    if (this.revokeFamily(family)) {
      this.markGrant(hostId);
    }
  }

  /** Revoke every record of a grant; true when any record was live until now. */
  private revokeFamily(family: string): boolean {
    let changed = false;
    for (const token of this.tokens) {
      if (token.family_id === family && !token.revoked) {
        token.revoked = true;
        changed = true;
      }
    }
    return changed;
  }

  /** The current refresh tokens that are unspent, unrevoked and unexpired. */
  private liveRefreshTokens(now: number): TokenRecord[] {
    return this.tokens.filter((token) => token.kind === "rt" && !token.used && !token.revoked && token.expires_at > now);
  }

  /** Past the live-grant cap, the grant renewed longest ago ends. */
  private enforceGrantCap(now: number): void {
    let live = this.liveRefreshTokens(now);
    while (live.length > MAX_GRANTS) {
      const oldest = live.reduce((left, right) => (right.issued_at < left.issued_at ? right : left));
      this.endGrant(oldest.family_id, oldest.host_id);
      live = this.liveRefreshTokens(now);
    }
  }

  /** Mark a change to a grant: the state is dirty and its host's grant list changed. */
  private markGrant(hostId: string): void {
    this.markDirty();
    this.changedHosts.add(hostId);
  }

  private markDirty(): void {
    this.dirty = true;
  }

  /** Drop expired codes and tokens, and spent refresh tokens past their window or cap. */
  private prune(now: number): void {
    this.codes = this.codes.filter((code) => code.expires_at > now);
    this.tokens = this.tokens.filter((token) => token.expires_at > now);
    this.pruneSpent(now);
  }

  /** Keep only the spent refresh tokens of the last 24 h, at most 50 per grant. */
  private pruneSpent(now: number): void {
    const floor = now - SPENT_WINDOW_S;
    const perGrant = new Map<string, number>();
    const drop = new Set<TokenRecord>();
    const spent = this.tokens.filter(isSpent).sort((left, right) => (right.spent_at ?? 0) - (left.spent_at ?? 0));
    for (const token of spent) {
      const count = perGrant.get(token.family_id) ?? 0;
      perGrant.set(token.family_id, count + 1);
      if (count >= MAX_SPENT_PER_GRANT || (token.spent_at ?? 0) <= floor) {
        drop.add(token);
      }
    }
    this.tokens = this.tokens.filter((token) => !drop.has(token));
  }
}
