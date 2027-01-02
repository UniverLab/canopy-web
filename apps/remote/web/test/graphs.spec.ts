// SPDX-License-Identifier: Apache-2.0
// Watching graphs against the fake host: the Graphs tab lists all five
// fixtures, the running graph opens on a plate with one lit node over
// its spec checklist, pushes move the lit node and tick the specs, and
// leaving the view unwatches. The fake host also ticks on its own every
// 2 s while watched, so every assertion here survives extra pushes:
// statuses and counts only ever move forward.
import { expect, test, type Page } from "@playwright/test";

/** The lit unit's key: nodes by name, members by group#index. */
async function litNodeKey(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const lit = document.querySelector('#graph-stage [data-state="running"]');
    if (!lit) {
      return null;
    }
    return `${lit.getAttribute("data-name")}#${lit.getAttribute("data-i") ?? "0"}`;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/fake.html");
  await page.locator('[data-tab="graphs"]').click();
  await expect(page.locator(".graph-row")).toHaveCount(5);
});

test("lists the five graphs with chips, fractions, specs and workdirs", async ({ page }) => {
  // Showing the tab asked the host for the list.
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual(expect.objectContaining({ t: "graphs" }));

  const loop = page.locator('[data-graph="g-loop"]');
  await expect(loop.locator(".graph-name")).toHaveText("palette-loop");
  await expect(loop.locator(".status-chip")).toHaveAttribute("data-status", "running");
  await expect(loop.locator(".graph-count")).toHaveText("1/4");
  await expect(loop.locator(".graph-spec")).toHaveText("Draw the plate");
  await expect(loop.locator(".graph-workdir")).toHaveText("/home/u/demo");

  const done = page.locator('[data-graph="g-done"]');
  await expect(done.locator(".graph-name")).toHaveText("quality-bubble");
  await expect(done.locator(".status-chip")).toHaveAttribute("data-status", "completed");
  await expect(done.locator(".graph-count")).toHaveText("3/3");

  const builder = page.locator('[data-graph="g-builder"]');
  await expect(builder.locator(".graph-name")).toHaveText("canopy-builder");
  await expect(builder.locator(".status-chip")).toHaveAttribute("data-status", "running");
  await expect(builder.locator(".graph-count")).toHaveText("0/3");

  const paused = page.locator('[data-graph="g-paused"]');
  await expect(paused.locator(".graph-name")).toHaveText("paused-sketch");
  await expect(paused.locator(".status-chip")).toHaveAttribute("data-status", "paused");
  await expect(paused.locator(".graph-count")).toHaveText("1/2");

  const failed = page.locator('[data-graph="g-failed"]');
  await expect(failed.locator(".graph-name")).toHaveText("failed-sketch");
  await expect(failed.locator(".status-chip")).toHaveAttribute("data-status", "failed");
  await expect(failed.locator(".graph-count")).toHaveText("2/5");
});

