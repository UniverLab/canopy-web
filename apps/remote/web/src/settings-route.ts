// SPDX-License-Identifier: Apache-2.0
// The settings route: the gear in the signed-in header opens it at its own
// address (`?settings`, pushed onto the history), so the phone's back button
// closes it. The shell owns the route and the render; this class owns the
// address, the popstate close, the gear's mark and the settings markup's
// wiring. The gear's mark stays until settings was opened once, and only
// while notifications could still be turned on for this host.

import { hostHasMcp, wireAiChats } from "./ai-chats-section.js";
import { FORGET_MESSAGE } from "./chrome.js";
import { columnSkeletonHtml, withDesktop } from "./desktop-lazy.js";
import type { DesktopApi } from "./desktop-lazy.js";
import { REMOTE_FOOTER } from "./footer.js";
import type { SessionItem } from "./protocol.js";
import { isInstalledApp } from "./push-view.js";
import { wireCopyFields } from "./settings-copy-field.js";
import { Sheet, esc } from "./sheet.js";
import { isDesktopLayout } from "./terminal-prefs.js";
import { sharedInstallPromptStore } from "./install-banner.js";
import { hostPresence } from "./host-status.js";
import type { OnlineHost } from "./relay.js";
import type { PushController } from "./push.js";
import { PushSection } from "./push-section.js";
import { InstallWatch } from "./settings-install.js";
import { renderSettings } from "./settings-view.js";
import type { SettingsModel } from "./settings-view.js";
import { resetOnboarding } from "./swipe-pane.js";

/** The query that marks the settings address. */
export const SETTINGS_QUERY = "settings";

/** The localStorage key that records settings was opened once. */
export const SETTINGS_OPENED_KEY = "canopy.settings.opened";

export interface SettingsRouteHooks {
  header: () => string;
  banner: () => string;
  wireBanner: () => void;
  login: () => string | null;
  hostId: () => string;
  hostLabel: () => string;
  online: () => OnlineHost[];
  canInstall: () => boolean;
  install: () => void;
  /** Forget this device from the settings screen (shell-owned). */
  forget: () => void;
  /** Show the settings route (shell-owned route and render). */
  show: () => void;
  /** Settings closed: the sessions home comes back (shell-owned). */
  closed: () => void;
  /** Sessions the side column lists. */
  listSessions: () => SessionItem[];
  /** Host exit code per session, or null. */
  exitCodeOf?: (id: string) => number | null;
  /** False while host link is down. */
  connectionState: () => string;
  /** Open a session from a card. */
  openSession: (id: string) => void;
  /** Open the New dialog from the column's Agents +. */
  newSession: () => void;
  /** Terminals + opener. */
  newTerminal?: () => void;
  /** The column's Overview entry goes home. */
  showOverview: () => void;
  /** The column's Files entry opens the Files tab. */
  showFiles: () => void;
}

/** True when the address carries the settings query. */
export function isSettingsUrl(search: string = globalThis.location?.search ?? ""): boolean {
  return new URLSearchParams(search).has(SETTINGS_QUERY);
}

function readOpened(): boolean {
  try {
    return globalThis.localStorage?.getItem(SETTINGS_OPENED_KEY) !== null;
  } catch {
    return false;
  }
}

function markOpened(): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_OPENED_KEY, "1");
  } catch {
    // A blocked store repeats the mark next visit: harmless.
  }
}

export class SettingsRoute {
  /** True while the settings view is the route on screen. */
  private active = false;
  private readonly pushSection: PushSection;
  private readonly push: PushController | null;
  private readonly root: HTMLElement;
  private readonly hooks: SettingsRouteHooks;
  // The install section follows the kept prompt and the install event while shown.
  private readonly install = new InstallWatch(sharedInstallPromptStore, () => {
    if (this.active) {
      this.mount();
    }
  });
  private copyCleanup: (() => void) | null = null;
  private forgetSheet: Sheet | null = null;

  // Back (or forward) past the settings entry closes the view.
  private readonly onPop = (): void => {
    if (this.active && !isSettingsUrl()) {
      this.active = false;
      this.install.stop();
      this.hooks.closed();
    }
  };

