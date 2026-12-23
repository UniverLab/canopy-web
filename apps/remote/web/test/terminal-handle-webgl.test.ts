// SPDX-License-Identifier: Apache-2.0
// The WebGL renderer is loaded on demand: after the first frame, never
// inside createXtermHandle, and a failed or disposed load changes nothing
// the operator can see.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class FakeTerminal {
    static last: FakeTerminal | null = null;
    open = vi.fn();
    loadAddon = vi.fn();
    dispose = vi.fn();
    write = vi.fn();
    attachCustomKeyEventHandler = vi.fn();
    buffer = { active: { viewportY: 0, baseY: 0, type: "normal" } };
    constructor() {
      FakeTerminal.last = this;
    }
  }
  return {
    frames: [] as Array<() => void>,
    FakeTerminal,
    attachWebgl: vi.fn(),
    webglModule: () => ({
      attachWebgl: (...args: unknown[]) => mocks.attachWebgl(...args),
    }),
  };
});

vi.mock("@xterm/xterm", () => ({ Terminal: mocks.FakeTerminal }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("../src/terminal-webgl.js", () => mocks.webglModule());

type HandleModule = typeof import("../src/terminal-handle.js");

/** Run the queued animation frames, then give the dynamic import a turn. */
async function runFrames(): Promise<void> {
  while (mocks.frames.length > 0) {
    mocks.frames.shift()?.();
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("createXtermHandle's WebGL renderer", () => {
  let handles: HandleModule;

  beforeEach(async () => {
    mocks.frames.length = 0;
    mocks.attachWebgl.mockReset();
    mocks.FakeTerminal.last = null;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      mocks.frames.push(callback);
      return mocks.frames.length;
    });
    handles = await import("../src/terminal-handle.js");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("returns before the WebGL renderer is attached", () => {
    const host = document.createElement("div");
    handles.createXtermHandle(host, 80, 24);
    expect(mocks.FakeTerminal.last?.open).toHaveBeenCalledWith(host);
    expect(mocks.attachWebgl).not.toHaveBeenCalled();
    expect(mocks.frames).toHaveLength(1);
  });

  it("attaches the WebGL renderer once, after the first frame", async () => {
    handles.createXtermHandle(document.createElement("div"), 80, 24);
    await runFrames();
    // The chunk import settles on its own schedule: wait for the attach.
    await vi.waitFor(() => expect(mocks.attachWebgl).toHaveBeenCalledTimes(1));
    expect(mocks.attachWebgl).toHaveBeenCalledWith(mocks.FakeTerminal.last);
  });

  it("keeps the terminal working when the chunk fails to load", async () => {
    vi.doMock("../src/terminal-webgl.js", () => {
      throw new Error("chunk load failed");
    });
    try {
      vi.resetModules();
      const failing: HandleModule = await import("../src/terminal-handle.js");
      const handle = failing.createXtermHandle(document.createElement("div"), 80, 24);
      await runFrames();
      expect(mocks.attachWebgl).not.toHaveBeenCalled();
      expect(() => handle.write(new Uint8Array([0x61]))).not.toThrow();
      expect(mocks.FakeTerminal.last?.write).toHaveBeenCalledTimes(1);
    } finally {
      // Put the working chunk back for the tests that follow.
      vi.doMock("../src/terminal-webgl.js", () => mocks.webglModule());
      vi.resetModules();
    }
  });

  it("never attaches the renderer to a terminal disposed before the load", async () => {
    const handle = handles.createXtermHandle(document.createElement("div"), 80, 24);
    handle.dispose();
    await runFrames();
    expect(mocks.FakeTerminal.last?.dispose).toHaveBeenCalledTimes(1);
    expect(mocks.attachWebgl).not.toHaveBeenCalled();
  });
});
