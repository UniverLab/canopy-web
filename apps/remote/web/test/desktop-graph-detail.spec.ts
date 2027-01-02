// SPDX-License-Identifier: Apache-2.0
// Computer graph detail screen at 1280, 1716 and 2560 px wide:
// shared top bar and side column with no back arrow (way back is logo or
// Overview), sans interface face with mono only on identifiers/counts/notes,
// flat hairline spec rows (no boxes, including the running row whose accent
// stays on .spec-mark), compact #graph-action button, and whole drawings
// (both the 20-node g-wide and the branched g-builder with ensembles)
// opened fitted inside their stage, matching Fit and keeping the current
// node label readable at >= 11 px while hiding smaller non-current labels
// until hover, focus, or zoom.
import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [1280, 1716, 2560] as const;

async function openGraph(page: Page, id: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/fake.html?board=on");
  const card = page.locator(`.graph-card[data-graph="${id}"]`);
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator("main.graph-view")).toBeVisible();
  await expect(page.locator("#graph-stage .plate-svg")).toBeVisible();
}

async function measureFit(page: Page) {
  return page.evaluate(() => {
    const plate = document.querySelector<HTMLElement>("#graph-stage figure.plate.is-live");
    const svg = document.querySelector<SVGSVGElement>("#graph-stage .plate-svg");
    const stage = document.querySelector<HTMLElement>("#graph-stage");
    const doc = document.scrollingElement ?? document.documentElement;
    if (!plate || !svg || !stage) {
      return null;
    }
    const sr = stage.getBoundingClientRect();
    const pr = plate.getBoundingClientRect();
    const vr = svg.getBoundingClientRect();
    return {
      transform: svg.style.transform,
      small: plate.classList.contains("is-labels-small"),
      stage: { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom },
      plate: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width, height: pr.height },
      svg: { left: vr.left, right: vr.right, top: vr.top, bottom: vr.bottom, width: vr.width, height: vr.height },
      scrollWidth: doc.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: doc.scrollHeight,
      innerHeight: window.innerHeight,
    };
  });
}

function expectWholeInside(fit: NonNullable<Awaited<ReturnType<typeof measureFit>>>, width: number): void {
  expect(fit.plate.left).toBeGreaterThanOrEqual(fit.stage.left - 1);
  expect(fit.plate.right).toBeLessThanOrEqual(fit.stage.right + 1);
  expect(fit.plate.top).toBeGreaterThanOrEqual(fit.stage.top - 1);
  expect(fit.plate.bottom).toBeLessThanOrEqual(fit.stage.bottom + 1);
  expect(fit.svg.left).toBeGreaterThanOrEqual(fit.plate.left - 1);
  expect(fit.svg.right).toBeLessThanOrEqual(fit.plate.right + 1);
  expect(fit.svg.top).toBeGreaterThanOrEqual(fit.plate.top - 1);
  expect(fit.svg.bottom).toBeLessThanOrEqual(fit.plate.bottom + 1);
  expect(fit.svg.width > fit.plate.width * 0.9 || fit.svg.height > fit.plate.height * 0.9).toBe(true);
  expect(fit.innerWidth).toBe(width);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.innerWidth);
  expect(fit.scrollHeight).toBeLessThanOrEqual(fit.innerHeight);
}

