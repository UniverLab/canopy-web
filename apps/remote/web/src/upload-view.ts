// SPDX-License-Identifier: Apache-2.0
// The upload entry points and the tray above the key bar: the paperclip
// (created only when hello.features carries shelf_upload), the hidden
// file input behind it, drag-and-drop on the session pane, clipboard
// image paste, one cancelable progress row per file, the inline error a
// refused upload leaves (naming the file), and the Attach chip a finished
// upload shows. The state itself lives in the controller's UploadQueue.
// A session pane's finished upload is queued on AttachPending and written
// by it; a Files pane's finished upload waits on the shelf behind a chip.

import { icon } from "./icons-dom.js";
import { confirmPasteLines, insertPaste, readClipboardText } from "./paste-text.js";
import type { ShelfHandle } from "./shelf-controller.js";
import type { AttachPending, PendingAttachment } from "./attach-pending.js";
import { attachmentTextFor } from "./upload.js";
import type { UploadOrigin, UploadTaskView } from "./upload.js";

export interface UploadViewOptions {
  root: HTMLElement;
  shelf: ShelfHandle;
  /** The shelf an upload targets: the open session, or the host shelf. */
  sessionId: () => string | null;
  /** Where the upload was started: the session pane or the Files pane. */
  origin: UploadOrigin;
  /** The one attachment path. Absent where no session can take text (home). */
  attachments?: AttachPending;
  /** Files pane only: a finished file's chip was tapped; attach it to the session. */
  attachFile?: (id: string, path: string, mime: string | null) => void;
  /** Type text into the terminal through the key-byte path (pastes). */
  typeText: (text: string) => void;
  /** True while the session has bracketed paste on; read at paste time. */
  bracketedPasteOn?: () => boolean;
}

export interface UploadView {
  render: () => void;
}

function progressRow(task: UploadTaskView, shelf: ShelfHandle, render: () => void): HTMLElement {
  if (task.status === "error") {
    const row = document.createElement("p");
    row.className = "upload-error";
    row.dataset.uploadId = task.id;
    row.setAttribute("role", "alert");
    row.textContent = `${task.name}: ${task.error ?? "failed"}`;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "upload-retry";
    retry.setAttribute("aria-label", `Retry upload of ${task.name}`);
    retry.textContent = "Retry";
    retry.addEventListener("click", () => {
      shelf.retryUpload(task.id);
      render();
    });
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "upload-cancel";
    dismiss.setAttribute("aria-label", `Dismiss ${task.name}`);
    dismiss.innerHTML = icon("trash");
    dismiss.addEventListener("click", () => {
      shelf.cancelUpload(task.id);
      render();
    });
    row.append(retry, dismiss);
    return row;
  }
  const row = document.createElement("div");
  row.className = "upload-item";
  row.dataset.uploadId = task.id;
  const name = document.createElement("span");
  name.className = "upload-name";
  name.textContent = task.name;
  const bar = document.createElement("span");
  bar.className = "upload-bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", String(Math.round(task.progress * 100)));
  const fill = document.createElement("span");
  fill.className = "upload-fill";
  fill.style.width = `${Math.round(task.progress * 100)}%`;
  bar.append(fill);
  const pct = document.createElement("span");
  pct.className = "upload-pct";
  pct.textContent = `${Math.round(task.progress * 100)}%`;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "upload-cancel";
  cancel.setAttribute("aria-label", `Cancel upload of ${task.name}`);
  cancel.innerHTML = icon("trash");
  cancel.addEventListener("click", () => {
    shelf.cancelUpload(task.id);
    render();
  });
  row.append(name, bar, pct, cancel);
  return row;
}

/** The Attach chip: its tap runs `onTap`, the one attachment path. */
function attachChip(id: string, path: string, mime: string | null, onTap: () => void): HTMLElement {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "upload-attach";
  chip.dataset.uploadId = id;
  chip.textContent = `Attach ${path}`;
  chip.title = `Type “${attachmentTextFor(path, mime)}”`;
  chip.addEventListener("click", onTap);
  return chip;
}

