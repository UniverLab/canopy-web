// SPDX-License-Identifier: Apache-2.0
/**
 * Every literal shared by two or more modules lives here, so the relay's
 * wire details have exactly one home. If the same string appears in any
 * other module, it belongs here instead.
 */

/**
 * Signed session cookie set by the OAuth callback. The `__Host-` prefix
 * binds the cookie to the host: browsers only send it over Secure with
 * `Path=/` and no `Domain`, so a request carrying the old `cr_session`
 * name arrives without a session and signs in again.
 */
export const SESSION_COOKIE = "__Host-cr_session";

/**
 * Previous session cookie name, accepted only on plaintext `http:` requests
 * (local `wrangler dev` and the serve suite): browsers refuse to store the
 * `Secure` `__Host-` cookie without TLS, so no real browser can present it
 * there. Never accepted on `https:`, where `__Host-` is available.
 */
export const LEGACY_SESSION_COOKIE = "cr_session";

/** Readable session-presence hint mirroring the session cookie (value "1"). */
export const SESSION_HINT_COOKIE = "cr_hint";

/** Short-lived OAuth state cookie, cleared by the callback. */
export const STATE_COOKIE = "cr_oauth_state";

/** Internal headers the Worker sets when forwarding to the room. */
export const RELAY_ROLE_HEADER = "X-Relay-Role";
export const RELAY_HOST_ID_HEADER = "X-Relay-Host-Id";
export const RELAY_LABEL_HEADER = "X-Relay-Label";
/** The browser's GitHub identity; set on device and guest forwards. */
export const RELAY_LOGIN_HEADER = "X-Relay-Login";
export const RELAY_UID_HEADER = "X-Relay-Uid";
/** SHA-256 hex of the guest's invite code; set only on guest forwards. */
export const RELAY_INVITE_HASH_HEADER = "X-Relay-Invite-Hash";
/** The session's jti, set on device and guest forwards whose cookie carries one. */
export const RELAY_JTI_HEADER = "X-Relay-Jti";
/** The session's unix expiry, set beside the jti on device and guest forwards. */
export const RELAY_EXP_HEADER = "X-Relay-Exp";

/** Largest accepted WebSocket frame, in bytes. */
export const FRAME_MAX_BYTES = 65536;

/** Most device sockets a room holds; the next one is refused. */
export const MAX_DEVICES = 8;

/** Most distinct host ids a room holds; the next one is refused. */
export const MAX_HOSTS = 8;

/**
 * How long a dropped host stays listed as `reconnecting`, in milliseconds:
 * a host whose socket left less than this long ago is still named.
 */
export const RECONNECT_GRACE_MS = 60000;

/** Coalescing window for the hosts broadcast, in milliseconds. */
export const HOSTS_DELAY_MS = 250;

/** Most guest sockets a room holds; counted apart from devices. */
export const MAX_GUESTS = 8;

/** Most `pair_init` bodies a room accepts per window. */
export const PAIR_INIT_MAX = 20;

/** The `pair_init` window, in milliseconds. */
export const PAIR_INIT_WINDOW_MS = 600000;

/** Most frames one socket sends per rate window; relay traffic is signaling-only. */
export const SOCKET_RATE_MAX = 30;

/** The per-socket frame budget window, in milliseconds. */
export const SOCKET_RATE_WINDOW_MS = 10000;

/** How long a verified host token stays cached, in seconds. */
export const HOST_CACHE_TTL_S = 300;

/** Error codes the relay itself sends. */
export type RelayErrorCode = "no_target" | "too_large" | "rate_limited" | "bad_frame" | "forbidden" | "too_many_hosts";

/** An envelope a client sends: a target plus an opaque body. */
export interface IncomingFrame {
  to: string;
  body: unknown;
}

/**
 * An envelope the room delivers: a source plus the untouched body. Frames to
 * a host also carry the door-attested login/uid as top-level siblings.
 */
export interface OutgoingFrame {
  from: string;
  login?: string;
  uid?: number;
  body: unknown;
}

/** The per-socket attachment; runtime state lives only here. */
export interface RoomAttachment {
  role: "device" | "host" | "guest";
  host_id?: string;
  label?: string;
  conn: string;
  /** Epoch milliseconds at which the socket was accepted; set beside `conn`. */
  opened_at?: number;
  /** The browser's GitHub login and id; set on device and guest sockets. */
  login?: string;
  uid?: number;
  /** The host_id whose invite admitted this guest; absent for legacy guests. */
  invited_by?: string;
  /** The session jti and unix expiry; set on device and guest sockets whose cookie carries them. */
  jti?: string;
  exp?: number;
  /** The frame budget, lazily set at the first frame: tokens left and when. */
  rate?: { tokens: number; at: number };
  /** A host that synced its MCP tokens on this connection; live only, never stored. */
  mcp?: boolean;
}

