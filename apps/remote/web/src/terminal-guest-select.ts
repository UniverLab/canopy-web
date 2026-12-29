// SPDX-License-Identifier: Apache-2.0
// The guest's drag selection for a fine pointer, split out of terminal.ts
// to keep that file within its size limit. A press arms the anchor cell and
// passes through; once the pointer leaves the cell the moves stop here and
// select through xterm instead, so dragging selects text even while the
// program receives the mouse. A press that never leaves its cell is an
// untouched click, and the wheel is never stopped, so both still reach the
// program. Ctrl+C or Cmd+C with a selection copies it and sends nothing;
// without one it goes through as today.

import { copyText, selectionToText } from "./term-copy.js";
import type { TerminalHandle } from "./terminal-handle.js";

interface Cell {
  col: number;
  row: number;
}

/** The grid as the view stands now: the host's columns and rows, and the
 * measured row height and scale of the rendered screen. */
export interface GuestGrid {
  cols: number;
  rows: number;
  rowHeight: number;
  scale: number;
}

export interface GuestSelectDeps {
  host: () => HTMLElement | null;
  handle: () => TerminalHandle | null;
  grid: () => GuestGrid;
}

export class GuestSelect {
  private on = false;
  private anchor: Cell | null = null;
  private selecting = false;
  private cleanup: (() => void) | null = null;

  constructor(private readonly deps: GuestSelectDeps) {}

  /** Turns the drag selection on or off; off releases every listener. */
  set(on: boolean): void {
    this.on = on;
    if (!on) {
      this.release();
      return;
    }
    this.bind();
  }

  /** Binds the listeners once the host and the handle exist. */
  bind(): void {
    if (this.cleanup !== null || !this.on) {
      return;
    }
    const host = this.deps.host();
    if (!host || !this.deps.handle()) {
      // Not open yet: the view binds again once the handle exists.
      return;
    }
    const onKeydown = (ev: KeyboardEvent): void => this.onKeydown(ev);
    const onMousedown = (ev: MouseEvent): void => this.onMousedown(ev);
    const onMousemove = (ev: MouseEvent): void => this.onMousemove(ev);
    const onMouseup = (): void => {
      this.anchor = null;
      this.selecting = false;
    };
    host.addEventListener("keydown", onKeydown, { capture: true });
    host.addEventListener("mousedown", onMousedown, { capture: true });
    // The drag may leave the screen: the moves and the release are caught
    // on the document, above every listener xterm holds on its own nodes.
    document.addEventListener("mousemove", onMousemove, { capture: true });
    document.addEventListener("mouseup", onMouseup, { capture: true });
    this.cleanup = () => {
      host.removeEventListener("keydown", onKeydown, { capture: true });
      host.removeEventListener("mousedown", onMousedown, { capture: true });
      document.removeEventListener("mousemove", onMousemove, { capture: true });
      document.removeEventListener("mouseup", onMouseup, { capture: true });
    };
  }

  /** The terminal is disposed: off for good, no listener left behind. */
  dispose(): void {
    this.release();
    this.on = false;
  }

  private release(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.anchor = null;
    this.selecting = false;
  }

  private onKeydown(ev: KeyboardEvent): void {
    if (ev.defaultPrevented || ev.type !== "keydown") {
      return;
    }
    const copyChord =
      (ev.key === "c" || ev.key === "C") && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey;
    if (!copyChord) {
      return;
    }
    const selection = this.deps.handle()?.getSelection() ?? "";
    if (selection === "") {
      // No selection: the interrupt goes through as today.
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    void copyText(selectionToText(selection));
  }

  private onMousedown(ev: MouseEvent): void {
    if (ev.button !== 0) {
      return;
    }
    const target = ev.target;
    if (!(target instanceof Element) || target.closest(".xterm-screen") === null) {
      return;
    }
    // Armed, never stopped: the press itself still reaches the program, so a
    // click without a drag behaves exactly as before.
    this.anchor = this.cellAt(ev.clientX, ev.clientY);
    this.selecting = false;
  }

  private onMousemove(ev: MouseEvent): void {
    const anchor = this.anchor;
    if (!anchor || !(ev.buttons & 1)) {
      return;
    }
    const cell = this.cellAt(ev.clientX, ev.clientY);
    if (!cell) {
      return;
    }
    if (!this.selecting) {
      if (cell.col === anchor.col && cell.row === anchor.row) {
        return;
      }
      this.selecting = true;
    }
    // The program gets no drag: from the first selecting move on, the moves
    // stop here and select through xterm instead.
    ev.stopPropagation();
    if (typeof ev.preventDefault === "function") {
      ev.preventDefault();
    }
    this.selectRange(anchor, cell);
  }

  // The pointer's cell: the column off the screen's box (scrollback never
  // widens it), the row off the viewport's box plus xterm's scroll offset
  // (a select call wants buffer rows). Null while unmeasurable or outside
  // the viewport — the drag is ignored.
  private cellAt(clientX: number, clientY: number): Cell | null {
    const host = this.deps.host();
    const grid = this.deps.grid();
    const screen = host?.querySelector<HTMLElement>(".xterm-screen");
    if (!host || !screen || grid.cols <= 0 || grid.rows <= 0) {
      return null;
    }
    const box = host.querySelector<HTMLElement>(".xterm-viewport") ?? screen;
    const rect = box.getBoundingClientRect();
    const screenRect = screen.getBoundingClientRect();
    const cellW = screenRect.width > 0 ? screenRect.width / grid.cols : 0;
    const cellH = grid.rowHeight > 0 && grid.scale > 0 ? grid.rowHeight * grid.scale : 0;
    if (!(cellW > 0) || !(cellH > 0)) {
      return null;
    }
    const col = Math.floor((clientX - screenRect.left) / cellW);
    if (col < 0 || col >= grid.cols) {
      return null;
    }
    const viewRow = Math.floor((clientY - rect.top) / cellH);
    if (viewRow < 0 || viewRow >= grid.rows) {
      return null;
    }
    return { col, row: viewRow + (this.deps.handle()?.selectionBaseRow?.() ?? 0) };
  }

  // The anchor-to-pointer range through xterm: one row selects exactly it,
  // several rows select them whole (the copy still trims and joins them).
  private selectRange(anchor: Cell, cell: Cell): void {
    const handle = this.deps.handle();
    if (!handle) {
      return;
    }
    if (anchor.row === cell.row) {
      const start = Math.min(anchor.col, cell.col);
      const length = Math.abs(cell.col - anchor.col);
      if (length <= 0) {
        return;
      }
      handle.select?.(start, anchor.row, length);
      return;
    }
    const top = Math.min(anchor.row, cell.row);
    const bottom = Math.max(anchor.row, cell.row);
    handle.selectLines?.(top, bottom);
  }
}
