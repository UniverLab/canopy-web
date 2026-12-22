// SPDX-License-Identifier: Apache-2.0
// Guest mode (?screen=guest) for the fake host behind fake.html: wires
// the real guest views, store, controller and router, and checks dotted
// invites the way mountGuest does (bare door asks for a new invite).

import { createGuestSession } from "./guest.js";
import { INVITE_REFUSED_MESSAGE, NEW_INVITE_MESSAGE, parseInvite } from "./guest-invite.js";
import { buildList, newReqId } from "./protocol.js";

export interface FakeGuestDeps {
  root: HTMLElement;
  inviteMode: string | null;
  send: (data: string) => boolean;
  setDeliverInto: (fn: (raw: string) => void) => void;
  pushOut: (text: string) => void;
  pushOutSplit: (text: string, cut: number) => void;
  sent: () => unknown[];
  clearSent: () => void;
  failNextPrompt: (code: string, message: string) => void;
  graphTick: () => void;
  resizeFromElsewhere: (cols: number, rows: number, id?: string) => void;
  pushMetrics: (patch?: Record<string, unknown>) => void;
}

const textOf = (chunks: Uint8Array[]): string => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(joined);
};

export function mountFakeGuest(deps: FakeGuestDeps): void {
  const guestOutput: Uint8Array[] = [];
  const invites: string[] = [];
  let refuseNext = deps.inviteMode === "refuse";
  const admit = (): void => {
    session.view.setConnectionState("connected");
    session.view.showList();
    deps.send(buildList(newReqId()));
  };
  const session = createGuestSession(deps.root, {
    login: "guest-user",
    send: deps.send,
    onRetry: () => {},
    onSignOut: () => {},
    onForgetDevice: () => {},
    onInviteSubmit: (code) => {
      const parsed = parseInvite(code);
      if (parsed === null || parsed.secret === null) {
        session.view.showInvite(NEW_INVITE_MESSAGE, "");
        return;
      }
      invites.push(code);
      if (refuseNext) {
        refuseNext = false;
        session.view.setConnectionState("failed: invite not accepted");
        session.view.showInvite(INVITE_REFUSED_MESSAGE, code);
        return;
      }
      admit();
    },
    onTerminalBytes: (bytes) => {
      guestOutput.push(bytes);
    },
    onTerminalClear: () => {
      guestOutput.length = 0;
    },
  });
  deps.setDeliverInto((raw: string) => session.push(raw));
  if (deps.inviteMode === null) {
    admit();
  } else {
    session.view.setConnectionState("connecting");
    session.view.showInvite(null, "");
  }
  window.__fake = {
    sent: deps.sent,
    clearSent: deps.clearSent,
    terminalText: () => textOf(guestOutput),
    pushOut: deps.pushOut,
    pushOutSplit: deps.pushOutSplit,
    failNextPrompt: deps.failNextPrompt,
    notify: () => {},
    // A refusal naming the live session turns the guest watch-only; the
    // owner fake delivers these through notifyBad, so the guest fake
    // pushes them straight into the guest's channel the same way.
    notifyBad: (payload) => {
      session.push(JSON.stringify(payload));
    },
    graphTick: deps.graphTick,
    resizeFromElsewhere: deps.resizeFromElsewhere,
    pushMetrics: deps.pushMetrics,
    guestOpen: (id: string) => session.open(id),
    guestInvites: () => [...invites],
  };
}
