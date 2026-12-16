// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
/**
 * The catalogue plate's error-edges toggle: the client reads the
 * remembered choice, re-renders the embedded document with it, and saves
 * every change. `renderPlate` is mocked — happy-dom drops SVG children
 * after `<style>` on parse, so the drawing's own elements are asserted in
 * `plate.test.ts` and here only the wiring (options, storage, idempotence)
 * is under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountPlateViewers } from "../apps/graphs/src/plate/client.js";
import type { GraphDocument } from "../packages/plate/document.js";

vi.mock("../packages/plate/render.js", () => ({
  renderPlate: vi.fn(
    () => `<svg class="plate-svg plate-h" viewBox="0 0 100 50" width="500" height="250"></svg>`,
  ),
}));

const { renderPlate } = await import("../packages/plate/render.js");
const mockedRender = vi.mocked(renderPlate);

const STORAGE_KEY = "canopy.plate.errorEdges";

/** One error edge: the choice changes what the client asks to draw. */
const DOC: GraphDocument = {
  name: "toggle",
  nodes: [
    { name: "start", kind: "check", position: 1, config: {} },
    { name: "work", kind: "agent", position: 2, config: {} },
    { name: "rescue", kind: "agent", position: 3, config: {} },
  ],
  edges: [
    { from_node: "start", to_node: "work", condition: "pass" },
    { from_node: "work", to_node: "rescue", condition: "error" },
  ],
};

/** The page as the server renders it: the toggle, then the plate figure. */
function setup(storage: string | null): void {
  localStorage.clear();
  if (storage !== null) {
    localStorage.setItem(STORAGE_KEY, storage);
  }
  const seed = 7;
  const marker = "plate-toggle";
  const script =
    `<script type="application/json" data-plate-doc data-seed="${seed}" data-marker="${marker}">` +
    `${JSON.stringify(DOC).replace(/</g, "\\u003c")}</script>`;
  document.body.innerHTML =
    `<div class="plate-options"><label class="plate-error-toggle">` +
    `<input type="checkbox" id="plate-error-edges">Show error edges</label></div>` +
    `<figure class="plate" tabindex="0" data-plate>${mockedRender(DOC)}${script}</figure>`;
  mockedRender.mockClear();
}

function toggle(): HTMLInputElement {
  const box = document.querySelector("#plate-error-edges");
  expect(box).toBeInstanceOf(HTMLInputElement);
  return box as HTMLInputElement;
}

function flip(box: HTMLInputElement, checked: boolean): void {
  box.checked = checked;
  box.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  mockedRender.mockClear();
});

describe("the plate error-edges toggle", () => {
  it("leaves the box unchecked and never re-renders with no stored choice", () => {
    setup(null);
    mountPlateViewers(document);
    expect(toggle().checked).toBe(false);
    expect(mockedRender).not.toHaveBeenCalled();
  });

  it("checking the box re-renders with error edges and remembers", () => {
    setup(null);
    mountPlateViewers(document);
    mountPlateViewers(document);
    flip(toggle(), true);
    expect(mockedRender).toHaveBeenCalledTimes(1);
    expect(mockedRender).toHaveBeenCalledWith(
      DOC,
      undefined,
      expect.any(Function),
      "plate-toggle",
      { errorEdges: true },
    );
    expect(localStorage.getItem(STORAGE_KEY)).toBe("true");
  });

  it("unchecking the box re-renders without error edges and forgets", () => {
    setup("true");
    mountPlateViewers(document);
    expect(toggle().checked).toBe(true);
    mockedRender.mockClear();
    flip(toggle(), false);
    expect(mockedRender).toHaveBeenCalledTimes(1);
    expect(mockedRender).toHaveBeenCalledWith(
      DOC,
      undefined,
      expect.any(Function),
      "plate-toggle",
      { errorEdges: false },
    );
    expect(localStorage.getItem(STORAGE_KEY)).toBe("false");
  });

  it("a stored choice shows error edges on mount", () => {
    setup("true");
    mountPlateViewers(document);
    expect(toggle().checked).toBe(true);
    expect(mockedRender).toHaveBeenCalledTimes(1);
    expect(mockedRender).toHaveBeenCalledWith(
      DOC,
      undefined,
      expect.any(Function),
      "plate-toggle",
      { errorEdges: true },
    );
  });
});
