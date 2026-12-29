// SPDX-License-Identifier: Apache-2.0
// The session route: the terminal view, the key bar with its one-shot
// Ctrl/Shift latches, the copy float, the terminal controls and the
// uploads tray. The shell owns render() and the route; this module owns
// everything else the open session needs, through hooks the shell
// provides. Split out of app.ts to keep the shell a readable size.

import { icon } from "./icons-dom.js";
import { updateKeyBarLatches } from "./keys.js";
import { bindKeyBar } from "./keybar-bind.js";
import {
  confirmPasteLines,
  insertPaste,
  openPasteBox,
  readClipboardText,
} from "./paste-text.js";
import {
  binaryBytes,
  isTerminalReport,
  ModifierLatches,
  textBytesWithModifiers,
} from "./modifiers.js";
import type { CatalogStore } from "./catalog.js";
import { micVisible } from "./dictation.js";
import { SessionDictation, termDictateHtml } from "./session-dictate.js";
import { SessionClose } from "./session-close.js";
import { SessionLoadingHive } from "./session-loading.js";
import { convergeOpenSessionName, pageVisible, type SessionStore } from "./sessions.js";
import type { ShelfHandle } from "./shelf-controller.js";
import { esc } from "./sheet.js";
import { followKeyboard, openPhoneKeyboard } from "./phone-keyboard.js";
import { armOwnerSelect, wireControlFocus } from "./session-select.js";
import { TerminalView } from "./terminal.js";
import type { TerminalFactory } from "./terminal.js";
import {
  latestHidden,
  termControlsHtml,
  termLatestHtml,
  wireTermControls,
} from "./term-controls.js";
import type { TermControls } from "./term-controls.js";
import { pointerIsFine } from "./terminal-prefs.js";
import { termCopyFloatHtml, wireCopyFloat } from "./term-copy.js";
import type { AttachPending } from "./attach-pending.js";
import { mountUploads } from "./upload-view.js";
import type { UploadView } from "./upload-view.js";

export interface SessionRouteCallbacks {
  /** Key-bar bytes with the latches applied; the route owns the latches. */
  onKeyPress: (bytes: Uint8Array) => void;
  /** Phone-keyboard bytes with the latches applied. */
  onTerminalInput: (bytes: Uint8Array) => void;
  /** Dictation: send a recording (transcribe parts) / drop an in-flight one. */
  onTranscribe?: (req: string, mime: string, dataB64: string) => boolean;
  onTranscribeCancel?: (req: string) => boolean;
  /**
   * The device asserts its PTY size for the open session (send
   * resize{id,cols,rows}): the cols × rows that fit this device's panel.
   * Fires on every terminal mount and (debounced) whenever the panel
   * changes, and again after a foreign size on the next tap, key or
   * button press.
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
  /** Open the quick prompts sheet (shell-owned); the Quick tool taps it. */
  openQuickPrompts?: () => void;
  /** Open the copy sheet over the terminal's buffer text. */
  openCopy: (bufferText: (maxLines: number) => string) => void;
}