test("watches the running graph live on its plate and checklist", async ({ page }) => {
  await page.locator('[data-graph="g-loop"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  const sent = await page.evaluate(() => window.__fake.sent());
  // The watch carries a non-empty req, or the host refuses the frame.
  const watch = sent.find((frame) => (frame as { t: unknown }).t === "graph_watch") as
    | { req: unknown }
    | undefined;
  expect(sent).toContainEqual(expect.objectContaining({ t: "graph_watch", id: "g-loop" }));
  expect(typeof watch?.req).toBe("string");
  expect(watch?.req).not.toBe("");

  // The header: name, chip and count.
  await expect(page.locator(".graph-title")).toHaveText("palette-loop");
  await expect(page.locator("#graph-chip .status-chip")).toHaveAttribute(
    "data-status",
    "running",
  );
  await expect(page.locator("#graph-count")).toHaveText("1/4");

  // The plate with exactly one lit node, horizontal at every size.
  await expect(page.locator("#graph-stage .plate-svg")).toHaveClass(/plate-h/);
  await expect(page.locator("#graph-stage .state-ring")).toHaveCount(1);
  const lit = page.locator('#graph-stage [data-state="running"]');
  await expect(lit).toHaveCount(1);
  const first = await litNodeKey(page);
  expect(first).not.toBeNull();

  // The checklist in queue order, the running row marked.
  const rows = page.locator("#spec-list .spec-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAttribute("data-status", "completed");
  await expect(rows.nth(1)).toHaveAttribute("data-status", "running");
  await expect(rows.nth(1).locator(".spec-mark")).toHaveAttribute("title", "running");
  await expect(rows.nth(0).locator(".spec-code")).toHaveText("FIX-1");
  await expect(rows.nth(0).locator(".spec-attempts")).toHaveText("×2");

  // A push moves the lit node along the drawing.
  await page.evaluate(() => window.__fake.graphTick());
  await expect.poll(() => litNodeKey(page)).not.toBe(first);
  await expect(page.locator("#graph-stage .state-ring")).toHaveCount(1);

  // A full round completes the running spec and promotes the next one:
  // five ticks always cross a round boundary from any step.
  for (let i = 0; i < 5; i += 1) {
    await page.evaluate(() => window.__fake.graphTick());
  }
  await expect(page.locator('[data-spec="s2"]')).toHaveAttribute("data-status", "completed");
  await expect(page.locator("#spec-list .spec-row[data-status='running']")).toHaveCount(1);
  await expect.poll(() => page.locator("#graph-count").textContent()).not.toBe("1/4");
});

test("pauses the running graph and continues it", async ({ page }) => {
  await page.locator('[data-graph="g-loop"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  const action = page.locator("#graph-action");
  await expect(action).toBeVisible();
  await expect(action).toContainText("Pause");
  await action.click();
  // The request goes out, and the button holds while it is in flight.
  await expect(action).toBeDisabled();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual(
    expect.objectContaining({ t: "graph_control", id: "g-loop", action: "pause" }),
  );
  // The host answers ok and pushes pausing through the live state: the
  // chip words it paused, the button names the transition it is in.
  await expect(action).toContainText("Pausing...");
  await expect(page.locator("#graph-chip .status-chip")).toHaveAttribute(
    "data-status",
    "paused",
  );
  // The next tick settles the pause and offers the way back.
  await page.evaluate(() => window.__fake.graphTick());
  await expect(action).toContainText("Continue");
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page.locator("#graph-chip .status-chip")).toHaveAttribute(
    "data-status",
    "running",
  );
  await expect(action).toContainText("Pause");
});

test("shows a refused continue on the graph note", async ({ page }) => {
  await page.locator('[data-graph="g-loop"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  // A raw continue for the running graph: the host answers busy, and the
  // refusal lands on the view's note, never as a dialog.
  await page.evaluate(() => {
    const control = window.__fake.graphControl;
    if (!control) {
      throw new Error("missing graphControl hook");
    }
    control("continue");
  });
  await expect(page.locator("#graph-note")).toContainText("graph is not paused");
  // The button still offers Pause: nothing went out through it.
  await expect(page.locator("#graph-action")).toContainText("Pause");
  // The next successful action clears the note.
  await page.locator("#graph-action").click();
  await expect(page.locator("#graph-note")).toBeHidden();
  await expect(page.locator("#graph-action")).toContainText("Pausing...");
});

test("shows no pause control against an older host", async ({ page }) => {
  await page.goto("/fake.html?controls=off");
  await page.locator('[data-tab="graphs"]').click();
  await expect(page.locator(".graph-row")).toHaveCount(5);
  await page.locator('[data-graph="g-loop"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  await expect(page.locator("#graph-action")).toBeHidden();
});

test("unwatches when leaving the graph view", async ({ page }) => {
  await page.locator('[data-graph="g-loop"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  await page.evaluate(() => window.__fake.clearSent());
  await page.locator("#graph-back").click();
  await expect(page.locator("main.sessions")).toBeVisible();
  const sent = await page.evaluate(() => window.__fake.sent());
  expect(sent).toContainEqual({ t: "graph_unwatch", id: "g-loop" });
});

for (const size of [
  { width: 360, height: 640 },
  { width: 1280, height: 900 },
]) {
  test(`draws a pan and zoom plate at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.locator('[data-graph="g-loop"]').click();
    await expect(page.locator("main.graph-view")).toBeVisible();

    const plate = page.locator("#graph-stage .plate-svg");
    await expect(plate).toHaveClass(/plate-h/);
    await expect(page.locator("#graph-stage figure.plate.is-live")).toHaveCount(1);

    // The three overlaid controls, each a 44 px target.
    const controls = page.locator(".plate-controls button");
    await expect(controls).toHaveCount(3);
    await expect(controls.nth(0)).toHaveAttribute("aria-label", "Zoom out");
    await expect(controls.nth(1)).toHaveAttribute("aria-label", "Zoom in");
    await expect(controls.nth(2)).toHaveAttribute("aria-label", "Fit the graph");
    for (let index = 0; index < 3; index += 1) {
      const box = await controls.nth(index).boundingBox();
      expect(box?.width).toBe(44);
      expect(box?.height).toBe(44);
    }

    const transform = (): Promise<string> =>
      page.locator("#graph-stage .plate-svg").evaluate((svg) => (svg as SVGSVGElement).style.transform);

    const fitted = await transform();
    expect(fitted).toContain("scale(");

    // Zoom in moves the drawing off the fitted view.
    await controls.nth(1).click();
    await expect.poll(transform).not.toBe(fitted);
    const zoomed = await transform();

    // A push swaps the drawing but keeps the view; the lit node moves.
    const first = await litNodeKey(page);
    await page.evaluate(() => window.__fake.graphTick());
    await expect.poll(() => litNodeKey(page)).not.toBe(first);
    await expect.poll(transform).toBe(zoomed);

    // Fit frames the whole drawing, even when the opening kept labels
    // readable at a closer zoom: the scale is the fit scale, centred.
    await controls.nth(2).click();
    const framed = await page.evaluate(() => {
      const figure = document.querySelector("#graph-stage figure.plate") as HTMLElement | null;
      const svg = document.querySelector("#graph-stage .plate-svg") as SVGSVGElement | null;
      if (!figure || !svg) {
        return null;
      }
      const cw = Number(svg.getAttribute("width"));
      const ch = Number(svg.getAttribute("height"));
      const vw = figure.clientWidth;
      const vh = figure.clientHeight;
      if (!(cw > 0 && ch > 0 && vw > 0 && vh > 0)) {
        return null;
      }
      const z = Math.min(vw / cw, vh / ch);
      return { x: (vw - cw * z) / 2, y: (vh - ch * z) / 2, z };
    });
    expect(framed).not.toBeNull();
    await expect
      .poll(async () => {
        const current = await transform();
        const match = current.match(/translate\(([^,]+)px,\s*([^)]+)px\)\s*scale\(([^)]+)\)/);
        if (!match || !framed) {
          return null;
        }
        return {
          x: Number(match[1]),
          y: Number(match[2]),
          z: Number(match[3]),
        };
      })
      .not.toBeNull();
    const after = await transform();
    const parts = after.match(/translate\(([^,]+)px,\s*([^)]+)px\)\s*scale\(([^)]+)\)/);
    expect(parts).not.toBeNull();
    expect(Math.abs(Number(parts![3]) - framed!.z)).toBeLessThan(0.001);
    expect(Math.abs(Number(parts![1]) - framed!.x)).toBeLessThan(1);
    expect(Math.abs(Number(parts![2]) - framed!.y)).toBeLessThan(1);
  });
}

test("draws the builder plate horizontal at 390 px, handlers below the flow", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-graph="g-builder"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  const plate = page.locator("#graph-stage .plate-svg");
  await expect(plate).toHaveClass(/plate-h/);

  // Error edges hide by default: no amber bus into Resilience, no marks.
  const toggle = page.locator("#graph-error-edges");
  await expect(toggle).not.toBeChecked();
  await expect(plate.locator('[data-bus="Resilience"]')).toHaveCount(0);
  await expect(plate.locator("path.edge.error")).toHaveCount(0);

  // Showing them restores the amber bus into Resilience.
  await toggle.check();
  await expect(plate.locator('[data-bus="Resilience"]')).toHaveCount(1);
  await expect(plate.locator("path.edge.error")).toHaveCount(1);

  // The failure terminals sit in a band below the flow, at or right of
  // Start, and one amber bus enters Resilience.
  const measured = await page.evaluate(() => {
    const svg = document.querySelector("#graph-stage .plate-svg");
    if (svg === null) {
      return null;
    }
    const nodes = [...svg.querySelectorAll("g.node")].map((node) => ({
      name: node.getAttribute("data-name") ?? "",
      lane: node.getAttribute("data-lane") ?? "",
      cx: Number(node.getAttribute("data-cx")),
      cy: Number(node.getAttribute("data-cy")),
      hh: Number(node.getAttribute("data-h")) / 2,
    }));
    const main = nodes.filter((node) => node.lane === "main");
    return {
      start: nodes.find((node) => node.name === "Start") ?? null,
      mainBottom: Math.max(...main.map((node) => node.cy)),
      handlers: nodes.filter((node) => node.lane === "handler"),
    };
  });
  expect(measured).not.toBeNull();
  expect(measured?.handlers.map((handler) => handler.name).sort()).toEqual([
    "Human verdict",
    "Resilience",
  ]);
  for (const handler of measured?.handlers ?? []) {
    expect(handler.cy).toBeGreaterThan(measured?.mainBottom ?? 0);
    expect(handler.cx).toBeGreaterThanOrEqual(measured?.start?.cx ?? 0);
  }

  await expect(plate.locator(".done")).toHaveText("✓ done");
  await expect(plate.locator('[data-done="Relock repo"]')).toHaveCount(1);
  await expect(plate.locator('[data-bus="Resilience"]')).toHaveCount(1);
  await expect(plate.locator('path.edge.error')).toHaveCount(1);

  // Every flow edge — buses included — carries an arrowhead: a plate where
  // a grouped edge lost its marker reads as an unfinished drawing.
  // Centre-run edges carry their arrowhead on a separate `.head` stub, so
  // match each bare flow edge to one marked head (or bus/lane edge) by its
  // class and endpoints, one-to-one.
  const stats = await plate.locator("path.edge:not(.order)").evaluateAll((paths) => {
    const heads = paths.filter((p) => p.classList.contains("head"));
    const flow = paths.filter((p) => !p.classList.contains("head"));
    const marked = (el: Element): boolean => {
      const m = el.getAttribute("marker-end");
      return m !== null && m !== "";
    };
    const keyOf = (el: Element): string =>
      `${["pass", "fail", "error"].find((c) => el.classList.contains(c)) ?? ""}:${el.getAttribute("data-from") ?? ""}->${el.getAttribute("data-to") ?? ""}`;
    let missing = heads.filter((h) => !marked(h)).length;
    missing += flow.filter((p) => p.classList.contains("bus") && !marked(p)).length;
    const headCounts = new Map<string, number>();
    for (const h of heads.filter(marked)) {
      const k = keyOf(h);
      headCounts.set(k, (headCounts.get(k) ?? 0) + 1);
    }
    for (const p of flow) {
      if (p.classList.contains("bus") || marked(p)) {
        continue;
      }
      const k = keyOf(p);
      const left = headCounts.get(k) ?? 0;
      if (left > 0) {
        headCounts.set(k, left - 1);
      } else {
        missing += 1;
      }
    }
    for (const n of headCounts.values()) {
      missing += n;
    }
    return { flow: flow.length, heads: heads.length, missing };
  });
  expect(stats.flow).toBeGreaterThan(0);
  expect(stats.heads).toBeGreaterThan(0);
  expect(stats.missing).toBe(0);

  // The capture: the whole drawing at phone width, band and done terminal
  // included — the acceptance surface for this geometry.
  await plate.evaluate((svg) => svg.scrollIntoView({ block: "start" }));
  const shot = await plate.screenshot({ path: testInfo.outputPath("canopy-builder-390x844.png") });
  await testInfo.attach("canopy-builder-390x844", { body: shot, contentType: "image/png" });

  // A reload remembers the choice: reopening the builder still shows errors.
  await page.reload();
  // The computer layout already shows the graphs in Overview: only the
  // phone taps through the tab.
  if ((await page.locator('[data-tab="graphs"]').count()) > 0) {
    await page.locator('[data-tab="graphs"]').click();
  }
  await page.locator('[data-graph="g-builder"]').click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  await expect(page.locator("#graph-error-edges")).toBeChecked();
  await expect(page.locator('#graph-stage [data-bus="Resilience"]')).toHaveCount(1);

  // Hiding them again drops the bus but keeps Resilience on the plate.
  await page.locator("#graph-error-edges").uncheck();
  await expect(page.locator('#graph-stage [data-bus="Resilience"]')).toHaveCount(0);
  await expect(page.locator('#graph-stage g.node[data-name="Resilience"]')).toHaveCount(1);
});