  constructor(root: HTMLElement, push: PushController | null, hooks: SettingsRouteHooks) {
    this.root = root;
    this.push = push;
    this.hooks = hooks;
    this.pushSection = new PushSection(root, push, {
      hostId: hooks.hostId,
      hostLabel: hooks.hostLabel,
    });
    globalThis.addEventListener("popstate", this.onPop);
  }

  /** Whether the settings view is on screen. */
  isOpen(): boolean {
    return this.active;
  }

  /** The gear's mark: this host can take notifications and settings was never opened. */
  gearMark(): boolean {
    const hostId = this.hooks.hostId();
    if (this.push === null || hostId === "" || readOpened()) {
      return false;
    }
    const row = this.push.state(hostId);
    return row.supported && row.status !== "on";
  }

  /** Open the settings view at its own address; a repeat open keeps one entry. */
  open(): void {
    if (this.active) {
      return;
    }
    markOpened();
    if (!isSettingsUrl()) {
      globalThis.history.pushState({ canopySettings: true }, "", `${location.pathname}?${SETTINGS_QUERY}`);
    }
    // The watch starts first so the first paint reads this showing's flags.
    this.install.start();
    // The shell tears the previous route down first, so the flag goes up after.
    this.hooks.show();
    this.active = true;
  }

  /** Drop the desktop's copy wiring and the forget dialog. */
  private cleanupDesktop(): void {
    this.copyCleanup?.();
    this.copyCleanup = null;
    this.forgetSheet?.close();
    this.forgetSheet = null;
  }

  /** The shell leaves for another route: the view stops listening for back,
   * and an address still naming settings drops it, so no route shows `?settings`. */
  leave(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.pushSection.leave();
    this.install.stop();
    this.cleanupDesktop();
    if (isSettingsUrl()) {
      globalThis.history.replaceState(null, "", location.pathname);
    }
  }

  /** Close the view: back on the entry it pushed, else strip the address. */
  close(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.pushSection.leave();
    this.install.stop();
    this.cleanupDesktop();
    if (globalThis.history.state?.canopySettings === true) {
      globalThis.history.back();
    } else {
      globalThis.history.replaceState(null, "", location.pathname);
    }
    this.hooks.closed();
  }

  /** Wire the gear in the header the shell just painted. */
  wireGear(): void {
    this.root.querySelector("#settings-open")?.addEventListener("click", () => this.open());
  }

  /** The loaded computer chunk, or null on a phone or before it lands. */
  private desktopApi: DesktopApi | null = null;

  private desktopLoading = false;

  /** Load the computer chunk once on a computer; the gaps hydrate after. */
  private ensureDesktopApi(): void {
    if (this.desktopApi !== null || this.desktopLoading || !isDesktopLayout()) {
      return;
    }
    this.desktopLoading = true;
    withDesktop((api) => {
      this.desktopApi = api;
      if (!this.active) {
        return;
      }
      // Fill the skeletons in place: never a full re-mount, which would
      // drop the shell header's wiring with the old nodes.
      this.paintColumn();
      this.paintKeyboard();
    });
  }

  /** The side column on the settings screen, or its skeleton. */
  private columnHtml(): string {
    if (!isDesktopLayout()) {
      return "";
    }
    if (this.desktopApi === null) {
      return columnSkeletonHtml();
    }
    return this.desktopApi.secondaryColumnHtml({
      desktop: true,
      listSessions: this.hooks.listSessions,
      exitCodeOf: this.hooks.exitCodeOf,
      connectionState: this.hooks.connectionState,
    });
  }

  private wireColumn(): void {
    if (this.desktopApi === null) {
      return;
    }
    this.desktopApi.wireSecondaryColumn(this.root, {
      onOverview: () => this.hooks.showOverview(),
      onFiles: () => this.hooks.showFiles(),
      onOpenSession: (id) => this.hooks.openSession(id),
      onNewAgent: () => this.hooks.newSession(),
      onNewTerminal: () => this.hooks.newTerminal?.() ?? this.hooks.newSession(),
      repaint: () => this.paintColumn(),
    });
  }

  /** Repaint the settings screen's column in place. */
  paintColumn(): void {
    if (!this.active || this.desktopApi === null || !isDesktopLayout()) {
      return;
    }
    const host = this.root.querySelector("#desktop-column-host");
    if (!host) {
      return;
    }
    host.innerHTML = this.columnHtml();
    this.wireColumn();
  }

