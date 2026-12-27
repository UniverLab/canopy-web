// SPDX-License-Identifier: Apache-2.0
// The per-kind switches under the Notifications row: one real switch
// (role="switch") per kind, named by its label, with On or Off as text
// beside a thumb, so no state rests on colour alone. A failed load offers a
// retry; a failed save leaves its note under the switches.

import "./push.css";
import { PREF_KINDS, PUSH_KIND_LABELS } from "./push-protocol.js";
import type { PrefKind } from "./push-protocol.js";
import type { KindsModel } from "./push-kinds.js";
import { esc } from "./sheet.js";

export { PUSH_KIND_LABELS };

/** The line under the switches: turning a kind off hides nothing in the list. */
export const PUSH_KINDS_ABOUT = "Kinds you turn off still appear in the notification list.";

function switchHtml(kind: PrefKind, { kinds, saving }: KindsModel): string {
  const label = PUSH_KIND_LABELS[kind];
  // While the choices are unknown the switch has no checked state at all, so
  // assistive tech does not read it as "off" and the thumb sits centred.
  const checked = kinds === null ? "" : ` aria-checked="${kinds[kind] === true}"`;
  const state = kinds === null ? "Loading…" : kinds[kind] === true ? "On" : "Off";
  const lock = kinds === null || saving ? " disabled" : "";
  return `<button type="button" role="switch" data-kind="${kind}"${checked} aria-label="${label}"${lock}>${label}<em>${state}</em><i></i></button>`;
}

// The switches the host's list carries: all of them while the list is
// still loading, then only the kinds its answer names.
function shownKinds({ kinds }: KindsModel): PrefKind[] {
  return kinds === null ? PREF_KINDS : PREF_KINDS.filter((kind) => typeof kinds[kind] === "boolean");
}

/** The switches' markup for the shown host's model. */
export function renderPushKinds(model: KindsModel): string {
  const body =
    model.status === "failed"
      ? `<p>Could not load your choices. These switches need Canopy 3.4 on this computer.</p><button type="button" id="push-kinds-retry">Try again</button>`
      : shownKinds(model).map((kind) => switchHtml(kind, model)).join("") +
        `<p role="status">${esc(model.note ?? "")}</p><p>${PUSH_KINDS_ABOUT}</p>`;
  return `<div class="pk">${body}</div>`;
}

export interface PushKindsWiring {
  onSet: (kind: PrefKind, on: boolean) => void;
  onRetry: () => void;
}

/** Wire the switches and the retry; a switch moves to the opposite of its state. */
export function wirePushKinds(root: HTMLElement, wiring: PushKindsWiring): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('[role="switch"]')) {
    button.addEventListener("click", () =>
      wiring.onSet(button.dataset.kind as PrefKind, button.getAttribute("aria-checked") !== "true"),
    );
  }
  root.querySelector("#push-kinds-retry")?.addEventListener("click", () => wiring.onRetry());
}
