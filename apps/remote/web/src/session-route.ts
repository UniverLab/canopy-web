// SPDX-License-Identifier: Apache-2.0
// The session route: the terminal view, the key bar with its one-shot
// Ctrl/Shift latches, the copy float, the terminal controls, the uploads
// tray and the Files badge. The shell owns render() and the route; this
// module owns everything else the open session needs, through hooks the
// shell provides. Split out of app.ts to keep the shell a readable size.

import { icon, mountMorphSlot, type RemoteIconName, type MorphSlot } from "./icons-dom.js";
import { renderKeyBar, updateKeyBarLatches } from "./keys.js";
import {
  confirmPasteLines,
  insertPaste,
  openPasteBox,
  readClipboardText,
} from "./paste-text.js";
import {
  isTerminalReport,
  keyBytesWithModifiers,
  ModifierLatches,
  textBytesWithModifiers,
} from "./modifiers.js";
import type { CatalogStore } from "./catalog.js";
import { SessionClose } from "./session-close.js";
import { SessionLoadingHive } from "./session-loading.js";
import { convergeOpenSessionName, pageVisible, type SessionStore } from "./sessions.js";
import type { ShelfHandle } from "./shelf-controller.js";
import { esc } from "./sheet.js";
import { dropIdleFocus, followKeyboard, openPhoneKeyboard } from "./phone-keyboard.js";
import { TerminalView } from "./terminal.js";
import type { TerminalFactory } from "./terminal.js";
import { QuickInputBar } from "./quick-input.js";
import {
  latestHidden,
  termControlsHtml,
  termLatestHtml,
  termSizeHtml,
  wireTermControls,
} from "./term-controls.js";
import type { TermControls } from "./term-controls.js";
import { pointerIsFine } from "./terminal-prefs.js";
import { termCopyFloatHtml, wireCopyFloat } from "./term-copy.js";
import { mountUploads } from "./upload-view.js";
import type { UploadView } from "./upload-view.js";

export interface SessionRouteCallbacks {
  /** Key-bar bytes with the latches applied; the route owns the latches. */
  onKeyPress: (bytes: Uint8Array) => void;
  /** Phone-keyboard bytes with the latches applied. */
  onTerminalInput: (bytes: Uint8Array) => void;
  /**
   * The device asserts its PTY size for the open session (send
   * resize{id,cols,rows}): the cols × rows that fit this device's panel.
   * Fires on every terminal mount and (debounced) whenever the panel
   * changes, and again after a foreign size on the next tap, key or
   * slider move.
   */
  onControlSize: (cols: number, rows: number) => void;
  /** Leaving the session: release the asserted size back to the host. */
  onReleaseSize: () => void;
  /**
   * The Close button's second tap: send kill{req,id} for the open
   * session. False when nothing went out — the route says "Not
   * connected" and re-arms the confirm.
   */
  onKill: (req: string) => boolean;
  /** The quick bar's Send: one line exactly as typed; absent without a channel. */
  onSendTyped?: (text: string) => boolean;
  /** The quick bar's mic: a transcribe frame for the host's BYO STT. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
  onLeaveSession: () => void;
  /** The route mounted on a visible page: send attach for the open session. */
  onAttach: (id: string) => void;
  /** The route unmounted or the page hid: send detach for the open session. */
  onDetach: (id: string) => void;
}

export interface SessionRouteHooks {
  header: () => string;
  banner: () => string;
  wireBanner: () => void;
  /** The shell's current route name ("sessions", "session", …). */
  route: () => string;
  /** Open the prompt builder sheet (shell-owned dialogs). */
  openBuilder: () => void;
  /** Open the copy sheet over the terminal's buffer text. */
  openCopy: (bufferText: (maxLines: number) => string) => void;
}

export interface SessionRouteDeps {
  terminalFactory: TerminalFactory;
  /** The session shelf; without it (or without the feature) no UI. */
  shelf: ShelfHandle | null;
  /** The session list: opening a session clears its owner notification. */
  store?: SessionStore;
  /** The host catalog: its stt flag gates the quick bar's mic. */
  catalog?: CatalogStore | null;
  /** Guests never see the mic; the owner shell leaves this unset. */
  guest?: boolean;
}