  /** Fill the Keyboard section once the computer chunk lands. */
  private paintKeyboard(): void {
    if (!this.active || this.desktopApi === null || !isDesktopLayout()) {
      return;
    }
    const host = this.root.querySelector("#settings-keyboard-host");
    if (!host) {
      return;
    }
    host.innerHTML = this.desktopApi.renderKeyboardSection(isInstalledApp());
  }

  /** Paint the settings route: header, banner, the settings view, the footer. */
  mount(): void {
    this.cleanupDesktop();
    this.ensureDesktopApi();
    const desktop = isDesktopLayout();
    const column = this.columnHtml();
    const main =
      `<main class="settings-main">` +
      `${this.hooks.banner()}` +
      `${renderSettings(this.model())}` +
      `</main>`;
    this.root.innerHTML =
      `${this.hooks.header()}` +
      (column === ""
        ? main
        : `<div class="desktop-frame"><div id="desktop-column-host">${column}</div>${main}</div>`) +
      `${REMOTE_FOOTER}`;
    this.wireColumn();
    this.hooks.wireBanner();
    this.root.querySelector("#settings-back")?.addEventListener("click", () => this.close());
    this.root.querySelector("#settings-install")?.addEventListener("click", () => this.hooks.install());
    if (desktop) {
      this.root.querySelector("#settings-forget")?.addEventListener("click", () => this.openForgetSheet());
    } else {
      this.root.querySelector("#settings-forget")?.addEventListener("click", () => {
        if (globalThis.confirm(FORGET_MESSAGE)) {
          this.hooks.forget();
        }
      });
    }
    this.root.querySelector("#settings-swipe-tip")?.addEventListener("click", () => this.showSwipeTip());
    this.pushSection.wire();
    wireAiChats(this.root);
    if (desktop) {
      this.copyCleanup = wireCopyFields(this.root);
      this.paintKeyboard();
    }
  }

  /** The desktop's forget dialog: what is forgotten, then Cancel or Forget. */
  private openForgetSheet(): void {
    this.forgetSheet?.close();
    const sheet = new Sheet({ kind: "forget-browser", title: "Forget this browser?" }, () => {
      this.forgetSheet = null;
    });
    this.forgetSheet = sheet;
    const body = sheet.mount(this.root);
    body.innerHTML =
      `<p>${esc("This removes the pairing keys from this browser, forgets its hosts, graphs and files, and signs you out (sign-out).")}</p>` +
      `<div class="sheet-actions">` +
      `<button type="button" class="secondary" id="forget-cancel">Cancel</button>` +
      `<button type="button" class="primary" id="forget-confirm">Forget this browser</button>` +
      `</div>`;
    body.querySelector("#forget-cancel")?.addEventListener("click", () => {
      this.forgetSheet?.close();
      this.forgetSheet = null;
    });
    body.querySelector("#forget-confirm")?.addEventListener("click", () => {
      this.forgetSheet?.close();
      this.forgetSheet = null;
      this.hooks.forget();
    });
  }

  /** Re-arm the swipe tutorial for the next session open and say so. */
  private showSwipeTip(): void {
    resetOnboarding();
    const status = this.root.querySelector("#settings-swipe-tip-status");
    if (status) {
      status.textContent = "Shown the next time a session opens.";
    }
  }

  /** The settings model: the shell's state, nothing fetched. */
  private model(): SettingsModel {
    const hostId = this.hooks.hostId();
    const label = this.hooks.hostLabel();
    const desktop = isDesktopLayout();
    const installed = isInstalledApp();
    return {
      login: this.hooks.login(),
      hostName: label === "" ? hostId : label,
      presence: hostId === "" ? "offline" : hostPresence(hostId, this.hooks.online()),
      push: this.pushSection.model(desktop),
      desktop,
      keyboardHtml:
        desktop && this.desktopApi !== null
          ? this.desktopApi.renderKeyboardSection(installed)
          : "",
      installed,
      canInstall: this.hooks.canInstall(),
      installMode: this.install.mode(this.hooks.canInstall()),
      aiChats: hostId !== "" && hostHasMcp(hostId, this.hooks.online()),
    };
  }

  dispose(): void {
    this.install.stop();
    this.cleanupDesktop();
    globalThis.removeEventListener("popstate", this.onPop);
  }
}
