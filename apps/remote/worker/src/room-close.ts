// SPDX-License-Identifier: Apache-2.0
/**
 * Close-code echoing and close logging for the relay room. This lives apart
 * from `room.ts` because that module is at its line cap: every socket close
 * goes through here, so a close never throws out of the handler and every
 * close leaves one log line.
 */

/**
 * The close code to echo back to a closing socket. Codes 1005 (no code was
 * sent), 1006 (the connection dropped without a handshake) and 1015 (a TLS
 * failure) cannot be sent, so echoing one throws in the runtime; anything
 * outside 1000-4999, or not an integer, is not a real close code either.
 * Returns `undefined` for all of those, meaning close without a code.
 */
export function closeCodeToEcho(code: number | undefined): number | undefined {
  if (code === undefined || !Number.isInteger(code) || code < 1000 || code > 4999) {
    return undefined;
  }
  if (code === 1005 || code === 1006 || code === 1015) {
    return undefined;
  }
  return code;
}

/** The fields of one `socket_close` log line. */
export interface CloseLogFields {
  /** The attachment's role, or `"unknown"` when the socket has none. */
  role: string;
  /** The received close code, or `null` when the runtime sent none. */
  code: number | null;
  /** The runtime's `wasClean` flag, `false` for errors, `null` when absent. */
  clean: boolean | null;
  /** Whole seconds from accept to close, or `null` without an accept time. */
  seconds: number | null;
  /** Whether the runtime reported a close or an error. */
  via: "close" | "error";
}

/**
 * The single log line every socket close leaves: the JSON text of exactly
 * these fields, in this order. Nothing identifying — no login, uid, host
 * id, label, IP, reason or message content — ever lands in the line.
 */
export function formatCloseLog(fields: CloseLogFields): string {
  return JSON.stringify({
    event: "socket_close",
    role: fields.role,
    code: fields.code,
    clean: fields.clean,
    seconds: fields.seconds,
    via: fields.via,
  });
}

/**
 * Echo a closing socket's code when it can be sent, then log how the socket
 * closed. Never throws: an unsendable code makes the runtime's `close`
 * throw, and the caller's gone-notices run after this returns regardless.
 * The reason travels only beside an echoed code.
 */
export function echoCloseAndLog(
  socket: { close(code?: number, reason?: string): void },
  attachment: { role?: string; opened_at?: number } | null,
  code: number | undefined,
  reason: string | undefined,
  clean: boolean | null,
  via: "close" | "error",
): void {
  const echo = closeCodeToEcho(code);
  try {
    if (echo === undefined) {
      socket.close();
    } else {
      socket.close(echo, reason);
    }
  } catch {
    // 1005, 1006 and 1015 cannot be sent, so the runtime throws: the log
    // line below and the caller's gone-notices still run.
  }
  console.warn(
    formatCloseLog({
      role: attachment?.role ?? "unknown",
      code: code ?? null,
      clean,
      seconds: attachment?.opened_at === undefined ? null : Math.floor((Date.now() - attachment.opened_at) / 1000),
      via,
    }),
  );
}
