// SPDX-License-Identifier: Apache-2.0
// The computer layout's right panel: Files, Graphs or Web beside the
// terminal in a 1280 px or wider window, covering it below that. Opening
// one replaces the other; its button closes it. Owner only — a guest
// never sees the shelf, the graphs list or the tunnel beside the terminal.

import { icon } from "./icons-dom.js";

export type SidePanelKind = "files" | "graphs" | "web";

export interface SidePanelCallbacks {
  /** The panel opened for kind: paint kind's content into slot. */
  onOpen: (kind: SidePanelKind, slot: HTMLElement) => void;
  /** The panel closed: the opener takes the focus back. */
  onClose?: () => void;
}

export class SidePanel {
  private aside: HTMLElement | null = null;
  private slot: HTMLElement | null = null;
  private openKind: SidePanelKind | null = null;
  private opener: HTMLElement | null = null;

  constructor(private readonly callbacks: SidePanelCallbacks) {}

  /** The kind showing now, or null while closed. */
  get pane(): SidePanelKind | null {
    return this.openKind;
  }

  mount(host: HTMLElement): void {
    this.teardown();
    host.innerHTML =
      `<aside class="side-panel" id="side-panel" hidden>` +
      `<div class="side-panel-bar">` +
      `<span class="side-panel-title" id="side-panel-title"></span>` +
      `<button type="button" id="side-panel-close" aria-label="Close panel">${icon("chevronRight")}</button>` +
      `</div>` +
      `<div class="side-panel-body" id="side-panel-body"></div>` +
      `</aside>`;
    this.aside = host.querySelector<HTMLElement>("#side-panel");
    this.slot = host.querySelector<HTMLElement>("#side-panel-body");
    this.aside?.querySelector("#side-panel-close")?.addEventListener("click", () => this.close());
  }

  /** Open kind (replacing the other), or close when kind is already open. */
  toggle(kind: SidePanelKind, opener?: HTMLElement | null): void {
    if (this.openKind === kind) {
      this.close();
      return;
    }
    this.open(kind, opener);
  }

  open(kind: SidePanelKind, opener?: HTMLElement | null): void {
    if (!this.aside || !this.slot) {
      return;
    }
    if (opener !== undefined) {
      this.opener = opener ?? null;
    }
    // A new kind paints into an empty slot: Graphs must never show under
    // Files, nor Files under Graphs. Clearing here is the single choke
    // point every kind passes through, before its own onOpen paints.
    if (this.openKind !== kind) {
      this.slot.replaceChildren();
    }
    this.openKind = kind;
    this.aside.hidden = false;
    const title = this.aside.querySelector("#side-panel-title");
    if (title) {
      title.textContent = kind === "files" ? "Files" : kind === "graphs" ? "Graphs" : "Web";
    }
    this.callbacks.onOpen(kind, this.slot);
    this.aside.querySelector<HTMLElement>("#side-panel-close")?.focus();
  }

  close(opener?: HTMLElement | null): void {
    if (this.openKind === null) {
      return;
    }
    if (opener !== undefined) {
      this.opener = opener ?? null;
    }
    this.openKind = null;
    if (this.aside) {
      this.aside.hidden = true;
    }
    if (this.slot) {
      this.slot.replaceChildren();
    }
    this.callbacks.onClose?.();
    this.opener?.focus?.();
    this.opener = null;
  }

  teardown(): void {
    this.aside = null;
    this.slot = null;
    this.openKind = null;
    this.opener = null;
  }
}
