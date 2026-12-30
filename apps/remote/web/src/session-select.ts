// SPDX-License-Identifier: Apache-2.0
// The shared session-view click behaviour and the owner's fine-pointer
// drag selection. A tap on a control is not typing: it drops an idle
// phone focus so the keyboard stays closed, and a fine pointer takes the
// keyboard focus back unless the tap opened a sheet. The owner's drag
// selection is the guest's GuestSelect (terminal-guest-select.ts):
// dragging selects text even while the program receives the mouse, a
// click and the wheel still reach it, and Ctrl/Cmd+C copies a selection
// instead of sending it. Split out of session-route.ts to keep that file
// within its size limit.

import { dropIdleFocus } from "./phone-keyboard.js";
import { pointerIsFine } from "./terminal-prefs.js";
import type { TerminalView } from "./terminal.js";

/** The slice of the open terminal the click behaviour drives. */
export type FocusableTerminal = Pick<TerminalView, "blur" | "focus"> &
  Partial<Pick<TerminalView, "fitted" | "ready">>;

export interface ControlFocusOptions {
  /**
   * Extra controls that behave like the terminal row (the chrome around
   * it): the owner's session chrome, the guest's session bar.
   */
  extraSelector?: string;
  /** More overlays a tap may have opened besides a sheet. */
  overlayOpen?: () => boolean;
}

/**
 * One delegated click listener over the session view: control taps drop
 * an idle phone focus, and on a fine pointer the terminal takes the
 * focus back unless the tap opened an overlay. The button's own listener
 * runs first in bubble order, so an overlay it mounts is already in the
 * DOM when this fires. Returns the dispose.
 */
export function wireControlFocus(
  root: HTMLElement,
  terminalView: () => FocusableTerminal | null,
  options?: ControlFocusOptions,
): () => void {
  // The computer layout re-parents the controls into the topbar tools:
  // they behave like the bottom row they came from.
  const selector = `.term-controls button, .desktop-tools button, #term-latest, #term-copy-float${options?.extraSelector === undefined ? "" : `, ${options.extraSelector}`}`;
  const onControlClick = (ev: Event): void => {
    const target = ev.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest(selector) === null) {
      return;
    }
    const view = terminalView();
    if (!view) {
      return;
    }
    dropIdleFocus(view);
    if (!pointerIsFine()) {
      return;
    }
    // Sheets mount on the shell root, which can sit above this view's
    // root (the owner's embedded session host): ask the document, as the
    // terminal-ready focus does.
    if (root.querySelector(".sheet-overlay") !== null || root.ownerDocument.querySelector(".sheet-overlay") !== null) {
      return;
    }
    if (options?.overlayOpen?.() === true) {
      return;
    }
    // The terminal can still be behind the font gate when the first
    // control is tapped (the fake-host text arrives before xterm opens):
    // focus once it opens instead of dropping the tap.
    if (view.fitted === false && typeof view.ready === "function") {
      const pending = view as Pick<TerminalView, "focus"> & { ready: () => Promise<void> };
      void pending.ready().then(() => {
        if (terminalView() !== pending) {
          return;
        }
        if (root.querySelector(".sheet-overlay") !== null || root.ownerDocument.querySelector(".sheet-overlay") !== null) {
          return;
        }
        if (options?.overlayOpen?.() === true) {
          return;
        }
        pending.focus();
      });
      return;
    }
    view.focus();
  };
  root.addEventListener("click", onControlClick);
  return () => root.removeEventListener("click", onControlClick);
}

/**
 * Arm the owner's fine-pointer drag selection on a freshly mounted
 * terminal. A touch device keeps the terminal as it is. Disposal rides
 * the view's own dispose; a remount re-arms through ensureTerminal.
 */
export function armOwnerSelect(view: TerminalView): void {
  if (pointerIsFine()) {
    view.setGuestSelect(true);
  }
}