export class SessionRoute {
  private root: HTMLElement;
  // The pre-swipe root: setHost points render into the session pane, and
  // leave() points it back, so the route never paints a nested main into
  // the fullscreen session view the phone suites measure.
  private readonly home: HTMLElement;
  // True while render() paints into the swipe pane's host: the host's own
  // main carries the session-view frame, so the route renders its body
  // bare instead of nesting a second main inside it.
  private embedded = false;
  private readonly terminalFactory: TerminalFactory;
  private readonly shelf: ShelfHandle | null;
  private readonly store: SessionStore | undefined;
  private readonly quickBar: QuickInputBar;
  private readonly callbacks: SessionRouteCallbacks;
  private readonly hooks: SessionRouteHooks;
  // The one-shot Ctrl/Shift latches for the open session, released on
  // every consumed key and every session render.
  private readonly latches = new ModifierLatches();
  private sessionId: string | null = null;
  private sessionName = "";
  private sessionCols = 0;
  private sessionRows = 0;
  private terminalView: TerminalView | null = null;
  private latestButton: HTMLButtonElement | null = null;
  private copyFloatDispose: (() => void) | null = null;
  private dropFocusDispose: (() => void) | null = null;
  private keyboardDispose: (() => void) | null = null;
  private termControls: TermControls | null = null;
  private paneTapDispose: (() => void) | null = null;
  private uploadView: UploadView | null = null;
  // The Files button's folder: open while the sheet is up.
  private shelfIcon: MorphSlot | null = null;
  // The one-shot spawn confirmation: set by sheetSpawned, consumed by the
  // session view's first render, so it shows exactly once.
  private spawnFlash: string | null = null;
  // The Close button's two-tap confirm and the kill{req} in flight.
  private readonly closer: SessionClose;
  private loading = new SessionLoadingHive();
  // Attached while the route is mounted on a visible page; a show
  // re-attaches through one coalesced timer so quick hide/show toggles
  // send a single attach.
  private attached = false;
  private attachTimer: ReturnType<typeof setTimeout> | null = null;
  // The swipe panes hide the session without leaving it: hidden detaches
  // (only the visible session stays attached), shown re-attaches.
  private paneVisible = true;
  constructor(
    root: HTMLElement,
    deps: SessionRouteDeps,
    callbacks: SessionRouteCallbacks,
    hooks: SessionRouteHooks,
  ) {
    this.root = root;
    this.home = root;
    this.terminalFactory = deps.terminalFactory;
    this.shelf = deps.shelf;
    this.store = deps.store;
    // The quick input above the keybar: its bar owns the pinned-open
    // state, so a tap pins it open or shut across renders.
    this.quickBar = new QuickInputBar({
      catalog: deps.catalog ?? null,
      guest: deps.guest ?? false,
      onSend: (text) => {
        this.termControls?.assertNow();
        return this.callbacks.onSendTyped?.(text) ?? false;
      },
      onTranscribe: (req, mime, dataB64) => this.callbacks.onTranscribe?.(req, mime, dataB64) ?? false,
    });
    this.closer = new SessionClose({
      root: () => this.root,
      onKill: (req) => this.callbacks.onKill(req),
      exitText: (text) => this.exitText(text),
    });
    this.callbacks = callbacks;
    this.hooks = hooks;
  }

  /** The open session's id, if the route holds one. */
  get openId(): string | null {
    return this.sessionId;
  }

  /** The open session's display name. */
  get openName(): string {
    return this.sessionName;
  }

  /** Enter the route for one session; the shell paints after. */
  open(id: string, name: string): void {
    // Opening clears the owner's badge: the user has seen it. The shell
    // clears it too; both are idempotent.
    this.store?.clearNotify(id);
    // Switching sessions detaches the old one first. The first attach
    // waits for render(): the snapshot must not arrive before the
    // terminal exists. Hidden pages wait for the show instead.
    this.detachNow();
    this.sessionId = id;
    this.sessionName = name;
    globalThis.document.addEventListener("visibilitychange", this.onVisibility);
  }

