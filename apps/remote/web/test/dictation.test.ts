// SPDX-License-Identifier: Apache-2.0
// The E2E dictation button: catalog stt parsing, the transcribe/transcribed
// frames, the mic visibility gate, and transcribed text landing in the
// Prompt Builder's textarea for review without ever auto-sending to the PTY.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { Builder } from "../src/builder.js";
import { CatalogStore, emptyCatalog } from "../src/catalog.js";
import {
  DICTATION_MAX_BYTES,
  Dictation,
  MicControl,
  blobToB64,
  mediaRecorderAvailable,
  micVisible,
  pickMime,
} from "../src/dictation.js";
import {
  parseCatalog,
  parseTranscribed,
} from "../src/protocol.js";
import { encodeTranscribeParts } from "../src/transcribe-frames.js";
import { FakeStorage } from "./fakes.js";

/** A MediaRecorder stand-in: capture starts, stop fires onstop, chunks flow. */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static supportedMimes: string[] = ["audio/webm;codecs=opus"];
  static isTypeSupported(mime: string): boolean {
    return FakeMediaRecorder.supportedMimes.includes(mime);
  }
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state: "inactive" | "recording" = "inactive";
  readonly mimeType?: string;
  constructor(
    _stream: unknown,
    opts?: { mimeType?: string },
  ) {
    this.mimeType = opts?.mimeType;
    FakeMediaRecorder.instances.push(this);
  }
  start(): void {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["audio-bytes"], { type: this.mimeType }) });
  }
  stop(): void {
    this.state = "inactive";
    this.onstop?.();
  }
  static reset(): void {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.supportedMimes = ["audio/webm;codecs=opus"];
  }
}

function installAudio(): { stops: ReturnType<typeof vi.fn>[] } {
  FakeMediaRecorder.reset();
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  const stops = [vi.fn(), vi.fn()];
  const stream = { getTracks: () => stops.map((stop) => ({ stop })) };
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    writable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
  });
  return { stops };
}

function restoreAudio(): void {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis.navigator, "mediaDevices");
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

describe("catalog stt", () => {
  it("parses an explicit stt true", () => {
    expect(parseCatalog({ t: "catalog", stt: true })?.stt).toBe(true);
  });

  it("leaves stt unset when false or omitted", () => {
    expect(parseCatalog({ t: "catalog", stt: false })?.stt).toBeUndefined();
    expect(parseCatalog({ t: "catalog" })?.stt).toBeUndefined();
  });

  it("rejects a non-boolean stt like any malformed field", () => {
    expect(parseCatalog({ t: "catalog", stt: "yes" })?.stt).toBeUndefined();
  });

  it("gates the store on an explicit true only", () => {
    const store = new CatalogStore();
    expect(emptyCatalog().stt).toBe(false);
    expect(store.stt).toBe(false);
    store.replace({ ...emptyCatalog(), stt: true });
    expect(store.stt).toBe(true);
    store.replace(emptyCatalog());
    expect(store.stt).toBe(false);
  });
});

describe("transcribe frames", () => {
  it("round-trips the transcribe frame and its transcribed reply", () => {
    const [raw] = encodeTranscribeParts("r1", "audio/webm;codecs=opus", "QUJD");
    expect(JSON.parse(raw as string)).toEqual({
      t: "transcribe",
      req: "r1",
      mime: "audio/webm;codecs=opus",
      part: 0,
      parts: 1,
      data_b64: "QUJD",
    });
    expect(parseTranscribed({ t: "transcribed", req: "r1", text: "hello" })).toEqual({
      req: "r1",
      text: "hello",
    });
  });

  it("rejects malformed transcribed frames like parseComposed does", () => {
    expect(parseTranscribed({ t: "transcribed", req: "r1" })).toBeNull();
    expect(parseTranscribed({ t: "transcribed", req: "r1", text: 7 })).toBeNull();
    expect(parseTranscribed({ t: "transcribed", text: "hello" })).toBeNull();
    expect(parseTranscribed({ t: "composed", req: "r1", text: "hello" })).toBeNull();
    expect(parseTranscribed(null)).toBeNull();
  });
});

