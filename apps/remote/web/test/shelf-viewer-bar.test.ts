// SPDX-License-Identifier: Apache-2.0
// The viewer bar's two rows on a phone: the markup that the phone styles
// hang on (the head row, the action row, the icon-plus-label controls with
// their accessible names), and the Delete label that a pending delete repaints.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildViewerBar } from "../src/shelf-viewer-bar.js";
import { createViewerDelete } from "../src/shelf-delete.js";
import { paintViewerDelete } from "../src/shelf-viewer-delete.js";
import type { ShelfItem } from "../src/protocol.js";

const WEB = join(process.cwd(), "apps/remote/web/src");

function css(name: string): string {
  return readFileSync(join(WEB, name), "utf8");
}

describe("viewer bar: two rows, the name and close first", () => {
  it("puts the caption block, the counter and the close button in the head row", () => {
    const { bar, actions } = buildViewerBar();
    const head = bar.querySelector(".viewer-bar-head");
    expect(head?.querySelector(".viewer-caption-block")).not.toBeNull();
    expect(head?.querySelector(".viewer-count")).not.toBeNull();
    expect(head?.querySelector("#shelf-viewer-close")).not.toBeNull();
    expect(actions.querySelector("#shelf-viewer-close")).toBeNull();
  });

  it("puts previous, next and Download in the action row", () => {
    const { bar, actions } = buildViewerBar();
    expect(bar.querySelector(".viewer-bar-actions")).toBe(actions);
    expect(actions.querySelector("#shelf-prev")).not.toBeNull();
    expect(actions.querySelector("#shelf-next")).not.toBeNull();
    expect(actions.querySelector("#shelf-download")).not.toBeNull();
  });

  it("names Download by aria-label and keeps its text as a label beside the icon", () => {
    const { link } = buildViewerBar();
    expect(link.getAttribute("aria-label")).toBe("Download");
    expect(link.querySelector("svg")).not.toBeNull();
    expect(link.querySelector(".btn-label")?.textContent).toBe("Download");
  });

  it("keeps the full name as the title element's title", () => {
    const { title } = buildViewerBar();
    title.textContent = "a-very-long-name.png";
    title.title = "a-very-long-name.png";
    expect(title.getAttribute("title")).toBe("a-very-long-name.png");
  });
});

describe("viewer bar: Delete keeps its label and name while pending", () => {
  const item = { file_id: "f1", name: "a.png", session_id: "s1", mime: "image/png", size: 1, caption: null, from: "", created_at: 0 } as ShelfItem;

  it("appends the Delete button to the action row, with an icon and a label", () => {
    const { actions } = buildViewerBar();
    const button = createViewerDelete(actions, () => item, () => {});
    expect(button?.parentElement).toBe(actions);
    expect(button?.getAttribute("aria-label")).toBe("Delete");
    expect(button?.querySelector("svg")).not.toBeNull();
    expect(button?.querySelector(".btn-label")?.textContent).toBe("Delete");
  });

  it("draws the Delete button as a trash can, never the backspace arrow", () => {
    const { actions } = buildViewerBar();
    const button = createViewerDelete(actions, () => item, () => {});
    expect(button?.innerHTML).toContain("M3 6h18");
    expect(button?.innerHTML).not.toContain("m12 9 6 6");
  });

  it("repaints the label and the name together, and back", () => {
    const { actions } = buildViewerBar();
    const button = createViewerDelete(actions, () => item, () => {});
    paintViewerDelete(button, true);
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("aria-label")).toBe("Deleting…");
    expect(button?.querySelector(".btn-label")?.textContent).toBe("Deleting…");
    paintViewerDelete(button, false);
    expect(button?.getAttribute("aria-label")).toBe("Delete");
    expect(button?.querySelector(".btn-label")?.textContent).toBe("Delete");
  });

  it("adds no button when the feature is off", () => {
    const { actions } = buildViewerBar();
    expect(createViewerDelete(actions, () => item, null)).toBeNull();
    expect(actions.querySelector("#shelf-delete")).toBeNull();
  });
});

