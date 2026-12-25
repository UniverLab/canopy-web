// SPDX-License-Identifier: Apache-2.0
/**
 * The OAuth state of one UserRoom: single-use authorization codes (120 s),
 * access tokens (1 h) and refresh tokens (30 d), grouped into families.
 * Only hashes are kept. A refresh token rotates on every use; presenting a
 * spent one revokes its whole family. The state is serialized under
 * `oauthTokens` in the room's storage.
 *
 * Times are unix seconds, passed in by the caller so the store is testable.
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

const ENCODER = new TextEncoder();
const MAX_RECORDS = 512;

/** A pending authorization code: only its hash, the grant it binds and its expiry. */
export interface CodeRecord {
  sha256_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
}

/** An access or refresh token record, with its family and rotation state. */
export interface TokenRecord {
  token_id: string;
  kind: "oa" | "rt";
  sha256_hash: string;
  family_id: string;
  client_id: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
  used: boolean;
  revoked: boolean;
}

/** The token response of RFC 6749 section 5.1. */
export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** A successful grant, with the new access record the host must learn of. */
export interface GrantOk {
  ok: true;
  body: TokenResponse;
  access: TokenRecord;
}

/** A refused grant: the RFC 6749 error code. */
export interface GrantError {
  ok: false;
  error: "invalid_grant";
  /** Access records a refresh-token reuse revoked along with its family. */
  revoked?: TokenRecord[];
}

/** What an exchange or refresh answered. */
export type GrantResult = GrantOk | GrantError;

/** The fields a new code binds. */
export interface CodeInput {
  uid: number;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  host_id: string;
  scopes: string[];
  now: number;
}

/** The access record the relay authenticates `POST /mcp` against. */
export interface OauthAccess {
  token_id: string;
  sha256_hash: string;
  host_id: string;
  scopes: string[];
  expires_at: number;
  revoked: false;
}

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

