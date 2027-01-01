// SPDX-License-Identifier: Apache-2.0
// The session view's three panes: the terminal session and the graphs
// list and files page of the same host, switched by swipe or tab —
// never a page load. Only the visible session pane stays attached; the
// swipe tutorial teaches the gesture once on a touch screen and never
// shows again. The header row (menu, back, title, close and the tabs —
// Files, Session, Graphs and the Web tunnel entry) sits above the panes,
// so it stays put while the panes change.

import { icon } from "./icons-dom.js";
import { attachSwipe, isOnboarded, setOnboarded } from "./swipe-pane.js";
import { dispatchSwipeSettled } from "./swipe-lock.js";
import { isTouchScreen, mountTutorial } from "./swipe-tutorial.js";

/** Which half of the session view shows: the terminal, graphs or files. */
export type SessionPane = "session" | "graphs" | "files";

/** The panes in swipe order: neighbours switch left and right. */
export const SESSION_PANES: SessionPane[] = ["files", "session", "graphs"];

export interface SessionGraphsPaneCallbacks {
  /** The graphs pane needs its rows: ask the host for the list. */
  onGraphsRequest: () => void;
  /** The pane changed: repaint and move the attach with it. */
  onPaneChange: (pane: SessionPane) => void;
  /** The Web tab toggles the tunnel panel; absent where it is not offered. */
  onWebToggle?: () => void;
  /** Hide path closes the tunnel panel without toggling it open. */
  onWebClose?: () => void;
  /** The chrome's back button: leave the session for the home. */
  onBack: () => void;
  /** The chrome's close button: the session route's two-tap confirm. */
  onClose: () => void;
  /** False while the host has no shelf: the Files pane stays shut. */
  isFilesAvailable?: () => boolean;
  /** The terminal's drag selection: a swipe never steals a selection. */
  hasSelection?: () => boolean;
}

/**
 * The pane switch of the session view. The shell keeps one instance
 * across renders so the current pane survives repaints; mount() paints
 * the layout into the route root and returns the three hosts the shell
 * fills (the session route renders into the session host, the graphs
 * list into the graphs host, the files page into the files host).
 */
export class SessionGraphsPane {
  private current: SessionPane = "session";
  private disposeSwipe: (() => void) | null = null;
  private disposeTutorial: (() => void) | null = null;
  private onKeyDown: ((event: KeyboardEvent) => void) | null = null;
  private onPopState: (() => void) | null = null;
  private chrome: HTMLElement | null = null;
  private sessionName = "";

  constructor(private readonly callbacks: SessionGraphsPaneCallbacks) {}

  /** The pane showing now. */
  get pane(): SessionPane {
    return this.current;
  }

  /** The panes in swipe order: Files drops out while the host has no shelf. */
  private swipeOrder(): SessionPane[] {
    return this.callbacks.isFilesAvailable?.() === false
      ? SESSION_PANES.filter((pane) => pane !== "files")
      : SESSION_PANES;
  }

  /** Switch panes; a repeat, an unknown name, or Files with no shelf is a no-op. */
  setPane(pane: SessionPane): void {
    if (pane !== "session" && pane !== "graphs" && pane !== "files") {
      return;
    }
    if (pane === "files" && this.callbacks.isFilesAvailable?.() === false) {
      return;
    }
    if (pane === this.current) {
      return;
    }
    this.current = pane;
    this.callbacks.onPaneChange(pane);
    this.settled();
  }

  /** The shown pane settled: tell the terminal (SWIPE_SETTLED on the panes). */
  private settled(): void {
    const panes = this.chrome?.querySelector<HTMLElement>(".swipe-panes");
    if (panes) {
      dispatchSwipeSettled(panes);
    }
  }

  /**
   * Back to the session pane for Escape and the back button. True when
   * a switch happened, false while already home on the session pane —
   * Files never intercepts the way back, it is skipped outright.
   */
  goBack(): boolean {
    if (this.current === "session") {
      return false;
    }
    this.setPane("session");
    return true;
  }

  /** Forget the switch state when the session itself closes. */
  reset(): void {
    this.current = "session";
  }

  /**
   * The open session's display name, patched into the chrome in place —
   * the phone title and the computer bar's name together, so neither
   * repaint drops the terminal to rename it.
   */
  setSessionName(name: string): void {
    this.sessionName = name;
    const title = this.chrome?.querySelector<HTMLElement>(".session-title");
    if (title) {
      title.textContent = name;
    }
    const barName = this.chrome?.querySelector<HTMLElement>("#bar-session-name");
    if (barName) {
      barName.textContent = name;
    }
  }

