// SPDX-License-Identifier: Apache-2.0
// The session's Dictate button: a recording goes to the host as transcribe
// parts, the text lands in the session where it started (never submitted),
// Cancel and errors insert nothing, and a reply for another session is held.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DICTATION_MAX_SECONDS, micVisible } from "../src/dictation.js";
import { termControlsHtml } from "../src/term-controls.js";
import { SessionDictation, termDictateHtml } from "../src/session-dictate.js";

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(mime: string): boolean {
    return mime === "audio/webm;codecs=opus";
  }
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state: "inactive" | "recording" = "inactive";
  constructor() {
    FakeMediaRecorder.instances.push(this);
  }
  start(): void {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: "audio/webm;codecs=opus" }) });
  }
  stop(): void {
    this.state = "inactive";
    this.onstop?.();
  }
}

const settle = async (until: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !until(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function text(root: HTMLElement, selector: string): string {
  return root.querySelector(selector)?.textContent ?? "";
}

function visible(root: HTMLElement, selector: string): boolean {
  const el = root.querySelector<HTMLElement>(selector);
  return el !== null && !el.hidden;
}

interface Harness {
  dictation: SessionDictation;
  root: HTMLElement;
  send: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  open: { id: string | null; live: boolean };
}

function harness(): Harness {
  const root = document.createElement("div");
  root.innerHTML = termDictateHtml();
  document.body.appendChild(root);
  const send = vi.fn().mockReturnValue(true);
  const cancel = vi.fn().mockReturnValue(true);
  const insert = vi.fn();
  const open = { id: "s1" as string | null, live: true };
  const dictation = new SessionDictation({
    send,
    cancel,
    insert,
    openId: () => open.id,
    allowed: () => true,
    isLive: () => open.live,
  });
  dictation.bind(root);
  return { dictation, root, send, cancel, insert, open };
}

/** Record then stop: the audio reaches the send mock with its req. */
async function recordAndSend(h: Harness): Promise<string> {
  h.dictation.tap();
  await settle(() => h.dictation.recording);
  h.dictation.tap();
  await settle(() => h.send.mock.calls.length > 0);
  return h.send.mock.calls[0]?.[0] as string;
}

describe("session dictation", () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: vi.fn() }],
        }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis.navigator, "mediaDevices");
    document.body.innerHTML = "";
  });

  it("inserts the transcribed text into the session without submitting it", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    expect(h.dictation.handleTranscribed(req, "hello there")).toBe(true);
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.insert).toHaveBeenCalledWith("hello there");
    expect(visible(h.root, "#term-dictate-bar")).toBe(false);
  });

  it("the bar's Stop ends the recording and sends it as a type the host accepts", async () => {
    const h = harness();
    expect(visible(h.root, "#term-dictate-stop")).toBe(false);
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    expect(visible(h.root, "#term-dictate-stop")).toBe(true);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-stop")?.click();
    await settle(() => h.send.mock.calls.length > 0);
    expect(h.dictation.recording).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]?.[1]).toBe("audio/webm");
    expect(visible(h.root, "#term-dictate-stop")).toBe(false);
    expect(text(h.root, "#term-dictate-status")).toBe("Transcribing…");
  });

  it("cancel while transcribing tells the host and inserts nothing", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    expect(text(h.root, "#term-dictate-status")).toBe("Transcribing…");
    expect(visible(h.root, "#term-dictate-cancel")).toBe(true);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-cancel")?.click();
    expect(h.cancel).toHaveBeenCalledWith(req);
    expect(h.dictation.handleTranscribed(req, "late")).toBe(false);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("cancelling a recording discards the audio and stops every track", async () => {
    const stops = [vi.fn(), vi.fn()];
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce({
      getTracks: () => stops.map((stop) => ({ stop })),
    } as unknown as MediaStream);
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-cancel")?.click();
    await settle(() => stops.every((stop) => stop.mock.calls.length > 0));
    for (const stop of stops) {
      expect(stop).toHaveBeenCalledTimes(1);
    }
    expect(h.dictation.recording).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("cancel while recording sends nothing at all", async () => {
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    expect(visible(h.root, "#term-dictate-cancel")).toBe(true);
    expect(text(h.root, "#term-dictate-status")).toMatch(/^Recording \d+:\d\d$/);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-cancel")?.click();
    await settle(() => FakeMediaRecorder.instances.every((r) => r.state === "inactive"));
    expect(h.dictation.recording).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("an error shows its message, inserts nothing, and closes", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    expect(h.dictation.handleError(req, "STT model missing")).toBe(true);
    expect(text(h.root, "#term-dictate-status")).toBe("STT model missing");
    expect(h.insert).not.toHaveBeenCalled();
    h.root.querySelector<HTMLButtonElement>("#term-dictate-close")?.click();
    expect(visible(h.root, "#term-dictate-bar")).toBe(false);
  });

  it("holds a reply for another session and never writes it there", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    h.open.id = "s2";
    expect(h.dictation.handleTranscribed(req, "for s1")).toBe(true);
    expect(h.insert).not.toHaveBeenCalled();
    expect(visible(h.root, "#term-dictate-copy")).toBe(true);
    expect(visible(h.root, "#term-dictate-discard")).toBe(true);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-discard")?.click();
    expect(visible(h.root, "#term-dictate-bar")).toBe(false);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("a session change while recording discards the recording", async () => {
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    h.dictation.discardRecording();
    await settle(() => FakeMediaRecorder.instances.every((r) => r.state === "inactive"));
    expect(h.dictation.recording).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("leaving the view stops the microphone and discards the recording", async () => {
    const stops = [vi.fn(), vi.fn()];
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce({
      getTracks: () => stops.map((stop) => ({ stop })),
    } as unknown as MediaStream);
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    h.dictation.onLeave();
    await settle(() => stops.every((stop) => stop.mock.calls.length > 0));
    for (const stop of stops) {
      expect(stop).toHaveBeenCalledTimes(1);
    }
    expect(h.dictation.recording).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("a recording that reaches the two-minute cap is still sent and inserted on reply", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const h = harness();
      h.dictation.tap();
      await settle(() => h.dictation.recording);
      vi.advanceTimersByTime(DICTATION_MAX_SECONDS * 1000 + 1000);
      await settle(() => h.send.mock.calls.length > 0);
      expect(h.send).toHaveBeenCalledTimes(1);
      const req = h.send.mock.calls[0]?.[0] as string;
      expect(h.dictation.handleTranscribed(req, "capped words")).toBe(true);
      expect(h.insert).toHaveBeenCalledWith("capped words");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reply for an exited session is held in the bar, never typed in", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    h.open.live = false;
    expect(h.dictation.handleTranscribed(req, "too late")).toBe(true);
    expect(h.insert).not.toHaveBeenCalled();
    expect(visible(h.root, "#term-dictate-copy")).toBe(true);
    expect(visible(h.root, "#term-dictate-discard")).toBe(true);
  });

  it("leaving keeps the in-flight reply and its held text for the bar", async () => {
    const h = harness();
    const req = await recordAndSend(h);
    h.dictation.onLeave();
    h.open.id = null; // the route has no open session once it is left
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.dictation.handleTranscribed(req, "kept")).toBe(true);
    expect(h.insert).not.toHaveBeenCalled();
    expect(visible(h.root, "#term-dictate-copy")).toBe(true);
  });

  it("tap does nothing when dictation is not allowed", () => {
    const blocked = new SessionDictation({
      send: () => true,
      cancel: () => true,
      insert: () => undefined,
      openId: () => "s1",
      allowed: () => false,
      isLive: () => true,
    });
    blocked.tap();
    expect(blocked.recording).toBe(false);
  });

  it("does not touch a transcribe reply that is not its own", () => {
    const h = harness();
    expect(h.dictation.handleTranscribed("someone-else", "x")).toBe(false);
    expect(h.dictation.handleError("someone-else", "boom")).toBe(false);
  });
});

describe("the Dictate button's visibility", () => {
  beforeEach(() => {
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is shown only when the host transcribes, the person is not a guest and the browser records", () => {
    expect(micVisible(true, false)).toBe(true);
    expect(micVisible(true, true)).toBe(false);
    expect(micVisible(false, false)).toBe(false);
    vi.stubGlobal("MediaRecorder", undefined);
    expect(micVisible(true, false)).toBe(false);
  });

  it("renders the Dictate button hidden unless dictation is allowed", () => {
    const hidden = termControlsHtml(false, false);
    expect(hidden).toMatch(/id="term-dictate"[^>]*hidden/);
    const shown = termControlsHtml(false, true);
    expect(shown).toMatch(/<button type="button" id="term-dictate" aria-label="Dictate"[^>]*>/);
    expect(shown).not.toMatch(/id="term-dictate"[^>]*hidden/);
  });
});

/** The analyser's constant sample: 130 reads about -36 dBFS, mid-bar (see mic-level). */
let levelSample = 130;

describe("the dictation bar's level band", () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    levelSample = 130;
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    vi.stubGlobal("AudioContext", class {
      createMediaStreamSource() {
        return { connect: () => undefined, disconnect: () => undefined };
      }
      createAnalyser() {
        return {
          fftSize: 2048,
          getByteTimeDomainData: (buf: Uint8Array) => buf.fill(levelSample),
        };
      }
      close() {
        return Promise.resolve();
      }
    });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: vi.fn() }],
        }),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis.navigator, "mediaDevices");
    document.body.innerHTML = "";
  });

  function fillTransform(root: HTMLElement): string {
    return root.querySelector<HTMLElement>(".term-dictate-level-fill")?.style.transform ?? "";
  }

  it("is hidden before recording", () => {
    const h = harness();
    expect(h.root.querySelector("#term-dictate-level")?.hasAttribute("hidden")).toBe(true);
    expect(visible(h.root, "#term-dictate-level")).toBe(false);
  });

  it("shows while recording and the fill follows the reported level", async () => {
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    expect(visible(h.root, "#term-dictate-level")).toBe(true);
    const level = Number.parseFloat(fillTransform(h.root).replace("scaleX(", ""));
    expect(level).toBeGreaterThan(0.4);
    expect(level).toBeLessThan(0.6);
    h.dictation.discardRecording();
  });

  it("keeps the level band and Stop on one row at 360 px", () => {
    const css = readFileSync(join(process.cwd(), "apps/remote/web/src/styles.css"), "utf8");
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    const wrap = document.createElement("div");
    wrap.style.width = "360px";
    wrap.innerHTML = termDictateHtml();
    document.body.appendChild(wrap);
    const bar = wrap.querySelector<HTMLElement>("#term-dictate-bar");
    const band = wrap.querySelector<HTMLElement>("#term-dictate-level");
    const stop = wrap.querySelector<HTMLElement>("#term-dictate-stop");
    expect(bar).not.toBeNull();
    expect(band).not.toBeNull();
    expect(stop).not.toBeNull();
    if (bar === null || band === null || stop === null) {
      return;
    }
    bar.hidden = false;
    band.hidden = false;
    stop.hidden = false;
    // One flex row: the band and Stop are direct children of the same bar.
    expect(band.parentElement).toBe(bar);
    expect(stop.parentElement).toBe(bar);
    expect(getComputedStyle(bar).display).toBe("flex");
    // The band absorbs the free space; Stop keeps its width and never wraps.
    const bandStyle = getComputedStyle(band);
    expect(bandStyle.flexGrow).toBe("1");
    expect(Number.parseFloat(bandStyle.minWidth)).toBeLessThanOrEqual(40);
    const stopStyle = getComputedStyle(stop);
    expect(stopStyle.flexShrink).toBe("0");
    expect(stopStyle.whiteSpace).toBe("nowrap");
  });

  it("is hidden again with the fill at scaleX(0) after stop", async () => {
    const h = harness();
    await recordAndSend(h);
    expect(visible(h.root, "#term-dictate-level")).toBe(false);
    expect(fillTransform(h.root)).toBe("scaleX(0)");
  });

  it("is hidden again with the fill at scaleX(0) after cancel", async () => {
    const h = harness();
    h.dictation.tap();
    await settle(() => h.dictation.recording);
    expect(visible(h.root, "#term-dictate-level")).toBe(true);
    h.root.querySelector<HTMLButtonElement>("#term-dictate-cancel")?.click();
    await settle(() => !h.dictation.recording);
    expect(visible(h.root, "#term-dictate-level")).toBe(false);
    expect(fillTransform(h.root)).toBe("scaleX(0)");
  });
});