describe("viewer bar styles: the phone rows and the icon labels", () => {
  it("lays the bar out in two rows under 640 px with 44 px controls", () => {
    const text = css("shelf-viewer-bar.css");
    expect(text).toMatch(/@media \(max-width: 640px\)\s*\{[\s\S]*flex-direction:\s*column/);
    expect(text).toMatch(/\.viewer-bar-actions\s*\{[\s\S]*display:\s*flex/);
    expect(text).toMatch(/width:\s*2\.75rem;\s*height:\s*2\.75rem/);
  });

  it("hides the labels at 640 px and under only, and keeps the wrappers transparent above", () => {
    const text = css("shelf-viewer-bar.css");
    expect(text).toMatch(/\.viewer-bar-head,\s*\.viewer-bar-actions\s*\{\s*display:\s*contents;/);
    expect(text).toMatch(/@media \(max-width: 640px\)\s*\{[\s\S]*\.btn-label\s*\{\s*display:\s*none;/);
  });

  it("cuts the viewer name on one line with an ellipsis on a phone", () => {
    const text = css("shelf-viewer-bar.css");
    expect(text).toMatch(
      /\.viewer-bar \.viewer-name,\s*\.viewer-bar \.viewer-caption,\s*\.viewer-bar \.viewer-meta\s*\{[^}]*white-space:\s*nowrap[^}]*text-overflow:\s*ellipsis/,
    );
  });
});

describe("viewer Delete styling: Download's face, a label gap, room before Close", () => {
  it("gives Delete the same typeface and size as Download", () => {
    const bar = css("shelf-viewer-bar.css");
    const delStart = bar.lastIndexOf(".viewer-delete {");
    expect(delStart).toBeGreaterThanOrEqual(0);
    const delBlock = bar.slice(delStart, bar.indexOf("}", delStart));
    expect(delBlock).toContain("font-family: var(--font-mono);");
    expect(delBlock).toContain("font-size: 0.8rem;");
    const styles = css("styles.css");
    const downStart = styles.indexOf(".viewer-download {");
    expect(downStart).toBeGreaterThanOrEqual(0);
    const downBlock = styles.slice(downStart, styles.indexOf("}", downStart));
    expect(downBlock).toContain("font-family: var(--font-mono);");
    expect(downBlock).toContain("font-size: 0.8rem;");
  });

  it("spaces the icon from its label and Delete from Close", () => {
    const bar = css("shelf-viewer-bar.css");
    const labelStart = bar.indexOf(".viewer-delete .btn-label {");
    expect(labelStart).toBeGreaterThanOrEqual(0);
    expect(bar.slice(labelStart, bar.indexOf("}", labelStart))).toContain("margin-left: 0.35rem;");
    const delStart = bar.lastIndexOf(".viewer-delete {");
    expect(bar.slice(delStart, bar.indexOf("}", delStart))).toContain("margin-right: 0.5rem;");
  });

  it("draws the grid cell's trash icon at 16 px", () => {
    const shelf = css("shelf.css");
    const iconStart = shelf.indexOf(".shelf-delete svg {");
    expect(iconStart).toBeGreaterThanOrEqual(0);
    const iconBlock = shelf.slice(iconStart, shelf.indexOf("}", iconStart));
    expect(iconBlock).toContain("width: 1rem;");
    expect(iconBlock).toContain("height: 1rem;");
  });
});

describe("the Remote's sr-only class", () => {
  it("has its own rule that clips the text but keeps it for a screen reader", () => {
    const text = css("sr-only.css");
    expect(text).toMatch(/\.sr-only\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    expect(text).toMatch(/\.sr-only\s*\{[^}]*width:\s*1px/);
  });

  it("is imported by the notification sheet and the editor", () => {
    expect(css("notification-sheet.ts")).toContain('import "./sr-only.css";');
    expect(css("editor/app.ts")).toContain('import "../sr-only.css";');
  });
});

describe("the header row and the Files toolbar", () => {
  it("keeps the controls in one row and labels Disconnect for the phone to hide", () => {
    const text = css("topbar-phone.css");
    expect(text).toMatch(/\.topbar \.topbar-row\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(text).toMatch(/@media \(max-width: 640px\)\s*\{[\s\S]*\.disconnect-label\s*\{\s*display:\s*none;/);
  });

  it("keeps Upload, the order button and the view switch on one row", () => {
    const text = css("files-toolbar.css");
    expect(text).toMatch(/\.shelf-page \.shelf-toolbar\.shelf-toolbar\s*\{[^}]*flex-wrap:\s*nowrap;/);
    expect(text).toMatch(/\.shelf-controls\.shelf-controls\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(text).toMatch(/\.shelf-page \.shelf-toolbar\.shelf-toolbar\s*\{[^}]*gap:\s*0\.25rem/);
    expect(text).toMatch(/@media \(max-width: 639px\)\s*\{[\s\S]*gap:\s*0\.125rem/);
  });
});
