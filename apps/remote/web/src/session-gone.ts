// SPDX-License-Identifier: Apache-2.0
// The note a tap on a message from a gone session leaves: the Remote opens
// the sessions home and says so once. Armed when the home is opened for a
// session that is no longer listed, read by the next paint of the home.

export const SESSION_GONE_MESSAGE = "That session is gone.";

let armed = false;

/** Arms the note: the next paint of the sessions home shows it. */
export function armSessionGoneNote(): void {
  armed = true;
}

/** The note's markup once after an arm, then nothing. */
export function takeSessionGoneNote(): string {
  if (!armed) {
    return "";
  }
  armed = false;
  return `<p class="notif-gone" role="status">${SESSION_GONE_MESSAGE}</p>`;
}