  /** Leaving the route: the widgets go and no session stays open. */
  leave(): void {
    this.teardown();
    // Teardown first: its release goes out while still attached.
    this.detachNow();
    globalThis.document.removeEventListener("visibilitychange", this.onVisibility);
    this.sessionId = null;
    this.paneVisible = true;
    // Back to the shell root for the next route: the swipe host it
    // pointed at belongs to a layout the next render replaces.
    this.root = this.home;
    this.embedded = false;
  }

  /** The swipe panes host the route now: render into it, not the old root. */
  setHost(host: HTMLElement): void {
    this.root = host;
    this.embedded = true;
  }

  /**
   * The graphs pane shows instead of the session: hidden detaches at
   * once, shown re-attaches through the coalesced timer. A no-op while
   * no session is open or the flag already matches.
   */
  setPaneVisible(visible: boolean): void {
    if (visible === this.paneVisible) {
      return;
    }
    this.paneVisible = visible;
    if (this.sessionId === null) {
      return;
    }
    if (visible) {
      if (pageVisible()) {
        this.scheduleAttach();
      }
    } else {
      this.detachNow();
    }
  }

  // Hiding the page detaches at once; showing it re-attaches through the
  // coalesced timer, so two quick toggles send one attach.
  private readonly onVisibility = (): void => {
    if (this.sessionId === null) {
      return;
    }
    if (pageVisible()) {
      if (this.paneVisible) {
        this.scheduleAttach();
      }
    } else {
      this.detachNow();
    }
  };

  private scheduleAttach(): void {
    if (this.sessionId === null || this.attached || this.attachTimer !== null) {
      return;
    }
    this.attachTimer = globalThis.setTimeout(() => {
      this.attachTimer = null;
      this.attachNow();
    }, 0);
  }

  private attachNow(): void {
    const id = this.sessionId;
    if (id === null || this.attached) {
      return;
    }
    this.cancelAttach();
    this.attached = true;
    this.callbacks.onAttach(id);
  }

  private detachNow(): void {
    this.cancelAttach();
    const id = this.sessionId;
    if (id === null || !this.attached) {
      return;
    }
    this.attached = false;
    this.callbacks.onDetach(id);
  }

  private cancelAttach(): void {
    if (this.attachTimer !== null) {
      globalThis.clearTimeout(this.attachTimer);
      this.attachTimer = null;
    }
  }

