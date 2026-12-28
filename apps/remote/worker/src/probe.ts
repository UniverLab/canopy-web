// SPDX-License-Identifier: Apache-2.0
/**
 * The public WebSocket probe: a monitor holds the socket open for thirty
 * seconds to prove a WebSocket stays up on paths where plain HTTP answers
 * normally. No cookie, token or Origin is read, no room or Durable Object
 * is touched, and nothing is logged: the socket just ticks and closes.
 */
import { applySecurityHeaders } from "./protocol.js";
import { upgradeResponse } from "./room-frames.js";
import type { RoomSocket } from "./room.js";

/** A probe socket: the room socket plus the close/error events the timers hang on. */
interface ProbeSocket extends RoomSocket {
  addEventListener(type: "close" | "error", listener: () => void): void;
}

/** A freshly split pair: index 0 is the client side. */
interface ProbePair {
  0: ProbeSocket;
  1: ProbeSocket;
}

/** The runtime's pair constructor, declared narrowly for this module. */
declare const WebSocketPair: new () => ProbePair;

/** A JSON reply with the relay's security headers. */
function json(body: unknown, status: number): Response {
  const headers = applySecurityHeaders(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Accept a probe socket and tick it: `{"t":"tick","n":k}` at 5, 10, 15,
 * 20, 25 and 30 seconds after the accept, then close 1000 `done`. Frames
 * the client sends are ignored; a client close ends the timers.
 */
export function handleProbeWs(req: Request): Response {
  if (req.headers.get("Upgrade") !== "websocket") {
    return json({ error: "upgrade_required" }, 426);
  }
  const pair = new WebSocketPair();
  const server = pair[1];
  server.accept();
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const cleanup = (): void => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.length = 0;
  };
  for (let n = 1; n <= 6; n += 1) {
    timers.push(
      setTimeout(() => {
        try {
          server.send(JSON.stringify({ t: "tick", n }));
        } catch {
          // The client went away; the close listener clears the rest.
        }
        if (n === 6) {
          try {
            server.close(1000, "done");
          } catch {
            // Already closed by the client.
          }
        }
      }, 5000 * n),
    );
  }
  server.addEventListener("close", cleanup);
  server.addEventListener("error", cleanup);
  return upgradeResponse(pair[0]);
}