/** Wire the session view's upload surfaces and paint the tray once. */
export function mountUploads(opts: UploadViewOptions): UploadView {
  const { root, shelf } = opts;
  const tray = root.querySelector<HTMLElement>("#upload-tray");

  const filesFrom = (list: FileList | null | undefined): File[] =>
    list === undefined || list === null ? [] : Array.from(list);

  /** A finished session-pane upload waits in its own session's queue. */
  const queueFinished = (attachments: AttachPending): void => {
    for (const task of shelf.uploads()) {
      if (task.status === "done" && !task.taken && task.origin === "session" && task.sessionId !== null) {
        attachments.queue(
          task.sessionId,
          task.id,
          task.path ?? task.name,
          task.hostPath !== null ? task.mime : null,
        );
      }
    }
  };

  const filesChip = (task: UploadTaskView): HTMLElement =>
    attachChip(task.id, task.path ?? task.name, task.hostPath !== null ? task.mime : null, () => {
      opts.attachFile?.(task.id, task.path ?? task.name, task.hostPath !== null ? task.mime : null);
      render();
    });

  const pendingChip = (entry: PendingAttachment): HTMLElement =>
    attachChip(entry.id, entry.path, entry.mime, () => {
      const open = opts.sessionId();
      if (open !== null) {
        opts.attachments?.flush(open);
      }
      render();
    });

  const render = (): void => {
    syncControls();
    if (!tray) {
      return;
    }
    const open = opts.sessionId();
    const attachments = opts.attachments;
    if (opts.origin === "session" && attachments !== undefined) {
      queueFinished(attachments);
      if (open !== null) {
        attachments.flush(open);
      }
    }
    const offered = open !== null && attachments?.offers(open) === true;
    tray.replaceChildren();
    for (const task of shelf.uploads()) {
      if (task.status !== "done") {
        tray.append(progressRow(task, shelf, render));
      } else if (opts.origin === "files" && !task.taken && task.origin === "files" && offered) {
        tray.append(filesChip(task));
      }
    }
    if (opts.origin === "session" && open !== null && offered && attachments !== undefined) {
      for (const entry of attachments.list(open)) {
        tray.append(pendingChip(entry));
      }
    }
    tray.hidden = tray.childElementCount === 0;
  };

  const start = (files: File[]): void => {
    if (files.length > 0 && shelf.uploadEnabled()) {
      shelf.startUploads(files, opts.sessionId(), opts.origin);
    }
  };

  let input: HTMLInputElement | null = null;

  const syncControls = (): void => {
    const controls = root.querySelector<HTMLElement>(".term-controls");
    if (!controls) {
      return;
    }
    // The computer layout re-parents the paperclip into the session bar
    // (the guest's desktop toolbar for guests), outside this root: every
    // lookup below spans those copies too, so a repaint after the move
    // never makes two.
    const barAttach =
      document.querySelector<HTMLElement>("#session-bar .bar-tools #term-attach") ??
      document.querySelector<HTMLElement>(".desktop-tools #term-attach");
    const enabled = shelf.uploadEnabled();
    if (!enabled) {
      root.querySelector("#term-attach")?.remove();
      barAttach?.remove();
      input?.remove();
      input = null;
      return;
    }
    let attach = root.querySelector<HTMLElement>("#term-attach");
    if (attach && barAttach && attach !== barAttach) {
      // A repaint made two: the bar's copy stays reachable, this one goes.
      attach.remove();
      attach = null;
    }
    if (!attach && !barAttach) {
      const button = document.createElement("button");
      button.type = "button";
      button.id = "term-attach";
      button.setAttribute("aria-label", "Attach files");
      button.title = "Attach files";
      button.innerHTML = icon("paperclip");
      button.addEventListener("click", () => input?.click());
      const builder = controls.querySelector("#term-builder");
      if (builder) {
        builder.insertAdjacentElement("afterend", button);
      } else {
        controls.append(button);
      }
      attach = button;
    }
    // The computer layout hides the bottom row: a paperclip created after
    // the bar move still rides the bar, so it stays reachable.
    const tools =
      document.querySelector<HTMLElement>("#session-bar .bar-tools") ??
      root.querySelector<HTMLElement>(".desktop-tools") ??
      document.querySelector<HTMLElement>(".desktop-tools");
    attach ??= barAttach;
    if (tools && attach && attach.parentElement !== tools) {
      const copy = tools.querySelector("#term-copy");
      const after = tools.querySelector("#term-dictate, #term-fullscreen, #bar-menu");
      if (copy) {
        copy.before(attach);
      } else if (after) {
        after.before(attach);
      } else {
        tools.append(attach);
      }
    }
    if (input === null) {
      const element = document.createElement("input");
      element.type = "file";
      element.id = "upload-input";
      element.multiple = true;
      element.hidden = true;
      element.addEventListener("change", () => {
        const files = filesFrom(element.files);
        element.value = "";
        start(files);
      });
      controls.append(element);
      input = element;
    }
  };

  const pane = root.querySelector<HTMLElement>(".session-view") ?? root;
  pane.addEventListener("dragover", (ev) => {
    if (shelf.uploadEnabled()) {
      ev.preventDefault();
    }
  });
  pane.addEventListener("drop", (ev) => {
    if (!shelf.uploadEnabled()) {
      return;
    }
    ev.preventDefault();
    start(filesFrom(ev.dataTransfer?.files));
  });
  // Text pastes ride the capture phase: xterm's own paste listener sits on
  // a descendant and stops propagation, so a bubble listener here would
  // never fire for pastes into the terminal — and would double-send the
  // ones it did see. Capturing first makes this the single path, under the
  // one insert rule every paste shares.
  const pasteText = (text: string): void => {
    if (text === "") {
      return;
    }
    insertPaste(
      text,
      opts.bracketedPasteOn?.() ?? false,
      () => confirmPasteLines(text),
      (typed) => opts.typeText(typed),
    );
  };
  pane.addEventListener(
    "paste",
    (ev) => {
      const items = Array.from(ev.clipboardData?.items ?? []);
      const files: File[] = [];
      if (shelf.uploadEnabled()) {
        for (const item of items) {
          if (item.kind !== "file" || !item.type.startsWith("image/")) {
            continue;
          }
          const file = item.getAsFile();
          if (file) {
            files.push(file);
          }
        }
        if (files.length > 0) {
          ev.preventDefault();
          start(files);
          return;
        }
      }
      const text = ev.clipboardData?.getData("text/plain") ?? ev.clipboardData?.getData("text") ?? "";
      if (text !== "") {
        ev.preventDefault();
        ev.stopPropagation();
        pasteText(text);
      }
    },
    true,
  );
  // Ctrl+V (or Cmd+V) with a hardware keyboard: pre-empt xterm before its
  // own keydown turns it into a control byte, then read the clipboard and
  // run the same rule. Anything with Alt rides through (AltGr typing), and
  // the Copy shortcut — C, never V — is untouched.
  pane.addEventListener(
    "keydown",
    (ev) => {
      if (ev.altKey || (!ev.ctrlKey && !ev.metaKey)) {
        return;
      }
      if (ev.key !== "v" && ev.key !== "V") {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      void readClipboardText().then((text) => {
        if (text !== null) {
          pasteText(text);
        }
      });
    },
    true,
  );

  render();
  return { render };
}
