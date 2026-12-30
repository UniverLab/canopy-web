// SPDX-License-Identifier: Apache-2.0
// Enter with Shift or Ctrl on a physical keyboard starts a new line. A
// browser terminal sends the same CR for Enter with and without them, so
// the program would submit instead; the session gets ESC CR, the bytes
// canopy's own terminal and the key bar's latched Enter send.
const NEWLINE = "\x1b\r";

interface EnterKey {
  type: string;
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  preventDefault?: () => void;
}

/** False when the key was handled here and xterm must not process it. */
export function handleNewlineKeydown(ev: EnterKey, send: (data: string) => void): boolean {
  const modified = (ev.shiftKey || ev.ctrlKey) && !ev.altKey && !ev.metaKey;
  if (ev.type !== "keydown" || ev.key !== "Enter" || !modified || ev.isComposing) {
    return true;
  }
  // Without this the browser still fires the keypress and a CR follows.
  ev.preventDefault?.();
  send(NEWLINE);
  return false;
}