  render(): void {
    this.teardown();
    this.latches.release();
    const flash = this.spawnFlash;
    this.spawnFlash = null;
    // Full screen while a session is open: no topbar, no footer — only the
    // conversation. Other routes keep their chrome, so leaving the session
    // brings it back. A failed or retrying connection still shows, as the
    // one-line strip the banner paints above the session bar.
    // Embedded in the swipe panes, the host's own main already carries
    // the session-view frame: render the body bare so the page never
    // holds two session views for the same session. The body keeps its
    // own class (never session-view) so unqualified lookups still match
    // exactly one view; every descendant rule reaches it through the
    // outer main.
    const frame = this.embedded ? "div" : "main";
    const frameClass = this.embedded ? "session-body" : "session-view";
    this.root.innerHTML = `
    <${frame} class="${frameClass}">
      ${this.hooks.banner()}
      ${flash === null ? "" : `<p class="flash-ok" role="status">${icon("check")}<span>${esc(flash)}</span></p>`}
      <div class="session-bar">
        <button type="button" id="session-menu" aria-label="Open session menu" aria-haspopup="dialog">${icon("menu")}</button>
        <button type="button" id="session-back" aria-label="Back to sessions">${icon("chevronLeft")}</button>
        <span class="session-title">${esc(this.sessionName)}</span>
        <span class="session-exit" id="session-exit" hidden></span>
        <button type="button" id="session-close" aria-label="Close session">${icon("x")}</button>
        <button type="button" id="session-files" hidden>
          <span class="icon-slot" id="session-files-icon" data-morph="shelf" aria-hidden="true">${icon("folder")}</span>
          <span>Files</span><span
          class="files-badge" id="session-files-badge" hidden
        ></span></button>
      </div>
      <div class="term-stage">
        <div class="term-pane" id="term-pane"></div>${termLatestHtml()}${termCopyFloatHtml()}
      </div>
      ${termControlsHtml()}
      <div class="upload-tray" id="upload-tray" hidden></div>
      ${this.quickBar.html()}
      <div class="keybar" id="keybar"></div>
      ${termSizeHtml(this.sessionId, this.terminalView?.ownedSize()?.cols ?? null)}
    </${frame}>`;
    this.hooks.wireBanner();
    this.loading.mount(this.root, "connecting", "Attaching…");
    // A tap on any control button is not typing either: it drops an idle
    // focus so the phone keyboard stays closed. One delegated listener
    // covers the whole session view and goes with teardown.
    const onControlClick = (ev: Event): void => {
      const target = ev.target;
      if (!(target instanceof Element)) {
        return;
      }
      if (target.closest(".term-controls button, #term-latest, #term-copy-float") === null) {
        return;
      }
      const view = this.terminalView;
      if (view) {
        dropIdleFocus(view);
      }
    };
    this.root.addEventListener("click", onControlClick);
    this.dropFocusDispose = () => this.root.removeEventListener("click", onControlClick);
    const filesIcon = this.root.querySelector<HTMLElement>("#session-files-icon");
    if (filesIcon) {
      this.shelfIcon = mountMorphSlot(filesIcon, "folder");
    }
    this.root.querySelector("#session-back")?.addEventListener("click", () => this.callbacks.onLeaveSession());
    this.root.querySelector("#session-close")?.addEventListener("click", () => this.closer.tap());
    // The Files sheet only exists behind hello.features "shelf"; the
    // button itself is rendered hidden and syncFilesBadge reveals it.
    this.root.querySelector("#session-files")?.addEventListener("click", () => {
      this.shelf?.open(this.root);
    });
    this.syncFilesBadge();
    const controls = wireTermControls({
      root: this.root,
      sessionId: () => this.sessionId,
      terminalView: () => this.terminalView,
      onControlSize: (cols, rows) => this.callbacks.onControlSize(cols, rows),
      onReleaseSize: () => this.callbacks.onReleaseSize(),
      onLocalSize: (cols, rows) => this.resizeLocalTerminal(cols, rows),
      onBuilder: () => this.openBuilder(),
      onCopy: () => this.openCopy(),
    });
    this.termControls = controls;
    // The quick input wires its toggle and bar after every render.
    this.quickBar.wire(this.root);
    // A tap on the terminal takes the size back after a foreign one (and
    // is a no-op otherwise): the pane outlives terminal remounts, so one
    // delegated listener covers the whole session view.
    const termPane = this.root.querySelector<HTMLElement>("#term-pane");
    if (termPane) {
      const onPaneTap = (): void => this.termControls?.assertNow();
      termPane.addEventListener("click", onPaneTap);
      this.paneTapDispose = () => termPane.removeEventListener("click", onPaneTap);
    }
    this.latestButton = controls.latestButton;
    // In fullscreen the latest button follows the pane's own scroll (see
    // latestHidden); the pane outlives terminal remounts on this route.
    this.root.querySelector("#term-pane")?.addEventListener("scroll", () => this.syncLatest(), { passive: true });
    this.uploadView = this.shelf
      ? mountUploads({
          root: this.root,
          shelf: this.shelf,
          sessionId: () => this.sessionId,
          typeText: (text) => this.callbacks.onKeyPress(new TextEncoder().encode(text)),
          bracketedPasteOn: () => this.terminalView?.bracketedPasteOn() ?? false,
        })
      : null;
    const bar = this.root.querySelector<HTMLElement>("#keybar");
    if (bar) {
      renderKeyBar(bar, (def) => {
        // A key re-asserts this device's size after a foreign one (and is
        // a no-op otherwise) before it goes out.
        this.termControls?.assertNow();
        // Paste is outside the latch path: the latches stay as they are
        // and the clipboard goes out through the input frame with no
        // carriage return, so the user reviews it before submitting.
        if (def.id === "paste") {
          void this.pasteFromClipboard();
          return;
        }
        // A latch toggles and shows pressed; a second tap releases it
        // without sending. Arming also focuses the terminal, in the same
        // tap, so the phone keyboard opens. Any other key goes out with
        // the latch applied, then the latch releases.
        if (def.id === "ctrl") {
          const armed = this.latches.toggleCtrl();
          updateKeyBarLatches(bar, this.latches.snapshot());
          if (armed) {
            this.focusTerminalForLatch();
          }
          return;
        }
        if (def.id === "shift") {
          const armed = this.latches.toggleShift();
          updateKeyBarLatches(bar, this.latches.snapshot());
          if (armed) {
            this.focusTerminalForLatch();
          }
          return;
        }
        const bytes = keyBytesWithModifiers(def.id, this.latches.snapshot());
        this.latches.release();
        updateKeyBarLatches(bar, this.latches.snapshot());
        const view = this.terminalView;
        if (view) {
          dropIdleFocus(view);
        }
        this.callbacks.onKeyPress(bytes);
      });
    }
    // The phone keyboard pins the session view to the visual viewport:
    // the terminal and the key bar stay above it while it is open.
    // Embedded, the view is an ancestor of the host (the swipe panes own
    // the main now), so look upward too; standalone, it renders inside.
    const main =
      this.root.querySelector<HTMLElement>("main.session-view") ??
      this.root.closest<HTMLElement>("main.session-view");
    const pane = this.root.querySelector<HTMLElement>("#term-pane");
    // The keyboard layout change reflows the panel: pin the tail with it,
    // so the last row stays visible above the keyboard and after it closes.
    this.keyboardDispose =
      main !== null && pane !== null
        ? followKeyboard(main, pane, () => this.terminalView?.pinToBottom())
        : null;
    // The terminal and widgets exist now, so the snapshot has somewhere
    // to paint. Idempotent through `attached`: re-renders are no-ops.
    // A hidden session pane never attaches: only the visible one does.
    if (this.sessionId !== null && pageVisible() && this.paneVisible) {
      this.attachNow();
    }
  }