/** A stored code, or null when a field is missing or mistyped. */
function parseCode(value: unknown): CodeRecord | null {
  const item = asRecord(value);
  if (item === null || typeof item["sha256_hash"] !== "string" || typeof item["client_id"] !== "string") {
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
    client_id: item["client_id"],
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
  const strings = ["token_id", "sha256_hash", "family_id", "client_id", "host_id"].every(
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
    client_id: item["client_id"] as string,
    host_id: item["host_id"] as string,
    scopes: [...item["scopes"]],
    expires_at: item["expires_at"],
    used: item["used"] === true,
    revoked: item["revoked"] === true,
  };
}

/** The OAuth codes and tokens of one room. */
export class OauthStore {
  private codes: CodeRecord[] = [];
  private tokens: TokenRecord[] = [];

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

  /** Issue a single-use code for a validated grant; returns the plaintext code once. */
  async issueCode(input: CodeInput): Promise<string> {
    this.prune(input.now);
    const code = mintToken("oc", input.uid);
    this.codes.push({
      sha256_hash: await sha256Hex(code),
      client_id: input.client_id,
      redirect_uri: input.redirect_uri,
      code_challenge: input.code_challenge,
      host_id: input.host_id,
      scopes: [...input.scopes],
      expires_at: input.now + CODE_TTL_S,
    });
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
    if (record === undefined || record.expires_at <= input.now) {
      return { ok: false, error: "invalid_grant" };
    }
    if (record.client_id !== input.client_id || record.redirect_uri !== input.redirect_uri) {
      return { ok: false, error: "invalid_grant" };
    }
    if (!(await verifyS256(input.code_verifier, record.code_challenge))) {
      return { ok: false, error: "invalid_grant" };
    }
    return this.issuePair(parsed.uid, crypto.randomUUID(), record, input.now);
  }

  /**
   * Rotate a refresh token: the presented one is spent and a new pair is
   * issued in the same family. Presenting a spent one revokes the family.
   */
  async refresh(input: { refresh_token: string; client_id: string; now: number }): Promise<GrantResult> {
    const parsed = parseToken(input.refresh_token);
    if (parsed === null || parsed.kind !== "rt") {
      return { ok: false, error: "invalid_grant" };
    }
    const hash = await sha256Hex(input.refresh_token);
    const record = this.tokens.find((token) => token.kind === "rt" && sameHash(token.sha256_hash, hash));
    if (record === undefined || record.client_id !== input.client_id) {
      return { ok: false, error: "invalid_grant" };
    }
    if (record.used) {
      return { ok: false, error: "invalid_grant", revoked: this.revokeFamily(record.family_id) };
    }
    if (record.revoked || record.expires_at <= input.now) {
      return { ok: false, error: "invalid_grant" };
    }
    record.used = true;
    return this.issuePair(parsed.uid, record.family_id, record, input.now);
  }

  /**
   * RFC 7009 revocation: the token's whole family is revoked. Returns the
   * access records it revoked, so the host can be told. Unknown tokens are
   * a no-op.
   */
  async revoke(input: { token: string }): Promise<TokenRecord[]> {
    const parsed = parseToken(input.token);
    if (parsed === null || (parsed.kind !== "oa" && parsed.kind !== "rt")) {
      return [];
    }
    const hash = await sha256Hex(input.token);
    const record = this.tokens.find((token) => sameHash(token.sha256_hash, hash));
    if (record === undefined) {
      return [];
    }
    return this.revokeFamily(record.family_id);
  }

  /** The unexpired, unrevoked access record whose hash matches, or null. */
  findAccess(hash: string, now: number): OauthAccess | null {
    for (const token of this.tokens) {
      if (token.kind === "oa" && !token.revoked && token.expires_at > now && sameHash(token.sha256_hash, hash)) {
        return {
          token_id: token.token_id,
          sha256_hash: token.sha256_hash,
          host_id: token.host_id,
          scopes: [...token.scopes],
          expires_at: token.expires_at,
          revoked: false,
        };
      }
    }
    return null;
  }

  /** Mint an access and a refresh token for `uid` in `family`, bound to the grant. */
  private async issuePair(
    uid: number,
    family: string,
    grant: Pick<CodeRecord | TokenRecord, "client_id" | "host_id" | "scopes">,
    now: number,
  ): Promise<GrantOk> {
    this.prune(now);
    const accessToken = mintToken("oa", uid);
    const refreshToken = mintToken("rt", uid);
    const access: TokenRecord = {
      token_id: crypto.randomUUID(),
      kind: "oa",
      sha256_hash: await sha256Hex(accessToken),
      family_id: family,
      client_id: grant.client_id,
      host_id: grant.host_id,
      scopes: [...grant.scopes],
      expires_at: now + ACCESS_TTL_S,
      used: false,
      revoked: false,
    };
    this.tokens.push(access, {
      ...access,
      token_id: crypto.randomUUID(),
      kind: "rt",
      sha256_hash: await sha256Hex(refreshToken),
      expires_at: now + REFRESH_TTL_S,
    });
    return {
      ok: true,
      access,
      body: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TTL_S,
        refresh_token: refreshToken,
        scope: grant.scopes.join(" "),
      },
    };
  }

  /**
   * Revoke every record of a family. Returns the access records this call
   * newly revoked (copies), so the caller can tell the host about each one.
   */
  private revokeFamily(family: string): TokenRecord[] {
    const newlyRevoked: TokenRecord[] = [];
    for (const token of this.tokens) {
      if (token.family_id === family) {
        if (token.kind === "oa" && !token.revoked) {
          newlyRevoked.push({ ...token, scopes: [...token.scopes], revoked: true });
        }
        token.revoked = true;
      }
    }
    return newlyRevoked;
  }

  /** Drop expired codes and tokens, then the oldest records past the cap. */
  private prune(now: number): void {
    this.codes = this.codes.filter((code) => code.expires_at > now);
    this.tokens = this.tokens.filter((token) => token.expires_at > now);
    if (this.codes.length > MAX_RECORDS) {
      this.codes = this.codes.slice(-MAX_RECORDS);
    }
    if (this.tokens.length > MAX_RECORDS * 2) {
      this.tokens = this.tokens.slice(-MAX_RECORDS * 2);
    }
  }
}
