// SPDX-License-Identifier: Apache-2.0
// Relay WebSocket client: JSON envelopes {to, body} out, {from, body} in,
// over wss://<origin>/ws/device.

export interface RelayFrame {
  from: string;
  body: unknown;
}

export interface OnlineHost {
  host_id: string;
  label: string;
  /**
   * Present only for a host with no live socket: `needs_login` when its
   * sign-in expired, `reconnecting` while a drop less than 60 seconds old
   * still names it. Older relays never send it; anything else is dropped
   * on parse.
   */
  state?: string;
  /** True when the computer announced its MCP tokens on its live connection; the AI-chats section shows. */
  mcp?: boolean;
}

export type WebSocketFactory = (url: string) => WebSocket;

/**
 * The relay closes a device socket with this code when the session behind
 * it is gone (signed out or expired); the page signs out instead of
 * retrying. A failed upgrade answers 401 where the socket only sees an
 * error, so that half is detected through /auth/me.
 */
export const SESSION_EXPIRED_CLOSE_CODE = 4401;

/**
 * How long a socket may stay neither open nor closed before it is declared
 * dead. Without this a suspended phone radio hangs connect() forever: the
 * keepalive sees `connecting` and never retries, and the connection manager
 * sits in "attempting" past every unlock.
 */
export const OPEN_TIMEOUT_MS = 10000;

export function defaultRelayUrl(): string {
  const { protocol, host } = globalThis.location;
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}/ws/device`;
}

/** The user-facing message for a relay close code. */
export function relayCloseMessage(code: number): string {
  if (code === 4000) {
    return "Replaced by a newer connection";
  }
  if (code === 4003) {
    return "access revoked";
  }
  if (code === 4008) {
    return "Too many devices connected";
  }
  if (code === 4009) {
    return "Too many attempts, try again later";
  }
  if (code === SESSION_EXPIRED_CLOSE_CODE) {
    return "Session expired";
  }
  if (code === 1013) {
    return "Relay is busy, try again";
  }
  return "Could not reach the relay";
}

function parseFrame(data: unknown): RelayFrame | null {
  if (typeof data !== "string") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.from !== "string" || !("body" in record)) {
    return null;
  }
  return { from: record.from, body: record.body };
}

// The relay's {t:"hosts", items} notice listing online hosts.
export function parseHostsList(body: unknown): OnlineHost[] | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.t !== "hosts" || !Array.isArray(record.items)) {
    return null;
  }
  const items: OnlineHost[] = [];
  for (const item of record.items) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const row = item as Record<string, unknown>;
    if (typeof row.host_id === "string" && typeof row.label === "string") {
      // Unknown or older relays send no state; only `needs_login` and
      // `reconnecting` are kept, so a future or bogus value never changes
      // the page.
      const host: OnlineHost = { host_id: row.host_id, label: row.label };
      if (row.state === "needs_login" || row.state === "reconnecting") {
        host.state = row.state;
      }
      // `mcp` is true only when the computer synced its MCP tokens; older relays omit it.
      if (row.mcp === true) {
        host.mcp = true;
      }
      items.push(host);
    }
  }
  return items;
}

export class RelaySocket {
  private ws: WebSocket | null = null;
  private pending: Promise<void> | null = null;
  private cancelPending: (() => void) | null = null;
  private readonly frameHandlers = new Set<(frame: RelayFrame) => void>();
  private readonly closeHandlers = new Set<(ev: CloseEvent) => void>();
  private readonly openHandlers = new Set<() => void>();

  constructor(
    private readonly url: string,
    private readonly createWs: WebSocketFactory = (openUrl) => new WebSocket(openUrl),
  ) {}

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /** True while an open is in flight: connected is still false then. */
  get connecting(): boolean {
    return this.pending !== null;
  }

  onFrame(handler: (frame: RelayFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }

  onClose(handler: (ev: CloseEvent) => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  onOpen(handler: () => void): () => void {
    this.openHandlers.add(handler);
    return () => {
      this.openHandlers.delete(handler);
    };
  }

  // Idempotent: resolves at once when already open, joins a pending attempt.
  // A socket that neither opens nor closes (a suspended phone radio) must
  // not hang forever: the timeout closes it and rejects, so the caller's
  // backoff path runs instead of deadlocking on "connecting".
  connect(): Promise<void> {
    if (this.connected) {
      return Promise.resolve();
    }
    if (this.pending) {
      return this.pending;
    }
    const attempt: Promise<void> = new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.createWs(this.url);
      this.ws = ws;
      let cancel: (() => void) | null = null;
      const settle = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (this.cancelPending === cancel) {
          this.cancelPending = null;
        }
        fn();
      };
      cancel = () => settle(() => reject(new Error("Could not reach the relay")));
      this.cancelPending = cancel;
      const timer = setTimeout(() => {
        settle(() => {
          if (this.ws === ws) {
            this.ws = null;
          }
          try {
            ws.close();
          } catch {
            // Already gone; the close handler below still runs.
          }
          reject(new Error("Could not reach the relay"));
        });
      }, OPEN_TIMEOUT_MS);
      ws.onopen = () => {
        if (this.ws !== ws) {
          return;
        }
        settle(() => {
          resolve();
          for (const handler of this.openHandlers) {
            handler();
          }
        });
      };
      // An error never settles: the close that always follows it carries
      // the code the failure message is mapped from.
      ws.onerror = () => {
        // Settled by the close below.
      };
      ws.onclose = (ev) => {
        const current = this.ws === ws;
        if (current) {
          this.ws = null;
        }
        settle(() => reject(new Error(relayCloseMessage(ev.code))));
        // A replaced socket's late close must not disturb the current
        // one — except the sign-in expiry, which the page signs out on.
        if (current || ev.code === SESSION_EXPIRED_CLOSE_CODE) {
          for (const handler of this.closeHandlers) {
            handler(ev);
          }
        }
      };
      ws.onmessage = (ev: MessageEvent) => {
        if (this.ws !== ws) {
          return;
        }
        const frame = parseFrame(ev.data);
        if (frame) {
          for (const handler of this.frameHandlers) {
            handler(frame);
          }
        }
      };
    });
    this.pending = attempt;
    // A close() between attempts clears the slot itself; only clear when
    // this attempt is still the current one. The derived promise is
    // swallowed: callers observe `attempt` itself.
    void attempt
      .finally(() => {
        if (this.pending === attempt) {
          this.pending = null;
        }
      })
      .catch(() => {
        // Callers observe `attempt` itself; this only clears the slot.
      });
    return attempt;
  }

  send(to: string, body: unknown): void {
    if (!this.connected || !this.ws) {
      throw new Error("Relay is not connected");
    }
    this.ws.send(JSON.stringify({ to, body }));
  }

  trySend(to: string, body: unknown): boolean {
    try {
      this.send(to, body);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    const ws = this.ws;
    const cancel = this.cancelPending;
    this.ws = null;
    this.pending = null;
    this.cancelPending = null;
    // Reject the in-flight attempt first; the socket's own close below
    // then arrives on a stale socket and stays silent (unless 4401), so
    // the next connect() opens a fresh socket undisturbed.
    cancel?.();
    ws?.close();
  }
}