  /** The shell's connection state while no terminal paints: quiet text only. */
  setLoadingStatus(detail: string): void {
    this.loading.setStatus(detail, this.root);
  }

  teardown(): void {
    this.loading.drop();
    this.closer.reset();
    // Leaving the view stops any dictation in flight: the mic releases
    // and nothing is sent.
    this.quickBar.dispose();
    this.keyboardDispose?.();
    this.keyboardDispose = null;
    this.termControls?.dispose();
    this.termControls = null;
    this.paneTapDispose?.();
    this.paneTapDispose = null;
    this.dropFocusDispose?.();
    this.dropFocusDispose = null;
    this.copyFloatDispose?.();
    this.copyFloatDispose = null;
    this.terminalView?.dispose();
    this.terminalView = null;
    this.latestButton = null;
    this.uploadView = null;
    this.shelfIcon?.destroy();
    this.shelfIcon = null;
    this.sessionCols = 0;
    this.sessionRows = 0;
  }

  dispose(): void {
    this.teardown();
    this.detachNow();
    globalThis.document.removeEventListener("visibilitychange", this.onVisibility);
  }

  openBuilder(): void {
    if (this.hooks.route() !== "session") {
      return;
    }
    this.hooks.openBuilder();
  }

  /**
   * A `transcribed` reply for the quick bar: true when it answers the
   * bar's pending request — the text lands in its textarea for review,
   * never in the terminal.
   */
  handleTranscribed(req: string, text: string): boolean {
    return this.quickBar.handleTranscribed(req, text);
  }

  /** An `error` reply matching the quick bar's pending transcribe request. */
  handleTranscribeError(req: string | null, message: string): boolean {
    return this.quickBar.handleError(req, message);
  }

