// SPDX-License-Identifier: Apache-2.0
// Dictation through the session route: a transcribed reply is typed into
// the open session with no carriage return, the same bytes Paste text sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogStore } from "../src/catalog.js";
import { SessionRoute } from "../src/session-route.js";
import type { TerminalFactory } from "../src/terminal.js";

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

function setup(): {
  root: HTMLElement;
  route: SessionRoute;
  written: string[];
  transcribe: ReturnType<typeof vi.fn>;
} {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const factory = (() => {
    throw new Error("no terminal in this test");
  }) as unknown as TerminalFactory;
  const catalog = { subscribe: () => () => {}, stt: true, quickPrompts: false } as unknown as CatalogStore;
  const written: string[] = [];
  const transcribe = vi.fn().mockReturnValue(true);
  const route = new SessionRoute(
    root,
    { terminalFactory: factory, shelf: null, catalog },
    {
      onKeyPress: (bytes) => written.push(new TextDecoder().decode(bytes)),
      onTerminalInput: () => {},
      onControlSize: () => {},
      onReleaseSize: () => {},
      onKill: () => false,
      onLeaveSession: () => {},
      onAttach: () => {},
      onDetach: () => {},
      onTranscribe: transcribe,
      onTranscribeCancel: () => true,
    },
    {
      header: () => "",
      banner: () => "",
      wireBanner: () => {},
      route: () => "session",
      openBuilder: () => {},
      openCopy: () => {},
    },
  );
  return { root, route, written, transcribe };
}

describe("dictation through the session route", () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis.navigator, "mediaDevices");
    document.body.innerHTML = "";
  });

  it("types the reply into the open session with no carriage return or newline", async () => {
    const { root, route, written, transcribe } = setup();
    route.open("s1", "build");
    route.render();
    const dictateButton = root.querySelector<HTMLButtonElement>("#term-dictate");
    expect(dictateButton?.hidden).toBe(false);

    dictateButton?.click();
    await settle(() => FakeMediaRecorder.instances[0]?.state === "recording");
    dictateButton?.click();
    await settle(() => transcribe.mock.calls.length > 0);
    const req = transcribe.mock.calls[0]?.[0] as string;
    expect(typeof req).toBe("string");

    expect(route.handleTranscribed(req, "hello there")).toBe(true);
    expect(written).toEqual(["hello there"]);
    expect(written.join("")).not.toMatch(/[\r\n]/);
  });
});
