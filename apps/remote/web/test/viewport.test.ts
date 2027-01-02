// SPDX-License-Identifier: Apache-2.0
// The shared plate viewer in the DOM: mounting sets the fit, a drag pans,
// `replaceSvg` keeps the view when the drawing's size is unchanged and
// refits when it grows, and `dispose` takes every listener and control
// away. happy-dom has no layout, so the viewport is stubbed on the figure.
import { afterEach, describe, expect, it } from "vitest";
import {
  mountPlateViewer,
  type PlateLabels,
  type PlateViewer,
} from "../../../../packages/plate/viewport.js";

const LABELS: PlateLabels = {
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  fit: "Fit",
  fitLabel: "Fit the graph",
};

const VIEWPORT = { w: 800, h: 400 };

function svgOf(w: number, h: number): string {
  return (
    `<svg class="plate-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    `<rect width="${w}" height="${h}"/></svg>`
  );
}

function figureOf(w: number, h: number): HTMLElement {
  const figure = document.createElement("figure");
  figure.className = "plate";
  figure.dataset["plate"] = "";
  figure.innerHTML = svgOf(w, h);
  Object.defineProperty(figure, "clientWidth", { value: VIEWPORT.w, configurable: true });
  Object.defineProperty(figure, "clientHeight", { value: VIEWPORT.h, configurable: true });
  document.body.append(figure);
  return figure;
}

function setup(w = 400, h = 200): { figure: HTMLElement; viewer: PlateViewer } {
  const figure = figureOf(w, h);
  const viewer = mountPlateViewer(figure, LABELS);
  if (viewer === null) {
    throw new Error("the figure did not mount");
  }
  return { figure, viewer };
}

function pointer(figure: HTMLElement, type: string, x: number, y: number): void {
  figure.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true }),
  );
}

function drag(figure: HTMLElement, from: [number, number], to: [number, number]): void {
  pointer(figure, "pointerdown", from[0], from[1]);
  pointer(figure, "pointermove", to[0], to[1]);
  pointer(figure, "pointerup", to[0], to[1]);
}

function svgIn(figure: HTMLElement): SVGSVGElement {
  return figure.querySelector("svg.plate-svg") as SVGSVGElement;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("mountPlateViewer", () => {
  it("fits the drawing to the viewport and adds the three controls", () => {
    const { figure } = setup();
    // 400 × 200 content in an 800 × 400 viewport fits at scale 2.
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(2)");
    expect(figure.classList.contains("is-live")).toBe(true);
    expect(figure.style.getPropertyValue("--plate-ratio")).toBe("400 / 200");
    const controls = [...figure.querySelectorAll(".plate-controls button")];
    expect(controls.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Zoom out",
      "Zoom in",
      "Fit the graph",
    ]);
  });

  it("answers null for a figure without a sized svg", () => {
    const figure = document.createElement("figure");
    figure.className = "plate";
    figure.innerHTML = `<svg class="plate-svg"></svg>`;
    expect(mountPlateViewer(figure, LABELS)).toBeNull();
  });
});

describe("replaceSvg", () => {
  it("keeps a panned and zoomed view when the drawing keeps its size", () => {
    const { figure, viewer } = setup();
    drag(figure, [100, 100], [150, 130]);
    const old = svgIn(figure);
    const kept = old.style.transform;
    expect(kept).not.toBe("translate(0px, 0px) scale(2)");

    viewer.replaceSvg(svgOf(400, 200));
    const next = svgIn(figure);
    expect(next).not.toBe(old);
    expect(next.style.transform).toBe(kept);
  });

  it("refits when the new drawing has a different size", () => {
    const { figure, viewer } = setup();
    drag(figure, [100, 100], [150, 130]);
    expect(svgIn(figure).style.transform).not.toBe("translate(0px, 0px) scale(2)");

    viewer.replaceSvg(svgOf(800, 400));
    // 800 × 400 content in an 800 × 400 viewport fits at scale 1.
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(1)");
    expect(figure.style.getPropertyValue("--plate-ratio")).toBe("800 / 400");
  });
});

describe("fitOnResize", () => {
  function resizeViewport(figure: HTMLElement, w: number, h: number): void {
    Object.defineProperty(figure, "clientWidth", { value: w, configurable: true });
    Object.defineProperty(figure, "clientHeight", { value: h, configurable: true });
    window.dispatchEvent(new Event("resize"));
  }

  it("refits on window resize before the person interacts, not after", () => {
    const { figure, viewer } = setup();
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(2)");
    // The window narrows: the untouched drawing refits to the new size.
    resizeViewport(figure, 400, 200);
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(1)");
    // A drag stops the autofit: the next resize keeps the moved view.
    drag(figure, [100, 100], [150, 130]);
    const moved = svgIn(figure).style.transform;
    expect(moved).not.toBe("translate(0px, 0px) scale(1)");
    resizeViewport(figure, 800, 400);
    expect(svgIn(figure).style.transform).toBe(moved);
    viewer.dispose();
  });

  it("the Fit control refits and re-arms the autofit", () => {
    const { figure, viewer } = setup();
    drag(figure, [100, 100], [150, 130]);
    expect(svgIn(figure).style.transform).not.toBe("translate(0px, 0px) scale(2)");
    const fit = [...figure.querySelectorAll(".plate-controls button")].find(
      (button) => button.getAttribute("aria-label") === "Fit the graph",
    );
    expect(fit).toBeDefined();
    (fit as HTMLButtonElement).click();
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(2)");
    resizeViewport(figure, 400, 200);
    expect(svgIn(figure).style.transform).toBe("translate(0px, 0px) scale(1)");
    viewer.dispose();
  });
});

describe("readability labels and focus", () => {
  const BARE = "translate(0px, 0px) scale(0.8)";

  function readableFigure(cx: number, cy: number): HTMLElement {
    const figure = document.createElement("figure");
    figure.className = "plate";
    // 1000 × 500 content in an 800 × 400 viewport fits at 0.8. With
    // viewBox 200 × 100, pxPerUnit is 5, so s = 5 * 0.8 = 4 px/vb and
    // 2.3 * 4 = 9.2 px < 11 px.
    figure.innerHTML =
      `<svg class="plate-svg" viewBox="0 0 200 100" width="1000" height="500">` +
      `<g class="node" data-state="running" data-cx="${cx}" data-cy="${cy}"></g>` +
      `<g class="member" data-name="team" data-i="1"></g></svg>`;
    Object.defineProperty(figure, "clientWidth", { value: VIEWPORT.w, configurable: true });
    Object.defineProperty(figure, "clientHeight", { value: VIEWPORT.h, configurable: true });
    document.body.append(figure);
    return figure;
  }

  function controlButton(figure: HTMLElement, label: string): HTMLButtonElement {
    const button = [...figure.querySelectorAll(".plate-controls button")].find(
      (candidate) => candidate.getAttribute("aria-label") === label,
    );
    if (button === undefined) {
      throw new Error(`no control: ${label}`);
    }
    return button as HTMLButtonElement;
  }

  it("opens fitted, marks small labels with --plate-label-min-vb, and makes units focusable", () => {
    const figure = readableFigure(20, 25);
    const viewer = mountPlateViewer(figure, LABELS, { minLabelPx: 11 });
    if (viewer === null) {
      throw new Error("the figure did not mount");
    }
    expect(svgIn(figure).style.transform).toBe(BARE);
    expect(figure.classList.contains("is-labels-small")).toBe(true);
    // ceil(11 / (5 * 0.8) * 100) / 100 = 2.75px
    expect(figure.style.getPropertyValue("--plate-label-min-vb")).toBe("2.75px");
    expect(figure.querySelector("g.node")?.getAttribute("tabindex")).toBe("0");
    expect(figure.querySelector("g.member")?.getAttribute("tabindex")).toBe("0");

    // Wandering then replacing the svg keeps the wandered view and sets tabindex on new nodes.
    drag(figure, [100, 100], [150, 130]);
    const wandered = svgIn(figure).style.transform;
    expect(wandered).not.toBe(BARE);
    viewer.replaceSvg(
      `<svg class="plate-svg" viewBox="0 0 200 100" width="1000" height="500">` +
        `<g class="node" data-state="running" data-cx="70" data-cy="25"></g>` +
        `<g class="member" data-name="team" data-i="1"></g></svg>`,
    );
    expect(svgIn(figure).style.transform).toBe(wandered);
    expect(figure.querySelector("g.node")?.getAttribute("tabindex")).toBe("0");
    expect(figure.querySelector("g.member")?.getAttribute("tabindex")).toBe("0");

    // Zooming in until the smallest label reaches 11 px clears the small-label state.
    for (let i = 0; i < 12 && figure.classList.contains("is-labels-small"); i += 1) {
      controlButton(figure, "Zoom in").click();
    }
    expect(figure.classList.contains("is-labels-small")).toBe(false);
    expect(figure.style.getPropertyValue("--plate-label-min-vb")).toBe("");

    // Fit returns to the whole drawing and re-enables .is-labels-small.
    controlButton(figure, "Fit the graph").click();
    expect(svgIn(figure).style.transform).toBe(BARE);
    expect(figure.classList.contains("is-labels-small")).toBe(true);
    expect(figure.style.getPropertyValue("--plate-label-min-vb")).toBe("2.75px");

    // Dispose clears both the class and the CSS custom property.
    viewer.dispose();
    expect(figure.classList.contains("is-labels-small")).toBe(false);
    expect(figure.style.getPropertyValue("--plate-label-min-vb")).toBe("");
  });
});

describe("dispose", () => {
  it("removes the controls and stops responding to pointer events", () => {
    const { figure, viewer } = setup();
    const svg = svgIn(figure);
    const fitted = svg.style.transform;
    viewer.dispose();
    expect(figure.querySelectorAll(".plate-controls").length).toBe(0);
    expect(figure.classList.contains("is-live")).toBe(false);
    drag(figure, [100, 100], [150, 130]);
    expect(svg.style.transform).toBe(fitted);
  });
});