describe("mic visibility gate", () => {
  afterEach(() => {
    restoreAudio();
  });

  it("shows only behind host stt with a recorder present and never for guests", () => {
    installAudio();
    expect(mediaRecorderAvailable()).toBe(true);
    expect(micVisible(true, false)).toBe(true);
    expect(micVisible(false, false)).toBe(false);
    expect(micVisible(true, true)).toBe(false);
  });

  it("hides without a MediaRecorder even when the host opts in", () => {
    expect(mediaRecorderAvailable()).toBe(false);
    expect(micVisible(true, false)).toBe(false);
  });

});

describe("dictation capture", () => {
  afterEach(() => {
    restoreAudio();
    vi.useRealTimers();
  });

  it("picks the best supported MIME and null when nothing is supported", () => {
    installAudio();
    expect(pickMime()).toBe("audio/webm;codecs=opus");
    FakeMediaRecorder.supportedMimes = ["audio/mp4"];
    expect(pickMime()).toBe("audio/mp4");
    FakeMediaRecorder.supportedMimes = [];
    expect(pickMime()).toBeNull();
  });

  it("rejects blobs over 2 MiB with an inline message before sending", async () => {
    installAudio();
    await expect(blobToB64(new Blob(["a"]))).resolves.toBe("YQ==");
    await expect(blobToB64(new Blob([new Uint8Array(DICTATION_MAX_BYTES + 1)]))).rejects.toThrow(
      /2 MiB/,
    );
  });

  it("stops every track on stop and sends the audio", async () => {
    const { stops } = installAudio();
    const onData = vi.fn();
    const dictation = new Dictation({ onState: () => {}, onData, onError: () => {}, onStream: () => {} });
    await dictation.start();
    expect(dictation.recording).toBe(true);
    dictation.stopAndSend();
    await tick();
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData.mock.calls[0]?.[0]).toBe("audio/webm");
    expect(onData.mock.calls[0]?.[1]).not.toBe("");
  });

  it("stops every track on cancel and sends nothing", async () => {
    const { stops } = installAudio();
    const onData = vi.fn();
    const dictation = new Dictation({ onState: () => {}, onData, onError: () => {}, onStream: () => {} });
    await dictation.start();
    dictation.cancel();
    await tick();
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).toHaveBeenCalledTimes(1);
    expect(onData).not.toHaveBeenCalled();
  });

  it("auto-stops and sends at the 120 s cap", async () => {
    vi.useFakeTimers();
    installAudio();
    const onData = vi.fn();
    const dictation = new Dictation({ onState: () => {}, onData, onError: () => {}, onStream: () => {} });
    await dictation.start();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(onData).toHaveBeenCalledTimes(1);
    expect(dictation.recording).toBe(false);
    dictation.dispose();
  });

  it("dispose releases the mic and sends nothing", async () => {
    const { stops } = installAudio();
    const onData = vi.fn();
    const dictation = new Dictation({ onState: () => {}, onData, onError: () => {}, onStream: () => {} });
    await dictation.start();
    dictation.dispose();
    await tick();
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(onData).not.toHaveBeenCalled();
  });

  it("releases a late getUserMedia stream if cancelled or disposed while pending", async () => {
    const { stops } = installAudio();
    let resolveStream!: (stream: MediaStream) => void;
    const pending = new Promise<MediaStream>((resolve) => {
      resolveStream = resolve;
    });
    const getUserMedia = vi.fn().mockReturnValue(pending);
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: { getUserMedia },
    });
    const onData = vi.fn();
    const dictation = new Dictation({ onState: () => {}, onData, onError: () => {}, onStream: () => {} });
    const first = dictation.start();
    // Double-tap while permission prompt is pending must not open a second stream.
    const second = dictation.start();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    dictation.dispose();
    resolveStream({ getTracks: () => stops.map((stop) => ({ stop })) } as unknown as MediaStream);
    await Promise.all([first, second]);
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).toHaveBeenCalledTimes(1);
    expect(dictation.recording).toBe(false);
    expect(onData).not.toHaveBeenCalled();
  });

  it("stops the recorder before releasing media tracks", async () => {
    const order: string[] = [];
    installAudio();
    const stopTrack = vi.fn(() => order.push("track.stop"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] }),
      },
    });
    const origStop = FakeMediaRecorder.prototype.stop;
    FakeMediaRecorder.prototype.stop = function stop(this: FakeMediaRecorder): void {
      order.push("recorder.stop");
      origStop.call(this);
    };
    try {
      const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream: () => {} });
      await dictation.start();
      dictation.stopAndSend();
      await tick();
      expect(order).toEqual(["recorder.stop", "track.stop"]);
    } finally {
      FakeMediaRecorder.prototype.stop = origStop;
    }
  });
});

