// SPDX-License-Identifier: Apache-2.0
// The viewer's Enable JS path for HTML with scripts: which files get a
// button, the handshake with /run/ (one "ready" from the frame, then one
// "html" back), the five-second timeout, and Disable JS. The browser-level
// isolation (the production headers, the sandbox in a real page) is in
// shelf-viewer-run.spec.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewerRun, htmlRunnable } from "../src/shelf-viewer-run.js";

const SCRIPTED = "<!doctype html><p>hi</p><script>document.title = 'x'</script>";
const ATTRIBUTED = '<img src="x.png" onerror="alert(1)">';

/** Lets the pending blob.text() reads settle before the test continues. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A message whose `source` is the given window, as the browser would deliver it. */
function messageFrom(source: unknown, data: unknown): MessageEvent {
  const ev = new MessageEvent("message", { data });
  Object.defineProperty(ev, "source", { value: source });
  return ev;
}

interface Harness {
  run: ViewerRun;
  stage: HTMLElement;
  still: HTMLElement;
  button: HTMLButtonElement;
  note: HTMLElement;
}

async function harness(html: string, autoRun = false): Promise<Harness> {
  const stage = document.createElement("div");
  const still = document.createElement("iframe");
  stage.append(still);
  document.body.append(stage);
  const run = new ViewerRun();
  run.attach(stage, still);
  run.offer(new Blob([html], { type: "text/html" }), () => true, autoRun);
  await settle();
  const button = stage.querySelector("button") as HTMLButtonElement;
  const note = stage.querySelector("p") as HTMLElement;
  return { run, stage, still, button, note };
}

function runningFrame(stage: HTMLElement): HTMLIFrameElement {
  const frame = stage.querySelector("iframe.viewer-run");
  if (!(frame instanceof HTMLIFrameElement)) {
    throw new Error("no running frame");
  }
  return frame;
}

/** happy-dom loads no iframe pages: the frame's window is a stub with a spy. */
function stubWindow(frame: HTMLIFrameElement): { postMessage: ReturnType<typeof vi.fn> } {
  const win = { postMessage: vi.fn() };
  Object.defineProperty(frame, "contentWindow", { value: win, configurable: true });
  return win;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("htmlRunnable", () => {
  it("is true for a script element", () => {
    expect(htmlRunnable(SCRIPTED)).toBe(true);
  });

  it("is true for an on* attribute", () => {
    expect(htmlRunnable(ATTRIBUTED)).toBe(true);
  });

  it("is false for plain markup and for the word onion in text", () => {
    expect(htmlRunnable("<p>onion</p>")).toBe(false);
    expect(htmlRunnable("<p class='one'>plain</p>")).toBe(false);
  });
});

describe("ViewerRun offer", () => {
  it("shows the Enable JS button for a file with scripts", async () => {
    const { button } = await harness(SCRIPTED);
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Enable JS");
  });

  it("shows no button for HTML without scripts", async () => {
    const { button } = await harness("<p>just text</p>");
    expect(button.hidden).toBe(true);
  });

  it("hides the button when the file changes", async () => {
    const { run, button } = await harness(SCRIPTED);
    run.offer(null, () => true);
    expect(button.hidden).toBe(true);
  });

  it("runs an owner file on open, with no click", async () => {
    const { button, stage, still, note } = await harness(SCRIPTED, true);
    const frame = runningFrame(stage);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("/run/");
    expect(still.hidden).toBe(true);
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Disable JS");
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("This page runs without internet access");
  });

  it("leaves a guest file still, with Enable JS offered", async () => {
    const { button, stage, still } = await harness(SCRIPTED, false);
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
    expect(still.hidden).toBe(false);
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Enable JS");
  });
});

describe("ViewerRun run", () => {
  it("opens an allow-scripts frame on /run/ and hides the still view", async () => {
    const { button, stage, still } = await harness(SCRIPTED);
    button.click();
    const frame = runningFrame(stage);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("/run/");
    expect(still.hidden).toBe(true);
    expect(button.textContent).toBe("Disable JS");
  });

  it("sends the HTML once, and only to the answer of the running frame", async () => {
    const { button, stage } = await harness(SCRIPTED);
    button.click();
    const target = stubWindow(runningFrame(stage));
    const post = target.postMessage;
    window.dispatchEvent(messageFrom({} as Window, { t: "ready" }));
    window.dispatchEvent(messageFrom(target, { t: "other" }));
    expect(post).not.toHaveBeenCalled();
    window.dispatchEvent(messageFrom(target, { t: "ready" }));
    window.dispatchEvent(messageFrom(target, { t: "ready" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ t: "html", html: SCRIPTED }, "*");
  });

  it("goes back to the still view with the reason when /run/ never says ready", async () => {
    const { button, stage, still, note } = await harness(SCRIPTED);
    vi.useFakeTimers();
    button.click();
    vi.advanceTimersByTime(5000);
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
    expect(still.hidden).toBe(false);
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("This page could not be run.");
    expect(button.textContent).toBe("Enable JS");
  });

  it("states that the page runs without internet access while it runs", async () => {
    const { button, note } = await harness(SCRIPTED);
    button.click();
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("This page runs without internet access");
  });

  it("Disable JS removes the frame and brings the still view back", async () => {
    const { button, stage, still } = await harness(SCRIPTED);
    button.click();
    button.click();
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
    expect(still.hidden).toBe(false);
    expect(button.textContent).toBe("Enable JS");
  });

  it("stop over a blocked frame removes it, clears the timer and restores the still view", async () => {
    const { run, button, stage, still, note } = await harness(SCRIPTED);
    vi.useFakeTimers();
    button.click();
    const frame = runningFrame(stage);
    Object.defineProperty(frame, "contentWindow", { value: null, configurable: true });
    run.stop();
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
    expect(still.hidden).toBe(false);
    expect(note.hidden).toBe(true);
    expect(button.textContent).toBe("Enable JS");
    vi.advanceTimersByTime(5000);
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
    expect(note.hidden).toBe(true);
  });

  it("stop is idempotent", async () => {
    const { run, stage } = await harness(SCRIPTED);
    run.stop();
    run.stop();
    expect(stage.querySelector("iframe.viewer-run")).toBeNull();
  });

  it("clears the could-not-run note when the next file is offered", async () => {
    const { run, button, note } = await harness(SCRIPTED);
    vi.useFakeTimers();
    button.click();
    vi.advanceTimersByTime(5000);
    expect(note.hidden).toBe(false);
    run.offer(null, () => true);
    expect(note.hidden).toBe(true);
  });
});
