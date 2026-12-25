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
import { renderTopbar, wireAccount } from "./chrome.js";
import { rememberGuestReturn } from "./entry-path.js";
import { syncHeaderFondo } from "./fondo.js";
import { REMOTE_FOOTER } from "./footer.js";
import { icon } from "./icons-dom.js";
import { renderKeyBar, updateKeyBarLatches } from "./keys.js";
import {
  isTerminalReport,
  keyBytesWithModifiers,
  ModifierLatches,
  textBytesWithModifiers,
} from "./modifiers.js";
import { SessionStore, renderSessions } from "./sessions.js";
import { dropIdleFocus, followKeyboard, openPhoneKeyboard } from "./phone-keyboard.js";
import {
  confirmPasteLines,
  insertPaste,
  openPasteBox,
  readClipboardText,
} from "./paste-text.js";
import { TermCopySheet, termCopyFloatHtml, wireCopyFloat } from "./term-copy.js";
import { TerminalView, createXtermHandle } from "./terminal.js";
import type { TerminalFactory } from "./terminal.js";
import { pointerIsFine } from "./terminal-prefs.js";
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
}

type GuestRoute = "signin" | "invalid" | "invite" | "connecting" | "forbidden" | "list" | "session";

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function createGuestView(
  root: HTMLElement,
  store: SessionStore,
  callbacks: GuestViewCallbacks,
  deps?: GuestViewDeps,
): GuestView {
  const terminalFactory = deps?.terminalFactory ?? createXtermHandle;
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
  let copyFloatDispose: (() => void) | null = null;
  let dropFocusDispose: (() => void) | null = null;
  let keyboardDispose: (() => void) | null = null;
  const termCopy = new TermCopySheet();
  const latches = new ModifierLatches();

  function header(): string {
    return renderTopbar({
      login,
      hostLabel: "",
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
    dropFocusDispose?.();
    dropFocusDispose = null;
    copyFloatDispose?.();
    copyFloatDispose = null;
    termCopy.close();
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

  // The toolbar's Paste button, like the owner's: clipboard text through
  // the input frame with no carriage return, or the hand-paste box when
  // the browser refuses. Watch-only guests never reach it.
  async function pasteFromClipboard(): Promise<void> {
    const bracketed = (): boolean => terminalView?.bracketedPasteOn() ?? false;
    const write = (text: string): void => {
      if (!readOnly) {
        callbacks.onInput(new TextEncoder().encode(text));
      }
    };
    const text = await readClipboardText();
    if (text === null) {
      // The hand paste into the box is the confirmation itself.
      openPasteBox(root, { bracketed, confirm: () => true, write });
      return;
    }
    insertPaste(text, bracketed(), () => confirmPasteLines(text), write);
  }

  function paintSession(): void {
    route = "session";
    document.title = sessionTitle(sessionName === "" ? sessionId : sessionName);
    teardownSessionWidgets();
    latches.release();
    root.innerHTML = `
    ${header()}
    <main class="session-view">
      <div class="session-bar">
        <button type="button" id="session-back" aria-label="Back to sessions">←</button>
        <span class="session-title">${esc(sessionName || sessionId)}</span>
        <span class="session-exit" id="guest-exit" hidden></span>
        <button type="button" id="term-copy" aria-label="Copy text" title="Copy text from the terminal">${icon("copy")}</button>
        <button type="button" id="term-paste" aria-label="Paste text" title="Paste text"${readOnly ? " hidden" : ""}>${icon("clipboardPaste")}</button>
      </div>
      <div class="term-stage">
        <div class="term-pane" id="term-pane">
          <p class="term-placeholder">Attaching…</p>
        </div>${termCopyFloatHtml()}
      </div>
      <div class="keybar" id="keybar"${readOnly ? " hidden" : ""}></div>
    </main>
    ${REMOTE_FOOTER}`;
    wireChrome();
    // A tap on any control button is not typing: it drops an idle focus
    // so the phone keyboard stays closed. One delegated listener covers
    // the whole session view and goes with teardown.
    const onControlClick = (ev: Event): void => {
      const target = ev.target;
      if (!(target instanceof Element)) {
        return;
      }
      if (target.closest(".term-controls button, #term-latest, #term-copy-float") === null) {
        return;
      }
      if (terminalView) {
        dropIdleFocus(terminalView);
      }
    };
    root.addEventListener("click", onControlClick);
    dropFocusDispose = () => root.removeEventListener("click", onControlClick);
    root.querySelector("#session-back")?.addEventListener("click", () => callbacks.onLeaveSession());
    // Read-only viewing copies too: the guest already sees this text.
    root.querySelector("#term-copy")?.addEventListener("click", () => {
      if (route === "session") {
        termCopy.open(root, { bufferText: (maxLines) => terminalView?.bufferText(maxLines) ?? "" });
      }
    });
    root.querySelector("#term-paste")?.addEventListener("click", () => {
      if (!readOnly) {
        void pasteFromClipboard();
      }
    });
    const bar = root.querySelector<HTMLElement>("#keybar");
    if (bar) {
      renderKeyBar(bar, (def) => {
        if (readOnly) {
          return;
        }
        if (def.id === "ctrl") {
          const armed = latches.toggleCtrl();
          updateKeyBarLatches(bar, latches.snapshot());
          if (armed) {
            focusTerminalForLatch();
          }
          return;
        }
        if (def.id === "shift") {
          const armed = latches.toggleShift();
          updateKeyBarLatches(bar, latches.snapshot());
          if (armed) {
            focusTerminalForLatch();
          }
          return;
        }
        const bytes = keyBytesWithModifiers(def.id, latches.snapshot());
        latches.release();
        updateKeyBarLatches(bar, latches.snapshot());
        if (terminalView) {
          dropIdleFocus(terminalView);
        }
        callbacks.onInput(bytes);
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
  }

  store.subscribe(() => {
    if (route === "list") {
      paintList();
    }
  });

  return {
    showSignIn: () => paintSignIn(false),
    setReadOnly: (next: boolean) => {
      readOnly = next;
      // On the session route the terminal stays: only the key bar hides.
      // Anywhere else the next paint carries it.
      if (route === "session") {
        const bar = root.querySelector<HTMLElement>("#keybar");
        if (bar) {
          bar.hidden = readOnly;
        }
        const paste = root.querySelector<HTMLButtonElement>("#term-paste");
        if (paste) {
          paste.hidden = readOnly;
        }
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
      });
      terminalView.mount(pane, cols, rows);
      // A fresh mount (first open or reconnect) lands on the tail, even when
      // the grid matches and no resize follows.
      terminalView.pinToBottom();
      // As the owner's float: rewired on every mount.
      copyFloatDispose?.();
      copyFloatDispose = null;
      const floatButton = root.querySelector<HTMLButtonElement>("#term-copy-float");
      if (floatButton) {
        copyFloatDispose = wireCopyFloat(floatButton, terminalView);
      }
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
          // The menu holds the session view's only sign-out control, so a
          // failure opens it rather than hiding its text — as the owner's.
          const details = root.querySelector<HTMLDetailsElement>("#account");
          if (details !== null && !details.open) {
            details.open = true;
          }
        }
      } else {
        repaint();
      }
    },
  };
}
