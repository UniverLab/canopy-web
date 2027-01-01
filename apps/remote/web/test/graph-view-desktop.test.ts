// SPDX-License-Identifier: Apache-2.0
// Unit check for the computer layout's graph view framing: omit the back
// arrow from the DOM when the side column frames the view, and keep it on
// the phone layout where no column is supplied.
import { describe, expect, it } from "vitest";
import { renderGraphView, type GraphViewArgs } from "../src/graph-view.js";

function args(column?: string): GraphViewArgs {
  return {
    header: `<header class="topbar"></header>`,
    banner: "",
    column,
    id: "g-wide",
    name: "wide-pipeline",
    summary: null,
    doc: null,
    state: null,
    receivedAt: null,
    connected: true,
    canControl: false,
    controlPending: false,
    controlError: null,
    onControl: () => {},
    onBack: () => {},
  };
}

describe("graph view desktop frame", () => {
  it("omits #graph-back when the desktop column is present", () => {
    const root = document.createElement("div");
    renderGraphView(root, args(`<aside class="desktop-column"></aside>`));
    expect(root.querySelector("#desktop-column-host .desktop-column")).not.toBeNull();
    expect(root.querySelector("#graph-back")).toBeNull();
  });

  it("keeps #graph-back when no desktop column is present (phone)", () => {
    const root = document.createElement("div");
    renderGraphView(root, args(""));
    expect(root.querySelector("#desktop-column-host")).toBeNull();
    expect(root.querySelector("#graph-back")).not.toBeNull();
  });
});
