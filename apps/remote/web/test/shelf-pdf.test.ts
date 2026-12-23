// SPDX-License-Identifier: Apache-2.0
// The PDF reader against a fake pdf.js: the page count shows, the document
// opens with scripts and network off, the failure lines say why, pages far
// from the screen are released, and destroy frees the document once.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getDocument: vi.fn() }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: (...args: unknown[]) => mocks.getDocument(...args),
}));

import { PDF_READER_MARKER, PdfReader } from "../src/shelf-pdf.js";

/** The draw observer's margin: one screen either side. */
const DRAW_MARGIN = "100% 0px";
/** The keep observer's margin: two screens either side. */
const KEEP_MARGIN = "200% 0px";

/** Every observer the reader made, so a test can report what came into view. */
const watches: FakeObserver[] = [];

class FakeObserver {
  readonly callback: (entries: IntersectionObserverEntry[]) => void;
  readonly rootMargin: string;
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();

  constructor(callback: (entries: IntersectionObserverEntry[]) => void, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.rootMargin = options?.rootMargin ?? "";
    watches.push(this);
  }
}

/** Report crossings to the latest observer with `margin`. */
function report(margin: string, targets: { el: Element; isIntersecting: boolean }[]): void {
  const watch = watches.filter((w) => w.rootMargin === margin).at(-1);
  expect(watch, `an observer with margin ${margin}`).toBeDefined();
  const entries = targets.map(({ el, isIntersecting }) => ({ target: el, isIntersecting }));
  watch?.callback(entries as unknown as IntersectionObserverEntry[]);
}

interface FakePage {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: ReturnType<typeof vi.fn>;
  cleanup: ReturnType<typeof vi.fn>;
}

interface FakeDoc {
  numPages: number;
  getPage: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  pages: FakePage[];
}

function fakeDoc(numPages: number): FakeDoc {
  const pages: FakePage[] = [];
  for (let i = 0; i < numPages; i += 1) {
    pages.push({
      getViewport: ({ scale }) => ({ width: 300 * scale, height: 400 * scale }),
      render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
      cleanup: vi.fn(),
    });
  }
  return {
    numPages,
    pages,
    getPage: vi.fn(async (n: number) => pages[n - 1]),
    destroy: vi.fn(async () => undefined),
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pdfBlob(): Blob {
  return new Blob([new Uint8Array([37, 80, 68, 70])], { type: "application/pdf" });
}

function countText(root: HTMLElement): string {
  return root.querySelector(".pdf-count")?.textContent ?? "";
}

describe("the PDF reader", () => {
  let root: HTMLElement;
  let onFail: ReturnType<typeof vi.fn<(reason: string) => void>>;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.append(root);
    onFail = vi.fn<(reason: string) => void>();
    mocks.getDocument.mockReset();
    watches.length = 0;
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never;
  });

  afterEach(() => {
    root.remove();
    vi.unstubAllGlobals();
  });

  it("shows the current page and the total", async () => {
    mocks.getDocument.mockReturnValue({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(fakeDoc(3)) });
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    expect(countText(root)).toBe("1 / 3");
    expect(root.querySelectorAll(".pdf-page")).toHaveLength(3);
    reader.destroy();
  });

  it("opens the document with scripts, font fetching and network off", async () => {
    mocks.getDocument.mockReturnValue({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(fakeDoc(1)) });
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    const options = mocks.getDocument.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options.enableXfa).toBe(false);
    expect(options.disableAutoFetch).toBe(true);
    expect(options.data).toBeInstanceOf(Uint8Array);
    expect(options.cMapUrl).toBe("/pdfjs/cmaps/");
    expect(options.standardFontDataUrl).toBe("/pdfjs/standard_fonts/");
    reader.destroy();
  });

  it("marks its root so the bundle test can see the chunk", () => {
    const reader = new PdfReader(root, onFail);
    expect(root.dataset.pdfReader).toBe(PDF_READER_MARKER);
    reader.destroy();
  });

  it("says a password is needed", async () => {
    mocks.getDocument.mockImplementation(() => ({
      destroy: vi.fn(async () => undefined),
      promise: Promise.reject(Object.assign(new Error("pw"), { name: "PasswordException" })),
    }));
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    expect(onFail).toHaveBeenCalledWith("This PDF needs a password.");
  });

  it("says a damaged file is damaged", async () => {
    mocks.getDocument.mockImplementation(() => ({
      destroy: vi.fn(async () => undefined),
      promise: Promise.reject(Object.assign(new Error("bad"), { name: "InvalidPDFException" })),
    }));
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    expect(onFail).toHaveBeenCalledWith("This PDF is damaged.");
  });

  it("frees the document once, and again never", async () => {
    const doc = fakeDoc(2);
    const task = { promise: Promise.resolve(doc), destroy: vi.fn(async () => undefined) };
    mocks.getDocument.mockReturnValue(task);
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    reader.destroy();
    reader.destroy();
    expect(task.destroy).toHaveBeenCalledTimes(1);
    expect(root.childElementCount).toBe(0);
  });

  it("frees a document that finishes loading after the viewer closed", async () => {
    const doc = fakeDoc(2);
    let resolve: (value: FakeDoc) => void = () => undefined;
    const task = {
      promise: new Promise<FakeDoc>((done) => {
        resolve = done;
      }),
      destroy: vi.fn(async () => undefined),
    };
    mocks.getDocument.mockReturnValue(task);
    const reader = new PdfReader(root, onFail);
    const opening = reader.open(pdfBlob());
    reader.destroy();
    resolve(doc);
    await opening;
    expect(task.destroy).toHaveBeenCalledTimes(1);
    expect(countText(root)).toBe("");
  });

  it("says a file whose pages cannot be read is damaged, with no blank viewer left", async () => {
    const doc = fakeDoc(2);
    doc.getPage.mockRejectedValueOnce(Object.assign(new Error("bad page"), { name: "FormatError" }));
    mocks.getDocument.mockReturnValue({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(doc) });
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    expect(onFail).toHaveBeenCalledWith("This PDF is damaged.");
    expect(root.childElementCount).toBe(0);
  });

  it("draws the pages the observer reports in view, and releases those it reports far away", async () => {
    const doc = fakeDoc(3);
    mocks.getDocument.mockReturnValue({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(doc) });
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    const pages = [...root.querySelectorAll<HTMLElement>(".pdf-page")];
    report(DRAW_MARGIN, [{ el: pages[0], isIntersecting: true }, { el: pages[2], isIntersecting: true }]);
    await wait(5);
    expect(doc.pages[0]?.render).toHaveBeenCalled();
    expect(doc.pages[2]?.render).toHaveBeenCalled();
    expect(doc.pages[1]?.render).not.toHaveBeenCalled();
    report(KEEP_MARGIN, [{ el: pages[2], isIntersecting: false }]);
    expect(doc.pages[2]?.cleanup).toHaveBeenCalled();
    expect(doc.pages[1]?.render).not.toHaveBeenCalled();
    expect(doc.pages[1]?.cleanup).not.toHaveBeenCalled();
    reader.destroy();
  });

  it("disconnects both observers when destroyed", async () => {
    mocks.getDocument.mockReturnValue({ destroy: vi.fn(async () => undefined), promise: Promise.resolve(fakeDoc(2)) });
    const reader = new PdfReader(root, onFail);
    await reader.open(pdfBlob());
    const made = [...watches];
    expect(made).toHaveLength(2);
    reader.destroy();
    for (const watch of made) {
      expect(watch.disconnect).toHaveBeenCalled();
    }
  });
});
