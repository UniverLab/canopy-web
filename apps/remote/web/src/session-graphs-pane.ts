// SPDX-License-Identifier: Apache-2.0
// The session view's two panes: the terminal session and the graphs list
// of the same host, switched by swipe, edge handle or tab — never a page
// load. Only the visible session pane stays attached; the onboarding
// overlay teaches the gesture once and never shows again.

import { attachSwipe, isOnboarded, setOnboarded } from "./swipe-pane.js";

/** Which half of the session view shows: the terminal or the graphs. */
export type SessionPane = "session" | "graphs";

export interface SessionGraphsPaneCallbacks {
  /** The graphs pane needs its rows: ask the host for the list. */
  onGraphsRequest: () => void;
  /** The pane changed: repaint and move the attach with it. */
  onPaneChange: (pane: SessionPane) => void;
  /** The terminal's drag selection: a swipe never steals a selection. */
  hasSelection?: () => boolean;
}

/**
 * The pane switch of the session view. The shell keeps one instance
 * across renders so the current pane survives repaints; mount() paints
 * the layout into the route root and returns the two hosts the shell
 * fills (the session route renders into the session host, the graphs
 * list into the graphs host).
 */
export class SessionGraphsPane {
  private current: SessionPane = "session";
  private previous: SessionPane = "session";
  private disposeSwipe: (() => void) | null = null;
  private onKeyDown: ((event: KeyboardEvent) => void) | null = null;
  private onPopState: (() => void) | null = null;

  constructor(private readonly callbacks: SessionGraphsPaneCallbacks) {}

  /** The pane showing now. */
  get pane(): SessionPane {
    return this.current;
  }

  /** Switch panes; a repeat or an unknown name is a no-op. */
  setPane(pane: SessionPane): void {
    if (pane !== "session" && pane !== "graphs") {
      return;
    }
    if (pane === this.current) {
      return;
    }
    this.previous = this.current;
    this.current = pane;
    this.callbacks.onPaneChange(pane);
  }

  /**
   * Back to the previous pane for Escape and the back button. True when
   * a switch happened, false while already home on the session pane.
   */
  goBack(): boolean {
    if (this.current === "session") {
      return false;
    }
    this.setPane(this.previous === this.current ? "session" : this.previous);
    return true;
  }

  /** Forget the switch state when the session itself closes. */
  reset(): void {
    this.current = "session";
    this.previous = "session";
  }

  /**
   * Paint the pane layout into `root`: a session-view main holding the
   * edge handle, the two tabs and the session and graphs sections, plus
   * the onboarding overlay on its first run. The main stays the
   * fullscreen session view (it keeps the 100dvh the phone suites
   * assert); the route renders its own view inside the session host.
   * Returns the hosts the shell fills after mounting.
   */
  mount(root: HTMLElement): { sessionHost: HTMLElement; graphsHost: HTMLElement } {
    this.teardown();
    const onboarded = isOnboarded();
    root.innerHTML =
      `<main class="session-view" id="swipe-session-view">` +
      `<div class="swipe-chrome">` +
      `<button type="button" id="swipe-edge" aria-label="${this.current === "session" ? "Show graphs" : "Show session"}">` +
      `<span aria-hidden="true">‹›</span></button>` +
      `<div class="pane-tabs" role="tablist" aria-label="Session and graphs">` +
      `<button type="button" role="tab" id="pane-tab-session" aria-selected="${this.current === "session"}">Session</button>` +
      `<button type="button" role="tab" id="pane-tab-graphs" aria-selected="${this.current === "graphs"}">Graphs</button>` +
      `</div></div>` +
      (onboarded
        ? ""
        : `<div class="swipe-onboard" id="swipe-onboard" role="dialog" aria-label="Swipe to graphs">` +
          `<div class="swipe-onboard-card">` +
          `<p class="swipe-onboard-text">Swipe to graphs</p>` +
          `<div class="swipe-hint" aria-hidden="true"><span class="swipe-dot"></span></div>` +
          `<button type="button" id="swipe-skip">Skip</button>` +
          `</div></div>`) +
      `<div class="swipe-panes" data-pane="${this.current}">` +
      `<section class="swipe-pane" id="session-pane" aria-labelledby="session-pane-h"${this.current === "session" ? "" : " hidden"}>` +
      `<h2 class="pane-h" id="session-pane-h" tabindex="-1">Session</h2>` +
      `<div id="session-pane-host"></div></section>` +
      `<section class="swipe-pane" id="graphs-pane" aria-labelledby="graphs-pane-h"${this.current === "graphs" ? "" : " hidden"}>` +
      `<h2 class="pane-h" id="graphs-pane-h" tabindex="-1">Graphs</h2>` +
      `<div id="pane-graphs-list"></div></section>` +
      `</div></main>`;

    const sessionHost = root.querySelector<HTMLElement>("#session-pane-host");
    const graphsHost = root.querySelector<HTMLElement>("#pane-graphs-list");
    if (!sessionHost || !graphsHost) {
      throw new Error("swipe panes failed to mount");
    }

    root.querySelector("#pane-tab-session")?.addEventListener("click", () => this.setPane("session"));
    root.querySelector("#pane-tab-graphs")?.addEventListener("click", () => this.setPane("graphs"));
    root.querySelector("#swipe-edge")?.addEventListener("click", () => {
      this.setPane(this.current === "session" ? "graphs" : "session");
    });
    root.querySelector("#swipe-skip")?.addEventListener("click", () => this.dismissOnboarding(root));

    const panes = root.querySelector<HTMLElement>(".swipe-panes");
    if (panes) {
      const hasSelection = this.callbacks.hasSelection;
      this.disposeSwipe = attachSwipe(
        panes,
        (direction) => {
          this.setPane(direction === "left" ? "graphs" : "session");
          this.dismissOnboarding(root);
        },
        hasSelection ? { hasSelection } : undefined,
      );
    }

    const keyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || this.current === "session") {
        return;
      }
      // A sheet owns its own Escape: the pane never steals it back.
      if (document.querySelector(".sheet-overlay")) {
        return;
      }
      event.preventDefault();
      this.goBack();
    };
    document.addEventListener("keydown", keyDown);
    this.onKeyDown = keyDown;

    const popState = (): void => {
      this.goBack();
    };
    globalThis.addEventListener("popstate", popState);
    this.onPopState = popState;

    this.callbacks.onGraphsRequest();
    return { sessionHost, graphsHost };
  }

  /** Drop the swipe and key listeners before the next mount. */
  teardown(): void {
    this.disposeSwipe?.();
    this.disposeSwipe = null;
    if (this.onKeyDown) {
      document.removeEventListener("keydown", this.onKeyDown);
      this.onKeyDown = null;
    }
    if (this.onPopState) {
      globalThis.removeEventListener("popstate", this.onPopState);
      this.onPopState = null;
    }
  }

  /** The heading that takes focus after a pane switch. */
  focusHeading(root: ParentNode): void {
    const id = this.current === "session" ? "#session-pane-h" : "#graphs-pane-h";
    root.querySelector<HTMLElement>(id)?.focus();
  }

  private dismissOnboarding(root: HTMLElement): void {
    const overlay = root.querySelector("#swipe-onboard");
    if (!overlay) {
      return;
    }
    setOnboarded();
    overlay.remove();
  }
}