  /**
   * The Files tab's unseen badge, and the tab itself while the shelf is
   * up. Hiding the tab off the Files pane falls back to the session.
   */
  syncFilesTab(unseen: number, visible: boolean): void {
    const tab = this.chrome?.querySelector<HTMLElement>("#pane-tab-files");
    if (tab) {
      tab.hidden = !visible;
    }
    // The computer bar carries its own Files tab in bar order: it follows
    // the same visibility, with no badge of its own.
    const barTab = this.chrome?.querySelector<HTMLElement>("#bar-tab-files");
    if (barTab) {
      barTab.hidden = !visible;
    }
    const badge = this.chrome?.querySelector<HTMLElement>("#pane-files-badge");
    if (badge) {
      badge.hidden = unseen === 0;
      badge.textContent = unseen === 0 ? "" : String(unseen);
    }
    if (!visible && this.current === "files") {
      this.setPane("session");
    }
  }

  /**
   * The Web tab shows only while the tunnel has something to show: a
   * forwarded port or an open page. Hiding it takes no space in the tab
   * row and never moves focus or the active tab. When it hides while
   * its panel is still open, the panel closes through onWebClose.
   */
  syncWebTab(visible: boolean): void {
    const tab = this.chrome?.querySelector<HTMLElement>("#pane-tab-web");
    if (tab) {
      tab.hidden = !visible;
    }
    // The computer bar's Web tab follows the tunnel with the phone one.
    const barTab = this.chrome?.querySelector<HTMLElement>("#bar-tab-web");
    if (barTab) {
      barTab.hidden = !visible;
    }
    if (!visible && this.isWebPanelOpen()) {
      this.callbacks.onWebClose?.();
    }
  }

  /** True while the Web panel shows: the phone overlay or the tab state. */
  private isWebPanelOpen(): boolean {
    if (document.querySelector("#web-overlay") !== null) {
      return true;
    }
    return this.chrome?.querySelector("#pane-tab-web")?.getAttribute("aria-selected") === "true";
  }