/** A capture whose every event lands in one ordered log, with the stream it hands out. */
function streamLog(): { stream: MediaStream; order: string[]; onStream: Mock<(s: MediaStream | null) => void> } {
  installAudio();
  const order: string[] = [];
  const stream = {
    getTracks: () => [{ stop: () => order.push("track.stop") }],
  } as unknown as MediaStream;
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    writable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
  });
  const onStream = vi.fn((s: MediaStream | null) => {
    order.push(s === null ? "stream:null" : "stream:live");
  });
  return { stream, order, onStream };
}

describe("dictation stream events", () => {
  afterEach(() => {
    restoreAudio();
    vi.useRealTimers();
  });

  it("hands the recording stream to onStream on start", async () => {
    const { stream, onStream } = streamLog();
    const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream });
    await dictation.start();
    expect(onStream).toHaveBeenCalledWith(stream);
    dictation.dispose();
  });

  it("reports null before the tracks stop on stop", async () => {
    const { order, onStream } = streamLog();
    const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream });
    await dictation.start();
    dictation.stopAndSend();
    await tick();
    expect(order).toEqual(["stream:live", "stream:null", "track.stop"]);
  });

  it("reports null before the tracks stop on cancel", async () => {
    const { order, onStream } = streamLog();
    const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream });
    await dictation.start();
    dictation.cancel();
    await tick();
    expect(order).toEqual(["stream:live", "stream:null", "track.stop"]);
  });

  it("reports null before the tracks stop at the 120 s cap", async () => {
    vi.useFakeTimers();
    const { order, onStream } = streamLog();
    const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream });
    await dictation.start();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(order).toEqual(["stream:live", "stream:null", "track.stop"]);
    dictation.dispose();
  });

  it("reports null before the tracks stop on dispose", async () => {
    const { order, onStream } = streamLog();
    const dictation = new Dictation({ onState: () => {}, onData: () => {}, onError: () => {}, onStream });
    await dictation.start();
    dictation.dispose();
    await tick();
    expect(order).toEqual(["stream:live", "stream:null", "track.stop"]);
  });
});

describe("mic control", () => {
  afterEach(() => {
    restoreAudio();
  });

  it("appends with a separating space and consumes only its own req", async () => {
    installAudio();
    const reqs: string[] = [];
    const control = new MicControl((req) => {
      reqs.push(req);
      return true;
    });
    const input = document.createElement("textarea");
    input.value = "prior";
    const button = document.createElement("button");
    const cancel = document.createElement("button");
    const status = document.createElement("p");
    control.bind({ button, cancel, status, input });

    expect(control.handleTranscribed("other", "text")).toBe(false);
    expect(input.value).toBe("prior");

    button.click();
    await tick();
    button.click();
    await tick();
    expect(reqs).toHaveLength(1);
    expect(control.handleTranscribed(reqs[0]!, "dictated")).toBe(true);
    expect(input.value).toBe("prior dictated");
    // Replaying the same req is ignored once consumed.
    expect(control.handleTranscribed(reqs[0]!, "again")).toBe(false);
    expect(input.value).toBe("prior dictated");

    // Trailing whitespace does not double-space.
    input.value = "line\n";
    button.click();
    await tick();
    button.click();
    await tick();
    expect(reqs).toHaveLength(2);
    expect(control.handleTranscribed(reqs[1]!, "next")).toBe(true);
    expect(input.value).toBe("line\nnext");
    control.dispose();
  });

  it("surfaces host error frames for its pending req and ignores unrelated reqs", async () => {
    installAudio();
    const reqs: string[] = [];
    const control = new MicControl((req) => {
      reqs.push(req);
      return true;
    });
    const input = document.createElement("textarea");
    const button = document.createElement("button");
    const cancel = document.createElement("button");
    const status = document.createElement("p");
    control.bind({ button, cancel, status, input });

    button.click();
    await tick();
    button.click();
    await tick();
    expect(reqs).toHaveLength(1);
    expect(control.handleError("other", "unrelated")).toBe(false);
    expect(control.handleError(null, "unrelated")).toBe(false);
    expect(status.hidden).toBe(true);

    expect(control.handleError(reqs[0]!, "STT failed")).toBe(true);
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe("STT failed");
    // Pending req was cleared by the error.
    expect(control.handleTranscribed(reqs[0]!, "late")).toBe(false);
    control.dispose();
  });
});

