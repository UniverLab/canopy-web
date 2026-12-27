// SPDX-License-Identifier: Apache-2.0
// The per-kind notification switches of the shown host: which kinds this
// device receives. The page asks the host (`push_prefs`), paints its answer,
// and sends one kind at a time (`push_prefs_set`) while the switches wait.
// Each request owns its model, so an answer for a host no longer shown
// paints an object nobody reads. A silent host fails a request after 10 s.

import { buildPushPrefs, buildPushPrefsSet, newReqId } from "./protocol.js";
import type { PrefKind, PushPrefs, PushPrefsReply } from "./push-protocol.js";

/** 10 s: push.ts has no request limit of its own (decided: 10 seconds). */
export const KINDS_TIMEOUT_MS = 10_000;

/** The note under the switches when a save did not reach the host. */
export const SAVE_FAILED_NOTE = "Could not save. Try again.";

/** What the switches paint for the shown host, exactly as it stands. */
export interface KindsModel {
  status: "loading" | "failed" | "ready";
  /** The host's answer; null until it arrives. */
  kinds: PushPrefs | null;
  /** True while one save is in flight: every switch waits for it. */
  saving: boolean;
  note: string | null;
}

/** A request on the wire: the host it was made for, the model it settles, the kind it saves (null for a load) and the value it replaces. */
interface Pending {
  host: string;
  model: KindsModel;
  kind: PrefKind | null;
  prev: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export interface PushKindsDeps {
  send: (data: string) => boolean;
  /** Repaint the switches after every state change. */
  onChange: () => void;
}

const blank = (): KindsModel => ({ status: "loading", kinds: null, saving: false, note: null });

export class PushKinds {
  private shown: string | null = null;
  private state = blank();
  private readonly pending = new Map<string, Pending>();
  private readonly deps: PushKindsDeps;

  constructor(deps: PushKindsDeps) {
    this.deps = deps;
  }

  /** Show a host's choices; a host not shown before is asked again. */
  show(host: string): void {
    if (host !== this.shown) {
      this.shown = host;
      this.forget();
      this.load();
    }
  }

  /** The section is left or hidden: nothing is shown, so the next show asks again. */
  hide(): void {
    this.shown = null;
    this.forget();
    this.state = blank();
  }

  /** Ask the shown host again after a failed load. */
  retry(): void {
    if (this.shown !== null) {
      this.load();
      this.deps.onChange();
    }
  }

  /** The switches' state for the shown host. */
  model(): KindsModel {
    return this.state;
  }

  /**
   * Move one switch: the switch moves at once, the save goes out, and the
   * host's full answer (or a failure) settles it. Ignored unless the
   * choices are loaded and no other save is in flight.
   */
  set(kind: PrefKind, on: boolean): void {
    const model = this.state;
    if (this.shown === null || model.kinds === null || model.saving) {
      return;
    }
    const prev = model.kinds[kind] === true;
    model.kinds = { ...model.kinds, [kind]: on };
    model.saving = true;
    model.note = null;
    this.request(model, kind, prev, (req) => buildPushPrefsSet(req, kind, on));
    this.deps.onChange();
  }

  /** A `push_prefs` answer: the load's choices, or a save's full answer. */
  handlePrefs({ req, kinds }: PushPrefsReply): void {
    const pending = this.take(req);
    if (pending === null || pending.host !== this.shown) {
      return;
    }
    if (kinds === null) {
      this.refuse(pending);
      return;
    }
    const { model, kind } = pending;
    Object.assign(model, { kinds, saving: false, note: null });
    if (kind === null) {
      model.status = "ready";
    }
    this.deps.onChange();
  }

  /** An error frame: true when it answered one of this page's requests. */
  handleError(req: string | null): boolean {
    const pending = req === null ? null : this.take(req);
    if (pending !== null && pending.host === this.shown) {
      this.refuse(pending);
    }
    return pending !== null;
  }

  private load(): void {
    this.state = blank();
    this.request(this.state, null, false, buildPushPrefs);
  }

  /** Drop every request still on the wire: its host is no longer shown. */
  private forget(): void {
    for (const { timer } of this.pending.values()) {
      clearTimeout(timer);
    }
    this.pending.clear();
  }

  private request(model: KindsModel, kind: PrefKind | null, prev: boolean, frame: (req: string) => string): void {
    const req = newReqId();
    const timer = setTimeout(() => this.handleError(req), KINDS_TIMEOUT_MS);
    this.pending.set(req, { host: this.shown ?? "", model, kind, prev, timer });
    if (!this.deps.send(frame(req))) {
      this.handleError(req);
    }
  }

  private take(req: string): Pending | null {
    const pending = this.pending.get(req) ?? null;
    if (pending !== null) {
      clearTimeout(pending.timer);
      this.pending.delete(req);
    }
    return pending;
  }

  /** A failed request: a load shows its failure, a save reverts its switch. */
  private refuse({ model, kind, prev }: Pending): void {
    model.saving = false;
    if (kind === null) {
      model.status = "failed";
      model.kinds = null;
    } else {
      if (model.kinds !== null) {
        model.kinds = { ...model.kinds, [kind]: prev };
      }
      model.note = SAVE_FAILED_NOTE;
    }
    this.deps.onChange();
  }
}
