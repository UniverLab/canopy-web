// SPDX-License-Identifier: Apache-2.0
// The guest screens behind a /g/ link: the sign-in gate, the shared
// session list, one interactive session, and the connecting and
// unauthorized states. Same markup classes as the owner shell, so the
// guest list is the owner list minus the New button and the guest session
// is the owner session minus the builder, the sheets and the Files: the
// terminal and the key bar are the owner's own widgets, sharing the main
// bundle's chunk. No pairing, no picker, no hub-level control of any kind.

import { armSessionHint } from "./auth.js";
import { mountHiveLoading, type HiveLoadingHandle } from "./hive-loading.js";
import { CONNECTING_STATUS } from "./offline-home.js";
import { formatInvite, inviteFormError, parseInvite } from "./guest-invite.js";
import { FORGET_MESSAGE, renderTopbar, wireAccount } from "./chrome.js";
import { icon } from "./icons-dom.js";
import { rememberGuestReturn } from "./entry-path.js";
import { syncHeaderFondo } from "./fondo.js";
import { REMOTE_FOOTER } from "./footer.js";
import { updateKeyBarLatches } from "./keys.js";
import { bindKeyBar } from "./keybar-bind.js";
import {
  binaryBytes,
  isTerminalReport,
  ModifierLatches,
  textBytesWithModifiers,
} from "./modifiers.js";
import { SessionStore, renderSessions } from "./sessions.js";
import { followKeyboard, openPhoneKeyboard } from "./phone-keyboard.js";
import { wireControlFocus } from "./session-select.js";
import { CatalogStore } from "./catalog.js";
import {
  guestControlsRowHtml,
  guestLatestHtml,
  wireGuestTermControls,
} from "./guest-term-controls.js";
import type { GuestTermControls } from "./guest-term-controls.js";
import { termCopyFloatHtml } from "./term-copy.js";
import { TerminalView, createXtermHandle } from "./terminal.js";
import type { TerminalFactory } from "./terminal.js";
import { moveControlsToBar, restoreControlsToBar } from "./term-controls.js";
import { isDesktopLayout, pointerIsFine } from "./terminal-prefs.js";
import { GuestRail } from "./guest-rail.js";
import { remoteTitle, sessionTitle } from "./titles.js";

export interface GuestViewCallbacks {
  onOpenSession: (id: string) => void;
  onLeaveSession: () => void;
  onRetry: () => void;
  onSignOut: () => void;
  onForgetDevice: () => void;
  /** Terminal and key-bar bytes with the latches applied. */
  onInput: (bytes: Uint8Array) => void;
  /** A valid invite code was submitted, already in its canonical form. */
  onInviteSubmit?: (code: string) => void;
}

export interface GuestView {
  showSignIn: () => void;
  /** A watch-only guest: no key bar, and typed input is dropped. */
  setReadOnly: (readOnly: boolean) => void;
  showInvalidLink: () => void;
  /**
   * Ask for the invite code: `notice` says why (a refused or malformed
   * code), `code` prefills the field so a retry is one tap.
   */
  showInvite: (notice: string | null, code: string) => void;
  showConnecting: () => void;
  showForbidden: (message: string) => void;
  showList: (notice?: string | null) => void;
  showSession: (id: string, name: string) => void;
  ensureTerminal: (id: string, cols: number, rows: number) => void;
  /** The host resized the open session's PTY: follow it in place. */
  sessionResized: (id: string, cols: number, rows: number) => void;
  writeTerminal: (data: Uint8Array) => void;
  clearTerminal: () => void;
  setSessionStatus: (status: string | null) => void;
  setConnectionState: (state: string) => void;
  setLogin: (login: string | null) => void;
  setSignOutError: (message: string | null) => void;
}

export interface GuestViewDeps {
  terminalFactory?: TerminalFactory;
  /** The host catalog the guest Builder reads its mic gate from. */
  catalog?: CatalogStore;
}

type GuestRoute = "signin" | "invalid" | "invite" | "connecting" | "forbidden" | "list" | "session";

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The session bar's short connection label: the computer layout shows
 * the state where the hidden topbar carried it.
 */
function connLabel(state: string): string {
  if (state === "connected") {
    return "Connected";
  }
  if (state.startsWith("retrying")) {
    return "Reconnecting";
  }
  if (state.startsWith("failed:")) {
    return "Offline";
  }
  return "Connecting";
}