describe("builder mic", () => {
  let root: HTMLDivElement;
  let catalog: CatalogStore;
  let typed: string[];
  let frames: { req: string; mime: string; dataB64: string }[];

  const openBuilder = (guest: boolean): Builder => {
    const builder = new Builder(
      catalog,
      {
        onCompose: () => true,
        onSend: () => true,
        onSendTyped: (text) => {
          typed.push(text);
          return true;
        },
        onTranscribe: (req, mime, dataB64) => {
          frames.push({ req, mime, dataB64 });
          return true;
        },
        onSchedule: () => true,
        onScheduledList: () => false,
        onScheduledCancel: () => false,
      },
      new FakeStorage(),
      guest ? { guest: true } : undefined,
    );
    builder.open(root);
    return builder;
  };

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    catalog = new CatalogStore();
    typed = [];
    frames = [];
  });

  afterEach(() => {
    restoreAudio();
    root.remove();
    document.body.innerHTML = "";
  });

  it("shows the mic only behind host stt with a recorder present", () => {
    installAudio();
    catalog.replace({ ...emptyCatalog(), stt: true });
    const shown = openBuilder(false);
    expect(root.querySelector("#builder-mic")).not.toBeNull();
    shown.close();
    root.innerHTML = "";

    catalog.replace(emptyCatalog());
    const hiddenStt = openBuilder(false);
    expect(root.querySelector("#builder-mic")).toBeNull();
    hiddenStt.close();
    root.innerHTML = "";

    restoreAudio();
    catalog.replace({ ...emptyCatalog(), stt: true });
    const hiddenRecorder = openBuilder(false);
    expect(root.querySelector("#builder-mic")).toBeNull();
    hiddenRecorder.close();
  });

  it("hides the mic for guests even when the host opts in", () => {
    installAudio();
    catalog.replace({ ...emptyCatalog(), stt: true });
    const builder = openBuilder(true);
    expect(root.querySelector("#builder-mic")).toBeNull();
    builder.close();
  });

  it("fills the composer from transcribed without sending it", async () => {
    installAudio();
    catalog.replace({ ...emptyCatalog(), stt: true });
    const builder = openBuilder(false);
    root.querySelector<HTMLButtonElement>("#builder-mic")!.click();
    await tick();
    root.querySelector<HTMLButtonElement>("#builder-mic")!.click();
    await tick();
    expect(frames).toHaveLength(1);
    expect(builder.handleTranscribed(frames[0]!.req, "dictated line")).toBe(true);
    expect(root.querySelector<HTMLTextAreaElement>("#builder-text")!.value).toContain(
      "dictated line",
    );
    expect(typed).toEqual([]);
    builder.close();
  });

  it("shows the mic when catalog arrives while open and routes matching errors", async () => {
    installAudio();
    catalog.replace(emptyCatalog());
    const builder = openBuilder(false);
    expect(root.querySelector("#builder-mic")).toBeNull();
    const input = root.querySelector<HTMLTextAreaElement>("#builder-text")!;
    input.value = "draft";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    catalog.replace({ ...emptyCatalog(), stt: true });
    expect(root.querySelector("#builder-mic")).not.toBeNull();
    expect(root.querySelector<HTMLTextAreaElement>("#builder-text")!.value).toBe("draft");

    root.querySelector<HTMLButtonElement>("#builder-mic")!.click();
    await tick();
    root.querySelector<HTMLButtonElement>("#builder-mic")!.click();
    await tick();
    expect(frames).toHaveLength(1);
    expect(builder.handleError("STT unavailable", frames[0]!.req)).toBe(true);
    expect(root.querySelector<HTMLElement>("#builder-mic-status")!.textContent).toBe(
      "STT unavailable",
    );
    expect(root.querySelector<HTMLElement>("#builder-mic-status")!.hidden).toBe(false);
    builder.close();
  });
});