  ensureTerminal(id: string, cols: number, rows: number): void {
    if (this.hooks.route() !== "session" || id !== this.sessionId) {
      return;
    }
    if (this.terminalView && cols === this.sessionCols && rows === this.sessionRows) {
      this.terminalView.pinToBottom();
      return;
    }
    this.teardownTerminal();
    const pane = this.root.querySelector<HTMLElement>("#term-pane");
    if (!pane) {
      return;
    }
    this.loading.drop();
    pane.replaceChildren();
    this.sessionCols = cols;
    this.sessionRows = rows;
    const view = new TerminalView(this.terminalFactory, {
      // Phone-keyboard keys honour the latches too: Ctrl+c sends 0x03,
      // then the latch releases and the bar shows it. xterm's own
      // reports (focus, cursor position, device attributes, mouse)
      // are not typing: they go out unchanged, leaving the latch
      // armed and the bar untouched — otherwise the focus-in report
      // from tapping the terminal would spend the latch first.
      onUserInput: (text) => {
        // Typed input re-asserts this device's size after a foreign one
        // (and is a no-op otherwise) before it goes out.
        this.termControls?.assertNow();
        if (isTerminalReport(text)) {
          this.callbacks.onTerminalInput(new TextEncoder().encode(text));
          return;
        }
        const bytes = textBytesWithModifiers(text, this.latches.snapshot());
        if (this.latches.hasLatch) {
          this.latches.release();
          const bar = this.root.querySelector<HTMLElement>("#keybar");
          if (bar) {
            updateKeyBarLatches(bar, this.latches.snapshot());
          }
        }
        this.callbacks.onTerminalInput(bytes);
      },
      onFollowChange: () => this.syncLatest(),
    });
    this.terminalView = view;
    view.mount(pane, cols, rows);
    // A fresh mount (first open or reconnect) lands on the tail, even when
    // the grid matches and no resize follows.
    view.pinToBottom();
    // The selection float follows this mount: a remount rewires it.
    this.copyFloatDispose?.();
    this.copyFloatDispose = null;
    const floatButton = this.root.querySelector<HTMLButtonElement>("#term-copy-float");
    if (floatButton) {
      this.copyFloatDispose = wireCopyFloat(floatButton, view);
    }
    // A fine pointer types straight into the session: focus once on
    // attach, after xterm is open. A touch device never auto-opens its
    // keyboard — the first tap on the pane focuses instead.
    if (pointerIsFine()) {
      void view.ready().then(() => {
        // Never yank focus out of a control the user claimed since attach
        // (the session menu, a sheet, the hamburger): the late ready can
        // land after the menu opened and would steal Escape's return
        // focus. Focus only from the body or from inside the pane itself.
        if (this.terminalView !== view) {
          return;
        }
        const active = document.activeElement;
        if (active === null || active === document.body || pane.contains(active)) {
          view.focus();
        }
      });
    }
    // A (re)mount re-asserts on every mount — the size that fits this
    // panel, never the snapshot's — so a reconnected session keeps the
    // size this device asked for.
    this.termControls?.reassert();
  }

  sessionResized(id: string, cols: number, rows: number): void {
    if (this.hooks.route() !== "session" || id !== this.sessionId) {
      return;
    }
    // The controls decide: an echo is ignored, a foreign size is followed
    // at the fitted scale with no answer back.
    if (this.termControls) {
      this.termControls.handleResized(cols, rows);
    } else {
      this.resizeLocalTerminal(cols, rows);
    }
  }

  writeTerminal(data: Uint8Array): void {
    this.terminalView?.write(data);
  }

  clearTerminal(): void {
    this.terminalView?.clear();
  }

  /** The terminal's drag selection, or "": a swipe never steals a selection. */
  hasSelection(): boolean {
    return (this.terminalView?.getSelection() ?? "") !== "";
  }

  showSessionExited(code: number): void {
    this.exitText(`exited (${code})`);
  }

  /**
   * An error frame matching the pending kill's req: the button re-arms
   * and the host's message lands on the exit badge. True when consumed.
   */
  killError(req: string | null, message: string): boolean {
    return this.closer.consumeError(req, message);
  }

  /** This device sent the kill whose session_removed just arrived. */
  wasKillPending(): boolean {
    return this.closer.takePending();
  }

  private exitText(text: string): void {
    const badge = this.root.querySelector<HTMLElement>("#session-exit");
    if (badge) {
      badge.textContent = text;
      badge.hidden = false;
    }
  }

  /** The one-shot spawn confirmation for the next render. */
  setSpawnFlash(text: string): void {
    this.spawnFlash = text;
  }