for (const width of WIDTHS) {
  test(`frames graph detail with sans face, flat rows, compact action and fitted 20-node plate at ${width}px`, async ({
    page,
  }) => {
    await openGraph(page, "g-wide", width);

    // Shared frame: top bar and side column visible, no back arrow, no footer.
    await expect(page.locator(".topbar")).toBeVisible();
    await expect(page.locator(".desktop-column")).toBeVisible();
    await expect(page.locator("#graph-back")).toHaveCount(0);
    await expect(page.locator("footer.look-colophon")).toHaveCount(0);

    // Sans interface face on title, heading and row names; mono on identifiers and counts.
    const faces = await page.evaluate(() => {
      const styleOf = (selector: string): CSSStyleDeclaration | null => {
        const el = document.querySelector(selector);
        return el === null ? null : getComputedStyle(el);
      };
      const title = styleOf(".graph-title");
      const heading = styleOf(".graph-specs h2");
      const specName = styleOf(".spec-row .spec-name");
      const specCode = styleOf(".spec-row .spec-code");
      const specAttempts = styleOf(".spec-row .spec-attempts");
      const count = styleOf("#graph-count");
      const action = document.querySelector<HTMLElement>("#graph-action");
      const actionStyle = action ? getComputedStyle(action) : null;
      const actionIcon = action?.querySelector<SVGElement>(".icon") ?? null;
      return {
        titleFont: title?.fontFamily ?? "",
        titleWeight: title?.fontWeight ?? "",
        headingFont: heading?.fontFamily ?? "",
        specNameFont: specName?.fontFamily ?? "",
        specCodeFont: specCode?.fontFamily ?? "",
        specAttemptsFont: specAttempts?.fontFamily ?? "",
        countFont: count?.fontFamily ?? "",
        actionFontSize: actionStyle ? parseFloat(actionStyle.fontSize) : 0,
        actionHeight: action ? action.getBoundingClientRect().height : 0,
        actionIconW: actionIcon ? actionIcon.getBoundingClientRect().width : 0,
      };
    });
    for (const face of [faces.titleFont, faces.headingFont, faces.specNameFont]) {
      expect(face).toContain("system-ui");
      expect(face).not.toContain("Garamond");
    }
    expect(faces.titleWeight).toBe("600");
    for (const mono of [faces.specCodeFont, faces.specAttemptsFont, faces.countFont]) {
      expect(mono).toMatch(/mono/i);
    }
    expect(faces.actionFontSize).toBeCloseTo(13.6, 0);
    expect(faces.actionHeight).toBeLessThanOrEqual(36);
    expect(faces.actionIconW).toBeCloseTo(14, 0);

    // Spec rows are flat with a thin bottom divider only — including the running row.
    const rows = page.locator("#spec-list .spec-row");
    await expect(rows).toHaveCount(4);
    const rowStyles = await page.evaluate(() => {
      return [...document.querySelectorAll<HTMLElement>("#spec-list .spec-row")].map((row) => {
        const style = getComputedStyle(row);
        const mark = row.querySelector<HTMLElement>(".spec-mark");
        return {
          status: row.dataset["status"] ?? "",
          top: style.borderTopWidth,
          right: style.borderRightWidth,
          bottom: style.borderBottomWidth,
          left: style.borderLeftWidth,
          radius: style.borderRadius,
          bg: style.backgroundColor,
          markColor: mark ? getComputedStyle(mark).color : "",
        };
      });
    });
    for (const row of rowStyles) {
      expect(row.top).toBe("0px");
      expect(row.right).toBe("0px");
      expect(row.left).toBe("0px");
      expect(row.bottom).toBe("1px");
      expect(row.radius).toBe("0px");
      expect(row.bg).toBe("rgba(0, 0, 0, 0)");
    }
    const runningRow = rowStyles.find((row) => row.status === "running");
    const pendingRow = rowStyles.find((row) => row.status === "pending");
    expect(runningRow).toBeDefined();
    expect(pendingRow).toBeDefined();
    expect(runningRow?.markColor).not.toBe(pendingRow?.markColor);

    // The 20-node plate opens whole and fitted, identical to pressing Fit.
    const plateNodes = page.locator("#graph-stage .plate-svg g.node");
    await expect(plateNodes).toHaveCount(20);
    const opened = await measureFit(page);
    expect(opened).not.toBeNull();
    expectWholeInside(opened!, width);

    await page.locator('#graph-stage .plate-controls button[aria-label="Fit the graph"]').click();
    const fitted = await measureFit(page);
    expect(fitted).not.toBeNull();
    expectWholeInside(fitted!, width);
    expect(opened!.transform).toBe(fitted!.transform);

    // When labels would shrink below 11 px, the current node stays readable
    // at >= 11 px while other nodes hide until hovered or focused.
    if (opened!.small) {
      const checkLabel = (name: string) =>
        page.evaluate((nodeName) => {
          const svg = document.querySelector<SVGSVGElement>("#graph-stage .plate-svg");
          const label = document.querySelector<SVGTextElement>(
            `#graph-stage .plate-svg g.node[data-name="${nodeName}"] .label`,
          );
          if (!svg || !label) {
            return null;
          }
          const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
          const vbW = vb[2] ?? 0;
          const scale = vbW > 0 ? svg.getBoundingClientRect().width / vbW : 0;
          const style = getComputedStyle(label);
          return {
            opacity: style.opacity,
            screenPx: parseFloat(style.fontSize) * scale,
          };
        }, name);

      const current = await checkLabel("step-2");
      expect(current).not.toBeNull();
      expect(current!.opacity).toBe("1");
      expect(current!.screenPx).toBeGreaterThanOrEqual(10.9);

      const other = await checkLabel("step-5");
      expect(other).not.toBeNull();
      expect(other!.opacity).toBe("0");

      await page.locator('#graph-stage .plate-svg g.node[data-name="step-5"]').focus();
      const focused = await checkLabel("step-5");
      expect(focused!.opacity).toBe("1");
      expect(focused!.screenPx).toBeGreaterThanOrEqual(10.9);
    }

    // Way back is the Overview entry or logo.
    await page.locator('.desktop-column [data-column="overview"]').click();
    await expect(page.locator("#home-pane-overview")).toBeVisible();
  });

  test(`opens branched g-builder fitted with ensemble labels inside their boxes at ${width}px`, async ({
    page,
  }) => {
    await openGraph(page, "g-builder", width);

    const opened = await measureFit(page);
    expect(opened).not.toBeNull();
    expectWholeInside(opened!, width);

    await page.locator('#graph-stage .plate-controls button[aria-label="Fit the graph"]').click();
    const fitted = await measureFit(page);
    expect(fitted).not.toBeNull();
    expectWholeInside(fitted!, width);
    expect(opened!.transform).toBe(fitted!.transform);

    const groups = await page.evaluate(() => {
      return [...document.querySelectorAll<SVGGElement>("#graph-stage .plate-svg g.ensemble")].map((group) => {
        const box = group.querySelector<SVGRectElement>(".group-box");
        const title = group.querySelector<SVGTextElement>(".group-title");
        const sub = group.querySelector<SVGTextElement>(".group-subtitle");
        const br = box?.getBoundingClientRect();
        const tr = title?.getBoundingClientRect();
        const sr = sub?.getBoundingClientRect();
        return {
          name: group.dataset["name"] ?? "",
          boxRight: br?.right ?? 0,
          boxLeft: br?.left ?? 0,
          titleLeft: tr?.left ?? 0,
          titleRight: tr?.right ?? 0,
          subLeft: sr?.left ?? 0,
          subRight: sr?.right ?? 0,
        };
      });
    });
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) {
      expect(g.titleLeft, `${g.name} title left`).toBeGreaterThanOrEqual(g.boxLeft - 1);
      expect(g.titleRight, `${g.name} title right`).toBeLessThanOrEqual(g.boxRight + 1);
      expect(g.subLeft, `${g.name} sub left`).toBeGreaterThanOrEqual(g.boxLeft - 1);
      expect(g.subRight, `${g.name} sub right`).toBeLessThanOrEqual(g.boxRight + 1);
    }

    if (opened!.small) {
      const current = await page.evaluate(() => {
        const svg = document.querySelector<SVGSVGElement>("#graph-stage .plate-svg");
        const node = document.querySelector<SVGGElement>(
          '#graph-stage .plate-svg g.node[data-name="Lock repo"]',
        );
        const label = node?.querySelector<SVGTextElement>(".label");
        const harness = node?.querySelector<SVGTextElement>(".harness");
        if (!svg || !label) {
          return null;
        }
        const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
        const vbW = vb[2] ?? 0;
        const scale = vbW > 0 ? svg.getBoundingClientRect().width / vbW : 0;
        return {
          opacity: getComputedStyle(label).opacity,
          screenPx: parseFloat(getComputedStyle(label).fontSize) * scale,
          harnessOpacity: harness ? getComputedStyle(harness).opacity : null,
        };
      });
      expect(current).not.toBeNull();
      expect(current!.opacity).toBe("1");
      expect(current!.screenPx).toBeGreaterThanOrEqual(10.9);
      if (current!.harnessOpacity !== null) {
        expect(current!.harnessOpacity).toBe("0");
      }
    }

    // Every visible label is measured on screen, just opened and after
    // zooming in: ensemble titles stay readable at >= 11 px while
    // subtitles, member numbers and edge labels hide until zoomed in;
    // every title carries the full name and the member count for its
    // tooltip.
    const measureLabels = () =>
      page.evaluate(() => {
        const plate = document.querySelector<HTMLElement>("#graph-stage figure.plate.is-live");
        const svg = document.querySelector<SVGSVGElement>("#graph-stage .plate-svg");
        if (!svg) {
          return null;
        }
        const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
        const vbW = vb[2] ?? 0;
        const scale = vbW > 0 ? svg.getBoundingClientRect().width / vbW : 0;
        const screenPx = (el: Element | null): number | null =>
          el === null ? null : parseFloat(getComputedStyle(el).fontSize) * scale;
        const opacity = (el: Element | null): string | null =>
          el === null ? null : getComputedStyle(el).opacity;
        const currentLabel = document.querySelector<SVGTextElement>(
          '#graph-stage .plate-svg g.node[data-name="Lock repo"] .label',
        );
        return {
          small: plate?.classList.contains("is-labels-small") ?? false,
          groups: [...document.querySelectorAll<SVGGElement>("#graph-stage .plate-svg g.ensemble")].map(
            (group) => {
              const title = group.querySelector<SVGTextElement>(".group-title");
              const subtitle = group.querySelector<SVGTextElement>(".group-subtitle");
              return {
                name: group.dataset["name"] ?? "",
                titlePx: screenPx(title),
                titleOpacity: opacity(title),
                tip: title?.querySelector("title")?.textContent ?? null,
                subtitlePx: screenPx(subtitle),
                subtitleOpacity: opacity(subtitle),
                memberPx: [...group.querySelectorAll(".member-label")].map((member) =>
                  screenPx(member),
                ),
                memberOpacities: [...group.querySelectorAll(".member-label")].map(
                  (member) => getComputedStyle(member).opacity,
                ),
              };
            },
          ),
          edges: [...document.querySelectorAll("#graph-stage .plate-svg .edge-label")].map((el) => ({
            px: screenPx(el),
            opacity: getComputedStyle(el).opacity,
          })),
          nodes: [...document.querySelectorAll<SVGGElement>("#graph-stage .plate-svg g.node")].map(
            (node) => ({
              name: node.dataset["name"] ?? "",
              px: screenPx(node.querySelector(".label")),
              opacity: opacity(node.querySelector(".label")),
            }),
          ),
          currentPx: screenPx(currentLabel),
          currentOpacity: opacity(currentLabel),
        };
      });

    const labelled = await measureLabels();
    expect(labelled).not.toBeNull();
    expect(labelled!.groups.length).toBeGreaterThan(0);
    expect(labelled!.nodes.length).toBeGreaterThan(0);
    for (const group of labelled!.groups) {
      expect(group.titlePx).not.toBeNull();
      expect(group.titlePx!).toBeGreaterThanOrEqual(10.9);
      expect(group.titleOpacity).toBe("1");
      expect(group.tip).toContain(group.name);
      expect(group.tip).toMatch(/· \d+\/\d+ members/);
      expect(group.subtitlePx).not.toBeNull();
      expect(group.memberPx.length).toBeGreaterThan(0);
      for (const px of group.memberPx) {
        expect(px).not.toBeNull();
      }
      expect(group.memberOpacities.length).toBeGreaterThan(0);
    }
    for (const edge of labelled!.edges) {
      expect(edge.px).not.toBeNull();
    }
    for (const node of labelled!.nodes) {
      expect(node.px).not.toBeNull();
    }
    expect(labelled!.currentPx).not.toBeNull();
    expect(labelled!.currentPx!).toBeGreaterThanOrEqual(10.9);
    expect(labelled!.currentOpacity).toBe("1");
    for (const group of labelled!.groups) {
      if (group.subtitleOpacity === "1") {
        expect(group.subtitlePx!).toBeGreaterThanOrEqual(10.9);
      }
      group.memberOpacities.forEach((opacity, index) => {
        if (opacity === "1") {
          expect(group.memberPx[index]!).toBeGreaterThanOrEqual(10.9);
        }
      });
    }
    for (const edge of labelled!.edges) {
      if (edge.opacity === "1") expect(edge.px!).toBeGreaterThanOrEqual(10.9);
    }

    if (labelled!.small) {
      for (const group of labelled!.groups) {
        expect(group.subtitleOpacity).toBe("0");
        for (const opacity of group.memberOpacities) {
          expect(opacity).toBe("0");
        }
      }
      for (const edge of labelled!.edges) {
        expect(edge.opacity).toBe("0");
      }
    } else {
      for (const group of labelled!.groups) {
        expect(group.subtitleOpacity).toBe("1");
        for (const opacity of group.memberOpacities) {
          expect(opacity).toBe("1");
        }
      }
      for (const edge of labelled!.edges) {
        expect(edge.opacity).toBe("1");
      }
    }

    // Zoom until labels reach the shared 11 px cutoff or the viewport's
    // maximum zoom. At either point, every visible label must be >= 11 px.
    const zoomIn = page.locator('#graph-stage .plate-controls button[aria-label="Zoom in"]');
    for (let i = 0; i < 12; i += 1) {
      const small = await page.evaluate(
        () =>
          document
            .querySelector("#graph-stage figure.plate.is-live")
            ?.classList.contains("is-labels-small") ?? false,
      );
      if (!small) {
        break;
      }
      await zoomIn.click();
    }
    const zoomed = await measureLabels();
    expect(zoomed).not.toBeNull();
    expect(zoomed!.groups.length).toBeGreaterThan(0);
    for (const group of zoomed!.groups) {
      expect(group.titlePx!).toBeGreaterThanOrEqual(10.9);
      expect(group.titleOpacity).toBe("1");
      expect(group.subtitlePx).not.toBeNull();
      if (zoomed!.small) {
        expect(group.subtitleOpacity).toBe("0");
        expect(group.memberOpacities.every((opacity) => opacity === "0")).toBe(true);
      } else {
        expect(group.subtitleOpacity).toBe("1");
        expect(group.subtitlePx!).toBeGreaterThanOrEqual(10.9);
        group.memberOpacities.forEach((opacity, index) => {
          expect(opacity).toBe("1");
          expect(group.memberPx[index]!).toBeGreaterThanOrEqual(10.9);
        });
      }
    }
    for (let gi = 0; gi < zoomed!.groups.length; gi += 1) {
      expect(zoomed!.groups[gi]!.subtitlePx!).toBeGreaterThan(labelled!.groups[gi]!.subtitlePx!);
      for (let mi = 0; mi < zoomed!.groups[gi]!.memberPx.length; mi += 1) {
        expect(zoomed!.groups[gi]!.memberPx[mi]!).toBeGreaterThan(
          labelled!.groups[gi]!.memberPx[mi]!,
        );
      }
    }
    for (const edge of zoomed!.edges) {
      expect(edge.px).not.toBeNull();
      expect(edge.opacity).toBe(zoomed!.small ? "0" : "1");
      if (edge.opacity === "1") expect(edge.px!).toBeGreaterThanOrEqual(10.9);
    }
    expect(zoomed!.edges.length).toBe(labelled!.edges.length);
    for (let ei = 0; ei < zoomed!.edges.length; ei += 1) {
      expect(zoomed!.edges[ei]!.px!).toBeGreaterThan(labelled!.edges[ei]!.px!);
    }
    for (const node of zoomed!.nodes) {
      if (node.opacity === "1") expect(node.px!).toBeGreaterThanOrEqual(10.9);
    }
    expect(zoomed!.currentPx!).toBeGreaterThanOrEqual(10.9);
    expect(zoomed!.currentOpacity).toBe("1");
  });
}
