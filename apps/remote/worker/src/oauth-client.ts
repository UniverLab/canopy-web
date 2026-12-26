// SPDX-License-Identifier: Apache-2.0
/**
 * OAuth client registration (RFC 7591) and PKCE S256 (RFC 7636) for the
 * Remote MCP gateway. Registration is anonymous and the relay keeps no
 * client table: a client_id carries its own metadata, `<payload>.<mac>`,
 * where the payload is the base64url JSON of {client_name, redirect_uris}, the
 * same shape a registration body has, and the MAC is HMAC-SHA256 over the
 * payload text with SESSION_SECRET. A forged or altered client_id fails the
 * MAC; nothing about a client is stored.
 */
import { b64urlDecode, b64urlEncode, timingSafeEqual } from "./codec.js";

const ENCODER = new TextEncoder();
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_REDIRECT_URIS = 8;
const MAX_NAME_LENGTH = 128;

/** The longest redirect URI, in characters, the room accepts anywhere. */
export const REDIRECT_URI_MAX = 512;

/** The grant types a registered client may use. */
export const CLIENT_GRANT_TYPES = ["authorization_code", "refresh_token"] as const;

/** A registered client's metadata, as the client_id carries it. */
export interface ClientMetadata {
  name: string;
  redirect_uris: string[];
}

/**
 * True for a redirect URI a client may register: https, or http on the
 * loopback host, with no fragment. Every other scheme and host is refused.
 */
export function isAllowedRedirectUri(text: string): boolean {
  if (text.includes("#")) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol === "https:") {
    return url.hostname !== "";
  }
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/** HMAC-SHA256 of `text` under `secret`, base64url. */
export async function macText(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", ENCODER.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, ENCODER.encode(text));
  return b64urlEncode(new Uint8Array(signature));
}

/** True when `mac` is the HMAC of `text` under `secret`, compared in constant time. */
export async function verifyMac(secret: string, text: string, mac: string): Promise<boolean> {
  const expected = await macText(secret, text);
  return timingSafeEqual(ENCODER.encode(expected), ENCODER.encode(mac));
}

/**
 * The validated metadata of a registration body, or an RFC 7591 error code
 * ("invalid_redirect_uri" or "invalid_client_metadata") when it is refused.
 */
export function parseClientMetadata(body: unknown): ClientMetadata | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "invalid_client_metadata";
  }
  const record = body as Record<string, unknown>;
  const uris = record["redirect_uris"];
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    return "invalid_redirect_uri";
  }
  const allowed = (uri: unknown): uri is string =>
    typeof uri === "string" && uri.length <= REDIRECT_URI_MAX && isAllowedRedirectUri(uri);
  if (!uris.every(allowed)) {
    return "invalid_redirect_uri";
  }
  const rawName = record["client_name"];
  // The consent page and the host's terminal print it: no control or direction-changing characters.
  const name = typeof rawName === "string" ? rawName.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, MAX_NAME_LENGTH) : "";
  return { name, redirect_uris: [...uris] };
}

/** A signed client_id for `metadata`. */
export async function issueClientId(metadata: ClientMetadata, secret: string): Promise<string> {
  const body = { client_name: metadata.name, redirect_uris: metadata.redirect_uris };
  const payload = b64urlEncode(ENCODER.encode(JSON.stringify(body)));
  return `${payload}.${await macText(secret, payload)}`;
}

/** The metadata a client_id carries, or null when its MAC or shape is wrong. */
export async function verifyClientId(clientId: string, secret: string): Promise<ClientMetadata | null> {
  const parts = clientId.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [payload = "", mac = ""] = parts;
  if (!(await verifyMac(secret, payload, mac))) {
    return null;
  }
  const bytes = b64urlDecode(payload);
  if (bytes === null) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const parsed = parseClientMetadata(decoded);
  return typeof parsed === "string" ? null : parsed;
}

/** True when base64url(SHA-256(verifier)) equals `challenge`, compared in constant time. */
export async function verifyS256(verifier: string, challenge: string): Promise<boolean> {
  if (!VERIFIER_PATTERN.test(verifier)) {
    return false;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", ENCODER.encode(verifier)));
  return timingSafeEqual(ENCODER.encode(b64urlEncode(digest)), ENCODER.encode(challenge));
}
