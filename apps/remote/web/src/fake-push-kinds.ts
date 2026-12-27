// SPDX-License-Identifier: Apache-2.0
// Test-only push frames of the fake host: the VAPID key and the
// subscribe/unsubscribe oks of the browser's push row, and the per-kind
// preferences (`push_prefs`, `push_prefs_set`). Split out of fake-host.ts
// to keep the fake entry a readable size; the preferences live in memory
// for one fake session and start with every kind on.

import { PREF_KINDS } from "./push-protocol.js";
import type { PushPrefs } from "./push-protocol.js";

// The fake host's VAPID application server key: a fixed 65-byte uncompressed
// P-256 point, base64url without padding, like the real host answers.
const PUSH_TEST_KEY =
  "BGoXUi3xsUjsTytqLBDm4VoMS30LG5UXb62UwIk7fe-Rn7BKaP_Y1zuq8IRUT1ogSYxl638povo27DWGIq4BZwc";

/** The frame shape the fake host's send parses: `t`, a req, and any kinds. */
export interface FakePushFrame {
  t: string;
  req?: string;
  kinds?: unknown;
}

function allKindsOn(): PushPrefs {
  return { graph_approval: true, graph_blocked: true, graph_failed: true, graph_completed: true, file_received: true, agent_message: true };
}

/** The `kinds` object of a push_prefs_set: every value a boolean, known keys only. */
function parseSetKinds(value: unknown): Partial<PushPrefs> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const entries = Object.entries(value);
  const known = entries.every(([key, on]) => (PREF_KINDS as readonly string[]).includes(key) && typeof on === "boolean");
  return known && entries.length > 0 ? (Object.fromEntries(entries) as Partial<PushPrefs>) : null;
}

/** The fake host's push frames: answers each one the way the host does. */
export function createFakePush(deliver: (frame: unknown) => void): { handle: (frame: FakePushFrame) => boolean } {
  const prefs = allKindsOn();
  const answer = (req: string): void => deliver({ t: "push_prefs", req, kinds: { ...prefs } });
  return {
    handle(frame: FakePushFrame): boolean {
      const req = frame.req;
      if (typeof req !== "string") {
        return false;
      }
      if (frame.t === "push_key") {
        deliver({ t: "push_key", req, key: PUSH_TEST_KEY });
      } else if (frame.t === "push_subscribe" || frame.t === "push_unsubscribe") {
        deliver({ t: "ok", req });
      } else if (frame.t === "push_prefs") {
        answer(req);
      } else if (frame.t === "push_prefs_set") {
        const changed = parseSetKinds(frame.kinds);
        if (changed === null) {
          deliver({ t: "error", req, code: "bad_request", message: "kinds needs boolean values" });
        } else {
          Object.assign(prefs, changed);
          answer(req);
        }
      } else {
        return false;
      }
      return true;
    },
  };
}
