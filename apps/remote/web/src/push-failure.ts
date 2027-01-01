// SPDX-License-Identifier: Apache-2.0
// Why a push registration failed, in the words the settings view shows.
// A Brave registration that fails with a push service error needs its own
// privacy setting; anything the host or the browser already worded stays
// as it is; every other failure names what failed and what to do next,
// never a bare error code.
import {
  ACTIVATION_FAILED_MESSAGE,
  CLOSED_MESSAGE,
  REPLY_TIMEOUT_MESSAGE,
} from "./push-wait.js";

/** True while the browser reports itself as Brave. */
export function isBraveBrowser(): boolean {
  try {
    const nav = globalThis.navigator as Navigator & { brave?: unknown };
    return Boolean(nav?.brave);
  } catch {
    return false;
  }
}

const PUSH_SERVICE_ERROR = /push service error/i;
const ALREADY_GUIDED =
  /notifications are blocked for this site\. allow them in the browser's site settings, then try again\.|permission prompt was dismissed\. tap again to allow notifications\.|could not register for push notifications \([\s\S]+\)\. check browser notification settings and try again\.|brave:\/\/settings\/privacy[\s\S]*use google services for push messaging[\s\S]*restart the browser/i;

/**
 * Failures that already name what failed and what to do next: the
 * activation, reply and channel-close-wording the controller raises. They
 * pass through untouched, so the row keeps the controller's own wording.
 */
const COMPLETE_RETRY_GUIDANCE: ReadonlySet<string> = new Set([
  ACTIVATION_FAILED_MESSAGE,
  REPLY_TIMEOUT_MESSAGE,
  CLOSED_MESSAGE,
]);

/** The Brave privacy fix: where to go, what to turn on, and the restart. */
export function bravePushGuidance(): string {
  return (
    "Push registration failed with a push service error in Brave. " +
    "Open brave://settings/privacy, turn on " +
    "\u201CUse Google services for push messaging\u201D " +
    "and restart the browser, then try again."
  );
}

/**
 * The note the notifications row shows for a registration failure. A
 * Brave push service error names the privacy setting and the restart;
 * a message that already says what to do stays untouched; anything else
 * names the failure and the next step.
 */
export function formatPushRegistrationError(raw: string): string {
  if (isBraveBrowser() && PUSH_SERVICE_ERROR.test(raw)) {
    return bravePushGuidance();
  }
  if (COMPLETE_RETRY_GUIDANCE.has(raw)) {
    return raw;
  }
  if (ALREADY_GUIDED.test(raw)) {
    return raw;
  }
  return (
    `Could not register for push notifications (${raw}). ` +
    "Check browser notification settings and try again."
  );
}
