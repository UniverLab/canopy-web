// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { slideArrows, SLIDE_STEP_PX } from "../src/arrow-slide.js";

describe("slideArrows", () => {
  it("sends one arrow per full 10 px, moving the reference by whole steps", () => {
    expect(SLIDE_STEP_PX).toBe(10);
    // Press at 100, finger at 125: two Right arrows, reference 120.
    expect(slideArrows(100, 125)).toEqual({ dirs: ["right", "right"], ref: 120 });
    // Back to 109 from 120: one Left arrow, reference 110.
    expect(slideArrows(120, 109)).toEqual({ dirs: ["left"], ref: 110 });
  });

  it("sends nothing under 10 px and keeps the reference", () => {
    expect(slideArrows(100, 109)).toEqual({ dirs: [], ref: 100 });
    expect(slideArrows(100, 91)).toEqual({ dirs: [], ref: 100 });
  });

  it("sends Left arrows when the finger moves left of the reference", () => {
    expect(slideArrows(100, 70)).toEqual({ dirs: ["left", "left", "left"], ref: 70 });
  });

  it("does not lose distance when the finger reverses", () => {
    // 100 -> 115 sends one Right (ref 110), 115 -> 100 sends one Left
    // (ref 100): the 5 px kept in hand is not thrown away.
    const first = slideArrows(100, 115);
    expect(first).toEqual({ dirs: ["right"], ref: 110 });
    expect(slideArrows(first.ref, 100)).toEqual({ dirs: ["left"], ref: 100 });
  });
});
