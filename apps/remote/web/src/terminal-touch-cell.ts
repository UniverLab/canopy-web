// SPDX-License-Identifier: Apache-2.0
// The phone's touch→cell correction. On the phone .term-host carries
// transform:scale(s), while xterm converts a pointer to a cell with its
// natural, unscaled cell size — so every column and row reads high by 1/s.
// Patching the client point back into the host's unscaled space before
// xterm sees it lands exactly the cell under the finger, at any scale.
//
// Synthetic events are already in the author's own space (the alternate
// buffer's touch scroll pre-corrects before dispatching), so only trusted,
// user-driven events are patched. The patch shadows the prototype getters
// on the event instance; the event keeps flowing, so the pane click still
// opens the keyboard.

/** A point in client (CSS px) space. */
export interface ClientPoint {
  x: number;
  y: number;
}

// Maps a scaled client point back into the scope's unscaled space, measured
// against the same box xterm maps against (transform-origin: top left, so
// unscaled = left + (client - left) / scale). The identity unless scale is
// finite and not 1 (desktop has no transform), so scale 1 never reads the
// box. Before xterm opens the screen is absent and no listener maps yet,
// so falling back to the scope is harmless.
export function unscalePointer(x: number, y: number, scope: Element, scale: number): ClientPoint {
  if (!(scale > 0) || scale === Infinity || scale === 1) {
    return { x, y };
  }
  const box = (scope.querySelector(".xterm-screen") ?? scope).getBoundingClientRect();
  return { x: box.left + (x - box.left) / scale, y: box.top + (y - box.top) / scale };
}

// Watches one fitted terminal and patches the pointer position at a single
// point: a capture listener on the fit runs before xterm's own listeners.
// The four types are xterm's mouse-report events, always MouseEvents. A
// scale of 1 (or absent) passes everything through; the fit's removal drops
// the listeners, so there is nothing to dispose.
export function bindPointerCorrection(fit: HTMLElement): void {
  const onPointer = (ev: Event): void => {
    // Other synthetic events are already in the author's own space: only
    // trusted user events need correcting.
    if (!ev.isTrusted) {
      return;
    }
    // xterm maps against this same box, so unscaling against it inverts
    // the error exactly. Scale 1 and degenerate scales resolve to
    // unscalePointer's identity, patched back unchanged, so the desktop
    // passes through untouched.
    const mouse = ev as MouseEvent;
    const point = unscalePointer(mouse.clientX, mouse.clientY, fit, Number(fit.dataset.scale));
    Object.defineProperties(mouse, { clientX: { value: point.x }, clientY: { value: point.y } });
  };
  for (const type of ["mousedown", "mouseup", "mousemove", "wheel"]) {
    fit.addEventListener(type, onPointer, true);
  }
}
