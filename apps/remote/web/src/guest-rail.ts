// SPDX-License-Identifier: Apache-2.0
// The guest session view's computer-layout rail: the sessions shared with
// the guest beside the open one, collapsed while one or none is shared
// until the guest chooses otherwise. The mode follows the window; below
// the breakpoint the mounted rail flattens back into the phone flow
// through the same media query the styles use.

import type { SessionItem } from "./protocol.js";
import { renderRail } from "./session-rail.js";
import {
  guestRailChoiceStored,
  isDesktopLayout,
  readGuestRailCollapsed,
  writeGuestRailCollapsed,
} from "./terminal-prefs.js";

export interface GuestRailDeps {
  root: HTMLElement;
  sessions: () => SessionItem[];
  openId: () => string;
  /** True while the session view is the painted route. */
  onSession: () => boolean;
  onOpen: (id: string) => void;
  onHome: () => void;
}

export class GuestRail {
  private desktopMode = false;
  private query: MediaQueryList | null = null;

  constructor(private readonly deps: GuestRailDeps) {
    try {
      this.query =
        typeof globalThis.matchMedia === "function"
          ? globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)")
          : null;
      this.query?.addEventListener?.("change", this.onChange);
    } catch {
      this.query = null;
    }
  }

  /** True while the computer layout is up: store pushes may paint the rail. */
  get wide(): boolean {
    return this.desktopMode;
  }

  /** The session view painted: snap the mode and shape the rail. */
  sync(): void {
    this.desktopMode = isDesktopLayout();
    this.mount();
  }

  /** New rows land in the rail in place: the terminal never remounts. */
  paint(): void {
    if (!this.desktopMode || !this.deps.onSession()) {
      return;
    }
    const main = this.deps.root.querySelector<HTMLElement>("main.session-view");
    const railHost = main?.querySelector<HTMLElement>(":scope > .rail");
    if (!main || !railHost) {
      return;
    }
    const items = this.deps.sessions();
    const collapsed = guestRailChoiceStored() ? readGuestRailCollapsed() : items.length <= 1;
    main.classList.toggle("rail-collapsed", collapsed);
    renderRail(railHost, items, this.deps.openId(), {
      collapsed,
      guest: true,
      onOpen: (id) => {
        if (id !== this.deps.openId()) {
          this.deps.onOpen(id);
        }
      },
      onHome: () => this.deps.onHome(),
      onToggle: (next) => {
        writeGuestRailCollapsed(next);
        this.paint();
      },
    });
  }

  private readonly onChange = (): void => {
    const next = this.query?.matches ?? isDesktopLayout();
    if (next === this.desktopMode) {
      return;
    }
    this.desktopMode = next;
    if (next) {
      this.mount();
    }
  };

  // Shape the guest session view for the computer layout: the rail spans
  // the left column, the bar and a body column share the right one.
  private mount(): void {
    if (!this.desktopMode) {
      return;
    }
    const main = this.deps.root.querySelector<HTMLElement>("main.session-view");
    if (!main || !this.deps.onSession()) {
      return;
    }
    if (main.querySelector(":scope > .rail")) {
      this.paint();
      return;
    }
    const rail = document.createElement("aside");
    rail.className = "rail";
    main.prepend(rail);
    const body = document.createElement("div");
    body.className = "desktop-body";
    const bar = main.querySelector(".session-bar");
    for (const selector of [".term-stage", ".term-controls", ".keybar"]) {
      const el = main.querySelector(selector);
      if (el) {
        body.append(el);
      }
    }
    if (bar) {
      bar.after(body);
    } else {
      main.append(body);
    }
    this.paint();
  }
}