  /** The store changed while the session shows: converge its name. */
  storeUpdated(store: SessionStore): void {
    if (this.sessionId !== null) {
      this.sessionName = convergeOpenSessionName(this.root, store, this.sessionId, this.sessionName);
    }
  }

  /** The shelf changed while the session shows: badge and tray repaint. */
  shelfUpdated(): void {
    this.syncFilesBadge();
    this.uploadView?.render();
  }

  private openCopy(): void {
    if (this.hooks.route() !== "session") {
      return;
    }
    this.hooks.openCopy((maxLines) => this.terminalView?.bufferText(maxLines) ?? "");
  }

  // The key bar's Paste key: the clipboard through the input frame with no
  // carriage return. A refused clipboard opens the one-field box, whose
  // Insert runs the same rule.
  private async pasteFromClipboard(): Promise<void> {
    const bracketed = (): boolean => this.terminalView?.bracketedPasteOn() ?? false;
    const write = (text: string): void => {
      this.callbacks.onKeyPress(new TextEncoder().encode(text));
    };
    const text = await readClipboardText();
    if (text === null) {
      // The hand paste into the box is the confirmation itself.
      openPasteBox(this.root, { bracketed, confirm: () => true, write });
      return;
    }
    insertPaste(text, bracketed(), () => confirmPasteLines(text), write);
  }

  // The Files badge lives in the session bar; every shelf change either
  // patches it (session route) or repaints the list (sessions route). The
  // folder icon opens while the sheet is up and closes when it goes.
  private syncFilesBadge(): void {
    const button = this.root.querySelector<HTMLElement>("#session-files");
    if (!button) {
      return;
    }
    const enabled = this.shelf?.enabled() ?? false;
    button.hidden = !enabled;
    // A morph says the meaning changed; a repaint that leaves the sheet as
    // it was must not restart it.
    const next: RemoteIconName = (this.shelf?.isOpen() ?? false) ? "folderOpen" : "folder";
    if (this.shelfIcon !== null && this.shelfIcon.name !== next) {
      this.shelfIcon.to(next);
    }
    const badge = button.querySelector<HTMLElement>("#session-files-badge");
    if (!badge) {
      return;
    }
    const unseen = !enabled ? 0 : (this.shelf?.unseenTotal() ?? 0);
    badge.hidden = unseen === 0;
    badge.textContent = unseen === 0 ? "" : String(unseen);
  }

  // The local terminal takes a new grid in place (no remount, the
  // scrollback stays), and the route remembers it so a snapshot at that
  // size later does not remount either. The tail pins with every resize —
  // even a no-op one — so the last row stays visible after any size change.
  private resizeLocalTerminal(cols: number, rows: number): void {
    if (!this.terminalView) {
      return;
    }
    if (this.terminalView.resize(cols, rows)) {
      this.sessionCols = cols;
      this.sessionRows = rows;
    }
    this.terminalView.pinToBottom();
  }

  // Arming a latch focuses the terminal in the same tap: a phone only
  // opens its keyboard inside the user gesture. A terminal still behind
  // the font gate focuses once it opens, as a pane tap does; releasing a
  // latch never touches focus. Harmless with a mouse too.
  private focusTerminalForLatch(): void {
    const view = this.terminalView;
    if (!view) {
      return;
    }
    if (view.fitted) {
      openPhoneKeyboard(view);
      return;
    }
    void view.ready().then(() => {
      if (this.terminalView === view) {
        openPhoneKeyboard(view);
      }
    });
  }

  private syncLatest(): void {
    if (!this.latestButton) {
      return;
    }
    const pane = this.root.querySelector<HTMLElement>("#term-pane");
    this.latestButton.hidden = latestHidden(
      this.terminalView?.isFollowing ?? true,
      this.terminalView?.isAlternate ?? false,
      pane?.scrollTop ?? 0,
    );
  }

  // Remounting the terminal (a changed host size) drops the view only;
  // the rest of the session route stays painted around it.
  private teardownTerminal(): void {
    this.terminalView?.dispose();
    this.terminalView = null;
    this.sessionCols = 0;
    this.sessionRows = 0;
    if (this.latestButton) {
      this.latestButton.hidden = true;
    }
  }
}
