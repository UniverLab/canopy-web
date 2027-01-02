// SPDX-License-Identifier: Apache-2.0
// The shared plate viewer in the DOM: mounting sets the fit, a drag pans,
// `replaceSvg` keeps the view when the drawing's size is unchanged and
// refits when it grows, and `dispose` takes every listener and control
// away. happy-dom has no layout, so the viewport is stubbed on the figure.
import { afterEach, describe, expect, it } from "vitest";
import {
  LABEL_SEAT_PX,
  mountPlateViewer,
  seatShift,
  type PlateLabels,
  type PlateViewer,
  type SeatRect,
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

describe("refitTitles", () => {
  const FULL = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  function titledFigure(): HTMLElement {
    const figure = document.createElement("figure");
    figure.className = "plate";
    // ViewBox 200 wide with a width attr of 1000: the fit zoom is 0.8,
    // so the small-mode size is 2.75 viewBox units. The 6-unit box clips
    // the 26-letter name; the 2-unit box stays cut.
    figure.innerHTML =
      `<svg class="plate-svg" viewBox="0 0 200 100" width="1000" height="500">` +
      `<text class="group-title" data-full="${FULL}" data-w="6" ` +
      `style="font-size:var(--plate-label-min-vb,2.3px)"><title>${FULL} · 1/2 members</title>${FULL}</text>` +
      `<text class="group-title" data-full="${FULL}" data-w="2" ` +
      `style="font-size:var(--plate-label-min-vb,2.3px)"><title>${FULL} · 1/2 members</title>${FULL}</text></svg>`;
    Object.defineProperty(figure, "clientWidth", { value: VIEWPORT.w, configurable: true });
    Object.defineProperty(figure, "clientHeight", { value: VIEWPORT.h, configurable: true });
    document.body.append(figure);
    return figure;
  }

  function shownText(title: Element | null): string {
    if (title === null) {
      return "";
    }
    return [...title.childNodes]
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent ?? "")
      .join("");
  }

  it("clips to the box while small and shows more letters when zooming in", () => {
    const figure = titledFigure();
    const viewer = mountPlateViewer(figure, LABELS, { minLabelPx: 11 });
    if (viewer === null) {
      throw new Error("the figure did not mount");
    }
    expect(figure.classList.contains("is-labels-small")).toBe(true);
    const titles = [...figure.querySelectorAll("text.group-title[data-full]")];
    expect(titles.length).toBe(2);
    // A computed px on SVG text is already a viewBox unit: 2.75 * 0.6
    // fits 3 chars in the 6-unit box and 1 in the 2-unit box.
    expect(shownText(titles[0])).toBe(`${FULL.slice(0, 2)}…`);
    expect(shownText(titles[1])).toBe(`…`);
    // The tooltip keeps the full name and the member count.
    for (const title of titles) {
      expect(title.querySelector("title")?.textContent).toBe(`${FULL} · 1/2 members`);
    }

    // One zoom step shrinks the small-mode size to 2.2 px: both boxes
    // fit more letters, while the narrow one keeps its ellipsis.
    const zoomIn = [...figure.querySelectorAll(".plate-controls button")].find(
      (button) => button.getAttribute("aria-label") === "Zoom in",
    );
    const beforeWide = shownText(titles[0]);
    expect(zoomIn).toBeDefined();
    (zoomIn as HTMLButtonElement).click();
    expect(figure.classList.contains("is-labels-small")).toBe(true);
    const refit = [...figure.querySelectorAll("text.group-title[data-full]")];
    expect(shownText(refit[0]).length).toBeGreaterThan(beforeWide.length);
    expect(shownText(refit[0])).toBe(`${FULL.slice(0, 3)}…`);
    expect(shownText(refit[1]).endsWith("…")).toBe(true);
    expect(refit[1]?.querySelector("title")?.textContent).toBe(`${FULL} · 1/2 members`);
    viewer.dispose();
  });
});

describe("seatShift", () => {
  const box = (left: number, top: number, right: number, bottom: number): SeatRect => ({
    left,
    top,
    right,
    bottom,
  });

  it("answers null when the name already clears every box and name", () => {
    expect(seatShift(box(0, 0, 10, 4), [box(20, 0, 40, 20), box(0, 10, 10, 14)])).toBeNull();
  });

  it("moves left past a box edge on the right, keeping a pixel to spare", () => {
    // The Lock repo shape: the name crosses the Designer box edge by 7 px.
    const label = box(0, 0, 58, 13);
    const designer = box(51, -30, 130, 40);
    const shift = seatShift(label, [designer]);
    expect(shift).toBe(-(58 - 51 + LABEL_SEAT_PX));
    // Riding the shift clears the box with the spare pixel intact.
    const moved = box(label.left + (shift ?? 0), label.top, label.right + (shift ?? 0), label.bottom);
    expect(moved.right).toBeLessThanOrEqual(designer.left - LABEL_SEAT_PX);
  });

  it("picks the smaller escape when both sides are blocked", () => {
    const label = box(0, 0, 58, 13);
    const shift = seatShift(label, [box(51, -30, 130, 40), box(-60, -30, -50, 40)]);
    // Left needs 8 px, right needs 108 px: the seat goes left.
    expect(shift).toBe(-(58 - 51 + LABEL_SEAT_PX));
  });

  it("ignores boxes the name does not vertically overlap", () => {
    expect(seatShift(box(0, 0, 10, 4), [box(5, 20, 40, 40)])).toBeNull();
  });

  it("ignores empty rects, as happy-dom measures", () => {
    expect(seatShift(box(0, 0, 0, 0), [box(5, 0, 40, 40)])).toBeNull();
    expect(seatShift(box(0, 0, 10, 4), [box(5, 5, 5, 5)])).toBeNull();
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