export function createGuestView(
  root: HTMLElement,
  store: SessionStore,
  callbacks: GuestViewCallbacks,
  deps?: GuestViewDeps,
): GuestView {
  const terminalFactory = deps?.terminalFactory ?? createXtermHandle;
  const catalog = deps?.catalog ?? new CatalogStore();
  let route: GuestRoute = "connecting";
  let login: string | null = null;
  let connectionState = "connecting";
  let signOutError: string | null = null;
  let accountOpen = false;
  let forbiddenMessage = "";
  let inviteNotice: string | null = null;
  let inviteDraft = "";
  let listNotice: string | null = null;
  let sessionId = "";
  let sessionName = "";
  let sessionCols = 0;
  let sessionRows = 0;
  // Watch-only once the hub refuses input: the key bar hides and every
  // input path drops. Reset on each newly opened session.
  let readOnly = false;
  let terminalView: TerminalView | null = null;
  let controls: GuestTermControls | null = null;
  let dropFocusDispose: (() => void) | null = null;
  let keyboardDispose: (() => void) | null = null;
  let keyBarDispose: (() => void) | null = null;
  const latches = new ModifierLatches();

  function header(): string {
    return renderTopbar({
      login,
      hostLabel: "",
      presence: connectionState === "connected" ? "online" : "offline",
      connectionState,
      link: connectionState === "connected" ? "wifi" : "wifiOff",
      signOutError,
      accountOpen,
    });
  }

  function wireChrome(): void {
    // Every paint above repainted the header with innerHTML, detaching
    // the honeycomb's old host: remount the kit on the fresh one.
    syncHeaderFondo(root);
    root.querySelector("#brand-home")?.addEventListener("click", () => {
      if (route === "session") {
        callbacks.onLeaveSession();
      }
    });
    wireAccount(root, {
      onSignOut: () => callbacks.onSignOut(),
      onDisconnect: () => callbacks.onLeaveSession(),
      onForget: () => callbacks.onForgetDevice(),
      onToggle: (open) => {
        accountOpen = open;
      },
    });
  }

  // The comb shown while no session list has arrived: one stage below the
  // header, dissolved in place when the first list comes.
  let stageHive: HiveLoadingHandle | null = null;

  function dropStageHive(): void {
    stageHive?.dissolve();
    stageHive = null;
  }

  function awaitingFirstList(): boolean {
    return !store.loaded() && store.list().length === 0;
  }

  function paintStage(): void {
    root.innerHTML = `${header()}<main class="sessions"><div id="offline-hive" class="home-stage"></div></main>${REMOTE_FOOTER}`;
    wireChrome();
    const stage = root.querySelector<HTMLElement>("#offline-hive");
    if (stage) {
      stageHive = mountHiveLoading(stage, { initialStatus: CONNECTING_STATUS, mode: "connecting" });
    }
  }

  function teardownSessionWidgets(): void {
    dropStageHive();
    keyboardDispose?.();
    keyboardDispose = null;
    keyBarDispose?.();
    keyBarDispose = null;
    dropFocusDispose?.();
    dropFocusDispose = null;
    controls?.dispose();
    controls = null;
    terminalView?.dispose();
    terminalView = null;
    sessionCols = 0;
    sessionRows = 0;
  }

  function paintSignIn(invalid: boolean): void {
    route = invalid ? "invalid" : "signin";
    document.title = remoteTitle(invalid ? "Invalid link" : "Sign in");
    teardownSessionWidgets();
    root.innerHTML = `
    ${header()}
    <main class="signin">
      <h1>Canopy remote</h1>
      ${
        invalid
          ? `<p role="alert">This guest link is malformed. Ask the owner for a fresh one.</p>`
          : `<p>Sign in with GitHub to see the sessions shared with you.</p>
      <button type="button" class="primary" id="signin-go">Sign in with GitHub</button>
      <p>Signing in shares your GitHub username and numeric id with this relay, kept in a 30-day session cookie. <a href="https://univerlab.org/privacy/">Privacy</a></p>`
      }
    </main>
    ${REMOTE_FOOTER}`;
    wireChrome();
    root.querySelector("#signin-go")?.addEventListener("click", () => {
      // Arm the session hint before leaving for /auth/login: the OAuth
      // landing sets the HttpOnly cookie this page cannot see, so the trip
      // back must fetch /auth/me. A cancelled login self-heals — the next
      // 401 clears the hint again.
      armSessionHint();
      // The OAuth callback lands on /: remember this guest link (never the
      // code, which keeps its own tab-only slot) for main.ts to resume.
      rememberGuestReturn(globalThis.location.pathname);
      globalThis.location.href = "/auth/login";
    });
  }

  // The invite form: one field, checked against the code format on
  // submit. The hint and the error are tied to the field (aria-describedby,
  // aria-invalid), so a screen reader hears why it was refused; a refused
  // code from the relay arrives as the notice above the form.
  function paintInvite(): void {
    route = "invite";
    document.title = remoteTitle("Invite code");
    teardownSessionWidgets();
    root.innerHTML = `
    ${header()}
    <main class="signin">
      <h1>Canopy remote</h1>
      <p>Enter the invite code the host sent you to see the sessions shared with you.</p>
      ${
        inviteNotice === null
          ? ""
          : `<p class="invite-notice" id="guest-invite-notice" role="alert">${esc(inviteNotice)}</p>`
      }
      <form id="guest-invite-form" class="invite-form" novalidate>
        <label>Invite code
          <input id="guest-invite-code" name="invite" autocomplete="off" autocapitalize="characters"
            spellcheck="false" placeholder="CNR-XXXX-XXXX-XXXX-XXXX.…" maxlength="128"
            aria-describedby="guest-invite-hint guest-invite-error" aria-invalid="false"
            value="${esc(inviteDraft)}">
        </label>
        <p class="invite-hint" id="guest-invite-hint">Case, spaces and dashes do not matter.
        A current link carries a second part after a dot; old links need a new invite.</p>
        <p class="field-error" id="guest-invite-error" role="alert" hidden></p>
        <button type="submit" class="primary">Join</button>
      </form>
    </main>
    ${REMOTE_FOOTER}`;
    wireChrome();
    const form = root.querySelector<HTMLFormElement>("#guest-invite-form");
    const input = root.querySelector<HTMLInputElement>("#guest-invite-code");
    const error = root.querySelector<HTMLElement>("#guest-invite-error");
    // A header repaint (the login, the connection state) must not drop
    // what was typed so far.
    input?.addEventListener("input", () => {
      inviteDraft = input.value;
    });
    form?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (!input || !error) {
        return;
      }
      inviteDraft = input.value;
      const parsed = parseInvite(input.value);
      if (parsed === null) {
        error.textContent = inviteFormError(input.value);
        error.hidden = false;
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      error.textContent = "";
      error.hidden = true;
      input.setAttribute("aria-invalid", "false");
      callbacks.onInviteSubmit?.(formatInvite(parsed));
    });
  }

  function paintConnecting(): void {
    route = "connecting";
    document.title = remoteTitle("Connecting");
    teardownSessionWidgets();
    const failed = connectionState.startsWith("failed:");
    const retrying = connectionState.startsWith("retrying");
    const banner =
      failed || retrying
        ? `<p class="conn-banner" role="status">${esc(connectionState)} ${
            failed ? `<button type="button" id="guest-retry">Try again</button>` : ""
          }</p>`
        : "";
    root.innerHTML = `
    ${header()}
    <main class="sessions">
      ${banner}
    </main>
    ${REMOTE_FOOTER}`;
    wireChrome();
    root.querySelector("#guest-retry")?.addEventListener("click", () => callbacks.onRetry());
  }

  function paintForbidden(): void {
    route = "forbidden";
    document.title = remoteTitle("Not shared");
    teardownSessionWidgets();
    root.innerHTML = `
    ${header()}
    <main class="signin">
      <h1>Not shared</h1>
      <p role="alert">${esc(forbiddenMessage)}</p>
      <p>Ask the owner to share this host with your GitHub user.</p>
    </main>
    ${REMOTE_FOOTER}`;
    wireChrome();
  }

  function paintList(): void {
    route = "list";
    document.title = remoteTitle("Sessions");
    // Already staged and still waiting: keep the same comb moving.
    if (awaitingFirstList() && root.querySelector("#offline-hive") !== null) {
      return;
    }
    teardownSessionWidgets();
    if (awaitingFirstList()) {
      paintStage();
      return;
    }
    const banner =
      listNotice === null
        ? ""
        : `<p class="signout-error" id="guest-notice" role="alert">${esc(listNotice)}</p>`;
    root.innerHTML = `${header()}<main class="sessions">${banner}<div id="guest-list"></div></main>${REMOTE_FOOTER}`;
    wireChrome();
    const list = root.querySelector<HTMLElement>("#guest-list");
    if (list) {
      renderSessions(
        list,
        store.list(),
        Date.now(),
        {
          onOpen: (id) => callbacks.onOpenSession(id),
          onNew: () => {},
        },
        undefined,
        store.loaded(),
        true,
      );
    }
  }

  // As the owner's: arming a latch focuses the terminal in the same
  // tap so the phone keyboard opens; a terminal still behind the font
  // gate focuses once it opens, and releasing never touches focus.
  function focusTerminalForLatch(): void {
    const view = terminalView;
    if (!view) {
      return;
    }
    if (view.fitted) {
      openPhoneKeyboard(view);
      return;
    }
    void view.ready().then(() => {
      if (terminalView === view) {
        openPhoneKeyboard(view);
      }
    });
  }

  // The computer layout's session rail for a guest lives in its own
  // module: the shared sessions beside the open one.
  const guestRail = new GuestRail({
    root,
    sessions: () => store.list(),
    openId: () => sessionId,
    onSession: () => route === "session",
    onOpen: (id) => callbacks.onOpenSession(id),
    onHome: () => callbacks.onLeaveSession(),
  });

  // The computer layout's thin topbar: the controls ride the session
  // bar instead of the hidden bottom row, keeping their guest wiring.
  // The mode follows the window after mount too: a widen moves them up
  // and a shrink returns them to the bottom row, mirroring the owner.
  function syncGuestDesktopTools(): void {
    if (route !== "session") {
      return;
    }
    if (!isDesktopLayout()) {
      restoreControlsToBar(root);
      return;
    }
    const bar = root.querySelector<HTMLElement>(".session-view.guest .session-bar");
    let tools = bar?.querySelector<HTMLElement>(":scope > .desktop-tools") ?? null;
    if (bar && !tools) {
      tools = document.createElement("div");
      tools.className = "desktop-tools";
      tools.setAttribute("role", "toolbar");
      tools.setAttribute("aria-label", "Terminal tools");
      bar.append(tools);
    }
    if (tools) {
      moveControlsToBar(root, tools);
    }
  }

  try {
    if (typeof globalThis.matchMedia === "function") {
      const desktopQuery = globalThis.matchMedia("(min-width: 1024px) and (pointer: fine)");
      desktopQuery.addEventListener?.("change", syncGuestDesktopTools);
    }
  } catch {
    // No layout listener: the paint-time sync below still applies.
  }

  function paintSession(): void {
    route = "session";
    document.title = sessionTitle(sessionName === "" ? sessionId : sessionName);
    teardownSessionWidgets();
    latches.release();
    // The terminal controls row is the owner's row (same icons, order and
    // labels); the latest float sits in the stage beside the pane exactly
    // as the owner's does.
    root.innerHTML = `
    ${header()}
    <main class="session-view guest">
      <div class="session-bar">
        <button type="button" id="session-back" aria-label="Back to sessions">←</button>
        <span class="session-title">${esc(sessionName || sessionId)}</span>
        <span class="session-exit" id="guest-exit" hidden></span>
        <span class="guest-conn" id="guest-conn" data-conn="${esc(connectionState)}" role="status">${esc(connLabel(connectionState))}</span>
        <div class="guest-settings-wrap">
          <button type="button" id="guest-settings" aria-label="Settings" aria-expanded="false">${icon("settings")}</button>
          <div class="guest-menu" id="guest-menu" hidden>
            <p class="account-name">${esc(login ?? "")}</p>
            <button type="button" id="guest-signout">${icon("logOut")}<span>Sign out</span></button>
            <button type="button" id="guest-forget"><span>Forget this device</span></button>
            <p class="signout-error" id="guest-signout-error" role="alert"></p>
          </div>
        </div>
      </div>
      <div class="term-stage">
        <div class="term-pane" id="term-pane">
          <p class="term-placeholder">Attaching…</p>
        </div>${termCopyFloatHtml()}${guestLatestHtml()}
      </div>
      ${guestControlsRowHtml()}
      <div class="keybar" id="keybar"></div>
    </main>
    ${REMOTE_FOOTER}`;
    guestRail.sync();
    wireChrome();
    // A tap on a control is not typing: the phone keyboard stays closed,
    // and a fine pointer takes the focus back unless an overlay opened.
    // One delegated listener covers the whole session view.
    dropFocusDispose = wireControlFocus(root, () => terminalView, {
      extraSelector: ".session-bar button",
      overlayOpen: () => root.querySelector<HTMLElement>("#guest-menu")?.hidden === false,
    });
    root.querySelector("#session-back")?.addEventListener("click", () => callbacks.onLeaveSession());
    root.querySelector("#guest-settings")?.addEventListener("click", () => {
      const menu = root.querySelector<HTMLElement>("#guest-menu");
      const settings = root.querySelector<HTMLElement>("#guest-settings");
      if (!menu || !settings) {
        return;
      }
      const open = menu.hidden;
      menu.hidden = !open;
      settings.setAttribute("aria-expanded", open ? "true" : "false");
    });
    root.querySelector("#guest-signout")?.addEventListener("click", () => callbacks.onSignOut());
    root.querySelector("#guest-forget")?.addEventListener("click", () => {
      if (globalThis.confirm(FORGET_MESSAGE)) {
        callbacks.onForgetDevice();
      }
    });
    // The control row, the Builder sheet, the copy sheet and the latest
    // float: wired for a guest (its own font size, never the host's grid).
    controls = wireGuestTermControls(root, {
      terminalView: () => terminalView,
      isReadOnly: () => readOnly,
      catalog,
      sendText: (text) => {
        callbacks.onInput(new TextEncoder().encode(text));
        return true;
      },
    });
    // The computer layout's thin topbar carries the controls; a repaint
    // recreates the bottom row, so every session paint re-applies the move.
    syncGuestDesktopTools();
    const bar = root.querySelector<HTMLElement>("#keybar");
    if (bar) {
      keyBarDispose?.();
      keyBarDispose = bindKeyBar({
        bar,
        latches,
        send: (bytes) => callbacks.onInput(bytes),
        terminal: () => terminalView,
        focusForLatch: () => focusTerminalForLatch(),
        appCursorOn: () => terminalView?.appCursorOn() ?? false,
        // A guest's read-only view sends nothing.
        admit: () => !readOnly,
      });
    }
    // As the owner's: the phone keyboard pins the session view to the
    // visual viewport so the terminal and the key bar stay above it.
    // The layout change reflows the panel: pin the tail with it, so the
    // last row stays visible above the keyboard and after it closes.
    const main = root.querySelector<HTMLElement>("main");
    main?.classList.add("session-view");
    const pane = root.querySelector<HTMLElement>("#term-pane");
    keyboardDispose =
      main !== null && pane !== null ? followKeyboard(main, pane, () => terminalView?.pinToBottom()) : null;
  }

  function repaint(): void {
    if (route === "signin" || route === "invalid") {
      paintSignIn(route === "invalid");
    } else if (route === "invite") {
      paintInvite();
    } else if (route === "connecting") {
      paintConnecting();
    } else if (route === "forbidden") {
      paintForbidden();
    } else if (route === "list") {
      paintList();
    } else {
      paintSession();
    }
  }

  // The session route never repaints for chrome state: it would drop
  // the terminal. Only the header carries the state, so patch it in
  // place, exactly as the owner shell does.
  function patchHeader(): void {
    const topbar = root.querySelector(".topbar");
    if (topbar) {
      topbar.setAttribute("data-conn", connectionState);
    }
    const who = root.querySelector(".topbar .login");
    if (who) {
      who.textContent = login ?? "";
    }
    for (const el of root.querySelectorAll<HTMLElement>(".signout-error")) {
      el.textContent = signOutError ?? "";
    }
    // The session bar carries the same state where the hidden topbar held
    // it on the computer layout.
    const conn = root.querySelector<HTMLElement>("#guest-conn");
    if (conn) {
      conn.setAttribute("data-conn", connectionState);
      conn.textContent = connLabel(connectionState);
    }
    const menuName = root.querySelector("#guest-menu .account-name");
    if (menuName) {
      menuName.textContent = login ?? "";
    }
  }

  store.subscribe(() => {
    if (route === "list") {
      paintList();
    } else if (route === "session" && guestRail.wide) {
      guestRail.paint();
    }
  });

  return {
    showSignIn: () => paintSignIn(false),
    setReadOnly: (next: boolean) => {
      readOnly = next;
      // On the session route the terminal stays: Keys, Builder and Paste
      // hide or return in one pass, with the key bar. Anywhere else the
      // next paint carries it.
      if (route === "session") {
        controls?.setReadOnly(readOnly);
      }
    },
    showInvalidLink: () => paintSignIn(true),
    showInvite: (notice: string | null, code: string) => {
      inviteNotice = notice;
      inviteDraft = code;
      paintInvite();
    },
    showConnecting: () => paintConnecting(),
    showForbidden: (message: string) => {
      forbiddenMessage = message;
      paintForbidden();
    },
    showList: (notice: string | null = null) => {
      listNotice = notice;
      paintList();
    },
    showSession: (id: string, name: string) => {
      sessionId = id;
      sessionName = name;
      // A new session starts writable; the hub may still refuse later.
      readOnly = false;
      paintSession();
    },
    sessionResized: (id: string, cols: number, rows: number) => {
      if (route !== "session" || id !== sessionId || !terminalView) {
        return;
      }
      // A guest never owns the size: it follows the host's in place, and a
      // snapshot at that size later does not remount. The tail pins with
      // every report — even a no-op one — so the last row stays visible.
      if (terminalView.resize(cols, rows)) {
        sessionCols = cols;
        sessionRows = rows;
      }
      // A resize from another client is followed in place; the guest
      // never sends a size of its own.
      terminalView.pinToBottom();
    },
    ensureTerminal: (id: string, cols: number, rows: number) => {
      if (route !== "session" || id !== sessionId) {
        return;
      }
      if (terminalView && cols === sessionCols && rows === sessionRows) {
        terminalView.pinToBottom();
        return;
      }
      // A remount drops only the terminal; the rest of the session
      // route stays painted around it.
      terminalView?.dispose();
      terminalView = null;
      sessionCols = cols;
      sessionRows = rows;
      const pane = root.querySelector<HTMLElement>("#term-pane");
      if (!pane) {
        return;
      }
      pane.replaceChildren();
      terminalView = new TerminalView(terminalFactory, {
        // As the owner's: xterm's own reports go out unchanged, leaving
        // the latch armed and the bar untouched — they are not typing.
        onUserInput: (text) => {
          if (isTerminalReport(text)) {
            callbacks.onInput(new TextEncoder().encode(text));
            return;
          }
          // A watch-only guest types nowhere: reports still go out.
          if (readOnly) {
            return;
          }
          const bytes = textBytesWithModifiers(text, latches.snapshot());
          if (latches.hasLatch) {
            latches.release();
            const bar = root.querySelector<HTMLElement>("#keybar");
            if (bar) {
              updateKeyBarLatches(bar, latches.snapshot());
            }
          }
          callbacks.onInput(bytes);
        },
        // xterm's binary input is mouse reports: like string reports they
        // go out unchanged, even watch-only.
        onBinaryInput: (data) => {
          callbacks.onInput(binaryBytes(data));
        },
        onFollowChange: () => controls?.syncLatest(),
      });
      terminalView.mount(pane, cols, rows);
      // A fresh mount (first open or reconnect) lands on the tail, even when
      // the grid matches and no resize follows.
      terminalView.pinToBottom();
      // The guest's own size and selection, and the copy float: rewired on
      // every mount, while the grid stays the host's.
      controls?.terminalMounted();
      // As the owner's: a fine pointer takes focus once on attach, after
      // xterm is open; a touch device waits for the first tap instead.
      if (pointerIsFine()) {
        const attached = terminalView;
        void attached.ready().then(() => {
          if (terminalView === attached) {
            attached.focus();
          }
        });
      }
    },
    writeTerminal: (data: Uint8Array) => {
      terminalView?.write(data);
    },
    clearTerminal: () => {
      terminalView?.clear();
    },
    setSessionStatus: (status: string | null) => {
      const badge = root.querySelector<HTMLElement>("#guest-exit");
      if (badge && route === "session") {
        badge.textContent = status ?? "";
        badge.hidden = status === null;
      }
    },
    setConnectionState: (state: string) => {
      connectionState = state;
      if (route === "session") {
        patchHeader();
      } else {
        repaint();
      }
    },
    setLogin: (name: string | null) => {
      login = name;
      if (route === "session") {
        patchHeader();
      } else {
        repaint();
      }
    },
    setSignOutError: (message: string | null) => {
      signOutError = message;
      if (route === "session") {
        patchHeader();
        if (message !== null) {
          // The menus hold the session view's only sign-out controls, so
          // a failure opens them rather than hiding its text — as the
          // owner's. The topbar menu serves the phone, the session-bar
          // menu the computer layout.
          const details = root.querySelector<HTMLDetailsElement>("#account");
          if (details !== null && !details.open) {
            details.open = true;
          }
          const menu = root.querySelector<HTMLElement>("#guest-menu");
          const settings = root.querySelector<HTMLElement>("#guest-settings");
          if (menu && settings) {
            menu.hidden = false;
            settings.setAttribute("aria-expanded", "true");
          }
        }
      } else {
        repaint();
      }
    },
  };
}
