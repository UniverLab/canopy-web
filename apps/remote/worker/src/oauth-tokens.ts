// SPDX-License-Identifier: Apache-2.0
/**
 * The OAuth token strings of the Remote MCP gateway. Every kind names the
 * user's uid so the Worker can route a request to the owner's UserRoom
 * before any state is read:
 *
 *   cnpy_oa_<uid>_<64 hex>   access token (accepted by POST /mcp)
 *   cnpy_rt_<uid>_<64 hex>   refresh token (accepted by POST /oauth/token only)
 *   cnpy_oc_<uid>_<64 hex>   authorization code (accepted by POST /oauth/token only)
 *
 * Only the SHA-256 hash of a string is ever stored; the plaintext goes to
 * the caller once and is never persisted.
 */

/** The kinds of OAuth token string. */
export type TokenKind = "oa" | "rt" | "oc";

/** A parsed token string: its kind and the uid it names. */
export interface ParsedToken {
  kind: TokenKind;
  uid: number;
}

const TOKEN_PATTERN = /^cnpy_(oa|rt|oc)_([1-9][0-9]*)_([0-9a-f]{64})$/;

/** A fresh token string of `kind` for `uid`, from 256 random bits. */
export function mintToken(kind: TokenKind, uid: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `cnpy_${kind}_${uid}_${hex}`;
}

/** The kind and uid a token string names, or null when it is malformed. */
export function parseToken(token: string): ParsedToken | null {
  const match = TOKEN_PATTERN.exec(token);
  if (match === null) {
    return null;
  }
  const uid = Number(match[2]);
  if (!Number.isSafeInteger(uid)) {
    return null;
  }
  return { kind: match[1] as TokenKind, uid };
}