  /**
   * Paint the pane layout into `root`: the session-view main holding
   * the shared header row (menu, back, title, close and the three
   * tabs), the session, graphs and files sections. On a touch screen's
   * first run the swipe tutorial layer goes over them. The main stays
   * the fullscreen session view (it keeps the 100dvh the phone suites
   * assert); the route renders its own view inside the session host.
   * Returns the hosts the shell fills after mounting.
   */
  mount(root: HTMLElement): { sessionHost: HTMLElement; graphsHost: HTMLElement; filesHost: HTMLElement } {
    this.teardown();
    const tab = (pane: SessionPane, label: string, iconName: Parameters<typeof icon>[0]): string =>
      `<button type="button" role="tab" id="pane-tab-${pane}" aria-selected="${this.current === pane}" aria-label="${label}">` +
      `<span class="tab-icon" aria-hidden="true">${icon(iconName)}</span>` +
      `<span class="tab-label">${label}</span>` +
      (pane === "files" ? `<span class="files-badge" id="pane-files-badge" hidden></span>` : "") +
      `</button>`;
    // The tunnel entry: a tab, not a swipe pane — the phone and the
    // computer open the same side panel. Hidden until the tunnel has
    // something to show; the chrome hides it again after every mount.
    // Owner only: the guest view never mounts this chrome, so the tab
    // is never offered to guests.
    const webTab =
      `<button type="button" role="tab" id="pane-tab-web" aria-selected="false" aria-label="Web" hidden>` +
      `<span class="tab-icon" aria-hidden="true">${icon("maximize")}</span>` +
      `<span class="tab-label">Web</span>` +
      `</button>`;
    // The computer bar's host: empty and hidden, so the phone layout —
    // chrome, panes, swipe — is exactly what it was. The desktop shell
    // fills it on a computer and only there.
    root.innerHTML =
      `<main class="session-view" id="swipe-session-view">` +
      `<div class="session-bar" id="session-bar" hidden></div>` +
      `<div class="session-chrome">` +
      `<button type="button" id="session-menu" aria-label="Open session menu" aria-haspopup="dialog">${icon("menu")}</button>` +
      `<button type="button" id="session-back" aria-label="Back to sessions">${icon("chevronLeft")}</button>` +
      `<span class="session-title"></span>` +
      `<div class="pane-tabs" role="tablist" aria-label="Session, graphs and files">` +
      tab("files", "Files", "folder") +
      tab("session", "Session", "squareTerminal") +
      tab("graphs", "Graphs", "blocks") +
      webTab +
      `</div>` +
      `<button type="button" id="session-close" aria-label="Close session">${icon("x")}</button>` +
      `</div>` +
      `<div class="swipe-panes" data-pane="${this.current}">` +
      `<section class="swipe-pane" id="files-pane" aria-labelledby="files-pane-h"${this.current === "files" ? "" : " hidden"}>` +
      `<h2 class="pane-h" id="files-pane-h" tabindex="-1">Files</h2>` +
      `<div id="pane-files-list"></div></section>` +
      `<section class="swipe-pane" id="session-pane" aria-labelledby="session-pane-h"${this.current === "session" ? "" : " hidden"}>` +
      `<h2 class="pane-h" id="session-pane-h" tabindex="-1">Session</h2>` +
      `<div id="session-pane-host"></div></section>` +
      `<section class="swipe-pane" id="graphs-pane" aria-labelledby="graphs-pane-h"${this.current === "graphs" ? "" : " hidden"}>` +
      `<h2 class="pane-h" id="graphs-pane-h" tabindex="-1">Graphs</h2>` +
      `<div id="pane-graphs-list"></div></section>` +
      `</div></main>`;

    this.chrome = root.querySelector<HTMLElement>("#swipe-session-view");
    this.setSessionName(this.sessionName);
    const sessionHost = root.querySelector<HTMLElement>("#session-pane-host");
    const graphsHost = root.querySelector<HTMLElement>("#pane-graphs-list");
    const filesHost = root.querySelector<HTMLElement>("#pane-files-list");
    if (!sessionHost || !graphsHost || !filesHost) {
      throw new Error("swipe panes failed to mount");
    }

    root.querySelector("#pane-tab-session")?.addEventListener("click", () => this.setPane("session"));
    root.querySelector("#pane-tab-graphs")?.addEventListener("click", () => this.setPane("graphs"));
    root.querySelector("#pane-tab-files")?.addEventListener("click", () => this.setPane("files"));
    root.querySelector("#pane-tab-web")?.addEventListener("click", () => this.callbacks.onWebToggle?.());
    root.querySelector("#session-back")?.addEventListener("click", () => this.callbacks.onBack());
    root.querySelector("#session-close")?.addEventListener("click", () => this.callbacks.onClose());
    const panes = root.querySelector<HTMLElement>(".swipe-panes");
    if (panes) {
      const hasSelection = this.callbacks.hasSelection;
      this.disposeSwipe = attachSwipe(
        panes,
        (direction) => {
          const order = this.swipeOrder();
          const at = order.indexOf(this.current);
          const next = direction === "left" ? order[at + 1] : order[at - 1];
          if (next !== undefined) {
            this.setPane(next);
          }
          this.dismissTutorial();
        },
        {
          hasSelection,
          panes: () => this.swipeOrder(),
          onReturn: () => this.settled(),
        },
      );
    }

    if (!isOnboarded() && isTouchScreen()) {
      this.disposeTutorial = mountTutorial(root, {
        onSwipe: () => {
          this.setPane("graphs");
          this.dismissTutorial();
        },
        onDismiss: () => this.dismissTutorial(),
      });
    }

    const keyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && document.querySelector("#web-overlay")) {
        event.preventDefault();
        this.callbacks.onWebClose?.();
        return;
      }
      if (event.key !== "Escape" || this.current === "session") {
        return;
      }
      // A sheet or the shelf viewer owns its own Escape: the pane never
      // steals it back (otherwise the pane's preventDefault stops the
      // viewer's own closer from running).
      if (document.querySelector(".sheet-overlay") || document.querySelector("#shelf-viewer")) {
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
    return { sessionHost, graphsHost, filesHost };
  }

  /** Drop the swipe, tutorial and key listeners before the next mount. */
  teardown(): void {
    this.disposeSwipe?.();
    this.disposeSwipe = null;
    this.disposeTutorial?.();
    this.disposeTutorial = null;
    if (this.onKeyDown) {
      document.removeEventListener("keydown", this.onKeyDown);
      this.onKeyDown = null;
    }
    if (this.onPopState) {
      globalThis.removeEventListener("popstate", this.onPopState);
      this.onPopState = null;
    }
    this.chrome = null;
  }

  /** The heading that takes focus after a pane switch. */
  focusHeading(root: ParentNode): void {
    const id =
      this.current === "session" ? "#session-pane-h" : this.current === "graphs" ? "#graphs-pane-h" : "#files-pane-h";
    root.querySelector<HTMLElement>(id)?.focus();
  }

  /**
   * Any completed swipe or dismissal sets the once-only flag, as the
   * old hint did; the layer and its listeners go only when mounted.
   */
  private dismissTutorial(): void {
    setOnboarded();
    this.disposeTutorial?.();
    this.disposeTutorial = null;
  }
}
