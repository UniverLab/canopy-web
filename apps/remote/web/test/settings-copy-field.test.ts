// SPDX-License-Identifier: Apache-2.0
// The settings copy field: the code in a monospace field with the copy
// icon inside it at the right, the morph from Copy to Check for two
// seconds on success, and the hand-copy fallback on refusal.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FIELD_FLASH_MS, renderCopyField, wireCopyFields } from "../src/settings-copy-field.js";
import { TERM_COPY_FAILURE } from "../src/term-copy.js";

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("renderCopyField", () => {
  it("puts the command in a field with the icon inside it at the right", () => {
    const root = mount(renderCopyField("canopy remote mcp oauth read", 0, "Copy the command"));
    const field = root.querySelector(".copy-field");
    expect(field).not.toBeNull();
    expect(field?.querySelector("code#ai-chats-text-0")?.textContent).toBe(
      "canopy remote mcp oauth read",
    );
    const button = field?.querySelector<HTMLButtonElement>("button.copy-field-btn");
    expect(button?.getAttribute("data-copy-field")).toBe("0");
    expect(button?.getAttribute("data-copy-text")).toBe("canopy remote mcp oauth read");
    expect(button?.getAttribute("aria-label")).toBe("Copy the command");
    expect(button?.querySelector("[data-copy-icon]")).not.toBeNull();
    expect(root.querySelector('[data-ai-status="0"]')?.getAttribute("role")).toBe("status");
  });
});

describe("wireCopyFields", () => {
  it("morphs Copy to Check for two seconds and copies the command", async () => {
    const root = mount(renderCopyField("canopy remote mcp oauth read", 1, "Copy the address"));
    const copy = vi.fn(async () => true);
    const cleanup = wireCopyFields(root, copy);
    root.querySelector<HTMLButtonElement>("button[data-copy-field]")?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copy).toHaveBeenCalledWith("canopy remote mcp oauth read");
    expect(root.querySelector("[data-copy-icon]")?.getAttribute("data-icon")).toBe("check");
    expect(root.querySelector('[data-ai-status="1"]')?.textContent).toBe("Copied");
    vi.advanceTimersByTime(COPY_FIELD_FLASH_MS);
    expect(root.querySelector("[data-copy-icon]")?.getAttribute("data-icon")).toBe("copy");
    expect(root.querySelector('[data-ai-status="1"]')?.textContent).toBe("");
    cleanup();
  });

  it("selects the text and says so when the browser refuses", async () => {
    const root = mount(renderCopyField("canopy remote mcp oauth read", 0, "Copy the command"));
    wireCopyFields(root, async () => false);
    root.querySelector<HTMLButtonElement>("button[data-copy-field]")?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(root.querySelector('[data-ai-status="0"]')?.textContent).toBe(TERM_COPY_FAILURE);
    expect(window.getSelection()?.toString()).toBe("canopy remote mcp oauth read");
  });
});