/** One host entry in the `hosts` notice. */
export interface HostItem {
  host_id: string;
  label: string;
  /**
   * Present only for a host with no live socket: `needs_login` when its
   * sign-in expired, `reconnecting` while a drop less than
   * RECONNECT_GRACE_MS old still names it. Omitted for online hosts;
   * older clients ignore the field.
   */
  state?: string;
  /**
   * Present (and true) only when the host synced its MCP tokens on its
   * live connection: the browsers show the AI-chat section. Grants nothing.
   */
  mcp?: boolean;
}

/**
 * The fixed-name UserRoom holding the host directory: host_id to uid,
 * label, and the SHA-256 hash of the host's last verified bearer token.
 * A bare 401 carries no uid, so the Worker checks the presented token's
 * hash against this room before marking the host rejected; a foreign-app
 * rejection checks the attested uid instead. Success writes here.
 */
export const HOST_DIRECTORY_ROOM_NAME = "host-directory";

/** The Worker records a verified host here: `{host_id, uid, label, token_hash?}`. */
export const HOST_SEEN_PATH = "/internal/host-seen";

/** The Worker records a rejected host here: `{host_id, label, rejected_at}`. */
export const HOST_REJECTED_PATH = "/internal/host-rejected";

/** Logout tells the caller's room to close one session: `POST ?jti=...`. */
export const SESSION_LOGOUT_PATH = "/internal/session-logout";

/** The guest door records a joined owner room on the guest's room: `POST ?jti=...&owner_uid=...&exp=...`. */
export const GUEST_SESSION_PATH = "/internal/guest-session";

/**
 * The Worker looks a host id up here: `GET ?host_id=...&token_hash=...`
 * answers `{uid, label}` (plus `token_matched` when `token_hash` is sent)
 * or 404.
 */
export const HOST_LOOKUP_PATH = "/internal/host-lookup";

/** Storage key holding the rejected hosts map in a uid room. */
export const HOST_REJECTED_KEY = "hostRejected";

/** Storage key holding the recently dropped hosts map in a uid room. */
export const LOST_HOSTS_KEY = "lostHosts";

/** Storage key holding the host directory map in the directory room. */
export const HOST_DIRECTORY_KEY = "hostDirectory";

/** Most rejected hosts one uid room keeps; older entries prune first. */
export const MAX_REJECTED_HOSTS = 20;

/** Most directory entries the directory room keeps; older entries prune first. */
export const MAX_DIRECTORY_HOSTS = 500;

/**
 * The security headers every response carries.
 *
 * The style directives allow what xterm.js needs and nothing more, measured
 * with a Playwright run that collects `securitypolicyviolation` events while
 * opening a session, typing, pushing output, resizing, zooming, then
 * rendering the graphs list (2026-10-29, @xterm/xterm 5.5.0,
 * @xterm/addon-webgl 0.18.0). On `Terminal.open()` the DOM renderer injects
 * two `<style>` elements — a 105-char dimensions rule and the ~55 KB
 * theme/ANSI stylesheet — reporting six `style-src-elem` violations before
 * the WebGL renderer replaces it; typing, output, resizing and zooming add
 * none (all sizing is CSSOM `element.style` writes, which the style
 * directives do not govern). The rules embed the runtime theme, fonts and
 * per-terminal keyframes, and xterm injects them itself on every open and on
 * its supported WebGL-to-DOM fallback (verified: a context loss re-injects
 * both, +6 violations), so no static stylesheet or hash can replace them:
 * `style-src-elem 'self' 'unsafe-inline'` is the last resort.
 * `style-src-attr 'unsafe-inline'` covers the live DOM renderer's cell
 * `style` attributes (selection backgrounds, truecolor cells) and the graphs
 * list's progress-bar widths (2 per render, refused without it).
 * `script-src` stays `'self'`.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; connect-src 'self' wss://remote.univerlab.org https://graphs.univerlab.org; " +
    "img-src 'self' data: blob:; style-src 'self'; style-src-attr 'unsafe-inline'; " +
    "style-src-elem 'self' 'unsafe-inline'; script-src 'self'; media-src 'self' blob:; " +
    "frame-src 'self' blob:; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** Set the security headers on `headers` and return it. */
export function applySecurityHeaders(headers: Headers): Headers {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  return headers;
}