export interface SessionRouteDeps {
  terminalFactory: TerminalFactory;
  /** The session shelf; without it (or without the feature) no UI. */
  shelf: ShelfHandle | null;
  /** The session list: opening a session clears its owner notification. */
  store?: SessionStore;
  /** The host catalog: its quick_prompts flag gates the Quick tool. */
  catalog?: CatalogStore | null;
  /** Guests never see the mic; the owner shell leaves this unset. */
  guest?: boolean;
  /** The one attachment path: finished uploads and attach taps queue here. */
  attachments?: AttachPending;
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
  private readonly attachments: AttachPending | null;
  private readonly store: SessionStore | undefined;
  private readonly catalog: CatalogStore | null;
  private readonly guest: boolean;
  private unsubscribeCatalog: (() => void) | null = null;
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
  private keyBarDispose: (() => void) | null = null;
  private termControls: TermControls | null = null;
  private readonly dictate: SessionDictation;
  // The open session has exited: its text is held in the bar, not typed in.
  private exited = false;
  private paneTapDispose: (() => void) | null = null;
  private uploadView: UploadView | null = null;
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
    this.attachments = deps.attachments ?? null;
    this.store = deps.store;
    // The Quick tool shows only when the host offers quick prompts and this
    // person may write; a catalog that lands later re-syncs the button.
    this.catalog = deps.catalog ?? null;
    this.guest = deps.guest ?? false;
    this.unsubscribeCatalog = this.catalog?.subscribe(() => this.syncQuickTool()) ?? null;
    this.closer = new SessionClose({
      // The Close button lives in the shared swipe chrome above the
      // session host, so the closer reads the chrome root (which falls
      // back to the session root outside the swipe layout).
      root: () => this.chromeRoot(),
      onKill: (req) => this.callbacks.onKill(req),
      exitText: (text) => this.exitText(text),
    });
    this.callbacks = callbacks;
    this.hooks = hooks;
    this.dictate = new SessionDictation({
      send: (req, mime, dataB64) => this.callbacks.onTranscribe?.(req, mime, dataB64) ?? false,
      cancel: (req) => this.callbacks.onTranscribeCancel?.(req) ?? false,
      insert: (text) => this.insertDictated(text),
      openId: () => this.sessionId,
      allowed: () => this.dictateAllowed(),
      isLive: (id) => id === this.sessionId && !this.exited,
    });
  }

  /** The open session's id, if the route holds one. */
  get openId(): string | null { return this.sessionId; }

  /** True while the open session's terminal is attached (it can take text). */
  get isAttached(): boolean { return this.attached; }

  /** The open session's display name. */
  get openName(): string { return this.sessionName; }

  /** True for a guest's route: a guest may watch, never type an attachment. */
  get isGuest(): boolean { return this.guest; }

  /** Enter the route for one session; the shell paints after. */
  open(id: string, name: string): void {
    // Switching sessions detaches the old one first. The first attach
    // waits for render(): the snapshot must not arrive before the
    // terminal exists. Hidden pages wait for the show instead.
    this.detachNow();
    this.exited = false;
    this.sessionId = id;
    this.sessionName = name;
    globalThis.document.addEventListener("visibilitychange", this.onVisibility);
  }

  /** Leaving the route: the widgets go and no session stays open. */
  leave(): void {
    this.teardown();
    // Teardown first: its release goes out while still attached.
    this.detachNow();
    this.dictate.onLeave();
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
    // A fine pointer opens with the keyboard in the terminal; touch waits
    // for the first tap instead.
    if (pointerIsFine()) {
      this.terminalView?.focus();
    }
    this.callbacks.onAttach(id);
    // The attach event is the moment queued text may be typed: finished
    // uploads queue first, then every waiting attachment of this session goes.
    this.uploadView?.render();
    this.attachments?.flush(id);
    this.uploadView?.render();
  }

  private detachNow(): void {
    // Any detach (switch, hide, leave) stops the microphone and drops the recording.
    this.dictate.discardRecording();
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
      <span class="session-exit" id="session-exit" hidden></span>
      <div class="term-stage">
        <div class="term-pane" id="term-pane"></div>${termDictateHtml()}${termLatestHtml()}${termCopyFloatHtml()}
      </div>
      ${termControlsHtml(this.quickAllowed(), this.dictateAllowed())}
      <div class="upload-tray" id="upload-tray" hidden></div>
      <div class="keybar" id="keybar"></div>
    </${frame}>`;
    this.hooks.wireBanner();
    this.loading.mount(this.root, "connecting", "Attaching…");
    // A tap on a control is not typing: the phone keyboard stays closed,
    // and a fine pointer takes the focus back unless a sheet opened. One
    // delegated listener covers the whole session view and goes with
    // teardown.
    this.dropFocusDispose = wireControlFocus(this.root, () => this.terminalView);
    const controls = wireTermControls({
      root: this.root,
      sessionId: () => this.sessionId,
      terminalView: () => this.terminalView,
      onControlSize: (cols, rows) => this.callbacks.onControlSize(cols, rows),
      onReleaseSize: () => this.callbacks.onReleaseSize(),
      onLocalSize: (cols, rows) => this.resizeLocalTerminal(cols, rows),
      refit: () => this.terminalView?.refit(),
      onBuilder: () => this.openBuilder(),
      onQuick: () => this.openQuickPrompts(),
      onCopy: () => this.openCopy(),
      onPaste: () => {
        void this.pasteFromClipboard();
      },
      onDictate: () => this.dictate.tap(),
    });
    this.termControls = controls;
    this.dictate.bind(this.root);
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
    this.uploadView =
      this.shelf && this.attachments
        ? mountUploads({
            root: this.root,
            shelf: this.shelf,
            sessionId: () => this.sessionId,
            origin: "session",
            attachments: this.attachments,
            typeText: (text) => this.callbacks.onKeyPress(new TextEncoder().encode(text)),
            bracketedPasteOn: () => this.terminalView?.bracketedPasteOn() ?? false,
          })
        : null;
    const bar = this.root.querySelector<HTMLElement>("#keybar");
    if (bar) {
      this.keyBarDispose?.();
      this.keyBarDispose = bindKeyBar({
        bar,
        latches: this.latches,
        send: (bytes) => this.callbacks.onKeyPress(bytes),
        terminal: () => this.terminalView,
        focusForLatch: () => this.focusTerminalForLatch(),
        appCursorOn: () => this.terminalView?.appCursorOn() ?? false,
        // A key re-asserts this device's size after a foreign one (and is
        // a no-op otherwise) before it goes out.
        admit: () => {
          this.termControls?.assertNow();
          return true;
        },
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
    if (detail !== "connected") {
      this.dictate.discardRecording();
    }
    this.loading.setStatus(detail, this.root);
  }

  teardown(): void {
    this.loading.drop();
    this.closer.reset();
    // Leaving the view stops any dictation in flight: the mic releases
    // and nothing is sent.
    this.keyboardDispose?.();
    this.keyboardDispose = null;
    this.keyBarDispose?.();
    this.keyBarDispose = null;
    this.dictate.unbind();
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
    this.sessionCols = 0;
    this.sessionRows = 0;
  }

  dispose(): void {
    this.unsubscribeCatalog?.();
    this.unsubscribeCatalog = null;
    this.teardown();
    this.detachNow();
    this.dictate.onLeave();
    globalThis.document.removeEventListener("visibilitychange", this.onVisibility);
  }

  openBuilder(): void {
    if (this.hooks.route() !== "session") {
      return;
    }
    this.hooks.openBuilder();
  }

  /** The Quick tool: the host offers quick prompts and this person may write. */
  private quickAllowed(): boolean {
    return this.catalog?.quickPrompts === true && !this.guest;
  }

  private syncQuickTool(): void {
    const button = this.root.querySelector<HTMLButtonElement>("#term-quickinput");
    if (button) {
      button.hidden = !this.quickAllowed();
    }
    const dictateButton = this.root.querySelector<HTMLButtonElement>("#term-dictate");
    if (dictateButton) {
      dictateButton.hidden = !this.dictateAllowed();
    }
  }

  private dictateAllowed(): boolean {
    return micVisible(this.catalog?.stt === true, this.guest);
  }

  handleTranscribed(req: string, text: string): boolean {
    return this.dictate.handleTranscribed(req, text);
  }

  handleDictationError(message: string, req: string | null): boolean {
    return this.dictate.handleError(req, message);
  }

  openQuickPrompts(): void {
    if (this.hooks.route() !== "session" || !this.quickAllowed()) {
      return;
    }
    this.hooks.openQuickPrompts?.();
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
        // Typed input re-asserts this device's size before it goes out.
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
      // Binary input is mouse reports: never typing, sent unchanged.
      onBinaryInput: (data) => { this.termControls?.assertNow(); this.callbacks.onTerminalInput(binaryBytes(data)); },
      onFollowChange: () => this.syncLatest(),
    });
    this.terminalView = view;
    // A fine pointer drag-selects through the owner's terminal, as a
    // guest's does; clicks and the wheel still reach the program.
    armOwnerSelect(view);
    view.mount(pane, cols, rows);
    // A fresh mount lands on the tail, even when the grid matches.
    view.pinToBottom();
    // The selection float follows this mount: a remount rewires it.
    this.copyFloatDispose?.();
    this.copyFloatDispose = null;
    const floatButton = this.root.querySelector<HTMLButtonElement>("#term-copy-float");
    if (floatButton) {
      this.copyFloatDispose = wireCopyFloat(floatButton, view);
    }
    // A fine pointer focuses once on attach; touch waits for the first tap.
    if (pointerIsFine()) {
      void view.ready().then(() => {
        // Never yank focus out of a control the user claimed since attach
        // (the session menu, a sheet, the hamburger): the late ready can
        // land after the menu opened and would steal Escape's return
        // focus. Focus from the body, from inside the pane itself, or
        // from a terminal control that opens nothing (Keys, zoom): a
        // control tap before xterm opened would otherwise leave focus on
        // the button when ready lands.
        if (this.terminalView !== view) {
          return;
        }
        if (this.root.querySelector(".sheet-overlay") !== null || document.querySelector(".sheet-overlay") !== null) {
          return;
        }
        const active = document.activeElement;
        if (
          active === null ||
          active === document.body ||
          pane.contains(active) ||
          (active instanceof Element && active.closest(".term-controls, #term-latest, #term-copy-float") !== null)
        ) {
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
    this.exited = true;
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

  /** The chrome's close button: the two-tap confirm the closer owns. */
  tapClose(): void {
    this.closer.tap();
  }

  /** The store changed while the session shows: converge its name. */
  storeUpdated(store: SessionStore): void {
    if (this.sessionId !== null) {
      this.sessionName = convergeOpenSessionName(this.chromeRoot(), store, this.sessionId, this.sessionName);
    }
  }

  /** The title lives in the shared chrome now, outside the session host. */
  private chromeRoot(): HTMLElement {
    if (typeof this.root.closest === "function") {
      const chrome = this.root.closest("#swipe-session-view");
      if (chrome instanceof HTMLElement) {
        return chrome;
      }
    }
    return this.root;
  }

  refitTerminal(): void { this.terminalView?.refit(); }

  /** The shelf changed while the session pane shows: the tray repaints. */
  shelfUpdated(): void {
    if (!this.paneVisible) {
      return;
    }
    this.uploadView?.render();
  }

  private openCopy(): void {
    if (this.hooks.route() !== "session") {
      return;
    }
    this.hooks.openCopy((maxLines) => this.terminalView?.bufferText(maxLines) ?? "");
  }

  // Dictated text goes in exactly as a paste does, with no carriage return.
  private insertDictated(text: string): void {
    const bracketed = this.terminalView?.bracketedPasteOn() ?? false;
    insertPaste(text, bracketed, () => confirmPasteLines(text), (chunk) => this.callbacks.onKeyPress(new TextEncoder().encode(chunk)));
  }

  // The toolbar's Paste button: the clipboard through the input frame with no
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
    this.latestButton.hidden = latestHidden(
      this.terminalView?.isFollowing ?? true,
      this.terminalView?.isAlternate ?? false,
      this.terminalView?.pendingUpSteps ?? 0,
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
