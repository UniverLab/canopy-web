// SPDX-License-Identifier: Apache-2.0
// The settings view's AI-chats section: hidden unless the computer announced
// its MCP tokens, the three steps in order with their copy labels, the
// disclosure and the end-access line, escaping of the markup, and the copy
// buttons' outcomes (Copied for the flash time, a refused copy selects the text).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_CHATS_FIRST_PROMPT,
  AI_CHATS_MCP_URL,
  AI_CHATS_READ_COMMAND,
  AI_CHATS_STEPS,
  hostHasMcp,
  renderAiChatsSection,
  wireAiChats,
} from "../src/ai-chats-section.js";
import { TERM_COPY_FAILURE, TERM_COPY_FLASH_MS } from "../src/term-copy.js";
import { renderSettings } from "../src/settings-view.js";
import type { SettingsModel } from "../src/settings-view.js";

/** Let the copy promise and its callbacks run, without advancing fake timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

describe("renderAiChatsSection", () => {
  it("renders nothing while the computer has not announced MCP tokens", () => {
    expect(renderAiChatsSection(false)).toBe("");
  });

  it("renders the section with its three steps in order", () => {
    const root = mount(renderAiChatsSection(true));
    const section = root.querySelector('section[aria-label="AI chats"]');
    expect(section).not.toBeNull();
    const headings = [...root.querySelectorAll(".ai-step h4")].map((node) => node.textContent);
    expect(headings).toEqual([
      "1. Allow it on your computer",
      "2. Add the connector in your chat",
      "3. Try it",
    ]);
    const codes = [...root.querySelectorAll(".ai-text")].map((node) => node.textContent);
    expect(codes).toEqual([AI_CHATS_READ_COMMAND, AI_CHATS_MCP_URL, AI_CHATS_FIRST_PROMPT]);
  });

  it("gives every step a copy button whose label names what it copies", () => {
    const root = mount(renderAiChatsSection(true));
    const buttons = [...root.querySelectorAll<HTMLButtonElement>("button.ai-copy")];
    expect(buttons).toHaveLength(3);
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Copy the command",
      "Copy the address",
      "Copy the prompt",
    ]);
    expect(AI_CHATS_STEPS).toHaveLength(3);
  });

  it("says that read cannot change anything, and that the chat opens this site", () => {
    const text = mount(renderAiChatsSection(true)).textContent ?? "";
    expect(text).toContain("`read` lets the chat see sessions, graphs and results but not change anything.");
    expect(text).toContain("The chat then opens this site to ask for your permission.");
  });

  it("keeps the connector lines and the menus warning under a closed disclosure", () => {
    const root = mount(renderAiChatsSection(true));
    const details = root.querySelector<HTMLDetailsElement>("details.ai-where");
    expect(details).not.toBeNull();
    expect(details!.open).toBe(false);
    expect(details!.querySelector("summary")?.textContent).toBe("Where to add it");
    const items = [...details!.querySelectorAll("li")].map((node) => node.textContent);
    expect(items).toEqual([
      "Claude: Settings, Connectors, add a custom connector.",
      "ChatGPT: Settings, Connectors; it depends on your plan.",
      "Gemini: Connected Apps on gemini.google.com; not available in every country or account.",
    ]);
    expect(details!.textContent).toContain(
      "Menus change; look for connector or MCP in the settings of your chat.",
    );
  });

  it("names the token commands on the computer", () => {
    const text = mount(renderAiChatsSection(true)).textContent ?? "";
    expect(text).toContain("canopy remote mcp token list");
    expect(text).toContain("canopy remote mcp token revoke <id>");
  });

  it("escapes the markup of every interpolated text", () => {
    const html = renderAiChatsSection(true);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("token revoke &lt;id&gt;");
  });
});

describe("hostHasMcp", () => {
  it("is true only for the connected host that announced MCP tokens", () => {
    const online = [
      { host_id: "a", label: "A", mcp: true },
      { host_id: "b", label: "B" },
    ];
    expect(hostHasMcp("a", online)).toBe(true);
    expect(hostHasMcp("b", online)).toBe(false);
    expect(hostHasMcp("c", online)).toBe(false);
    expect(hostHasMcp("", online)).toBe(false);
  });
});

describe("the settings view", () => {
  const model: SettingsModel = {
    login: "smoke",
    hostName: "smoke host",
    presence: "online",
    push: null,
    canInstall: false,
  };

  it("omits the section when the model does not carry aiChats", () => {
    expect(renderSettings(model)).not.toContain("settings-ai-chats");
  });

  it("places the section after Notifications and before Computer", () => {
    const html = renderSettings({ ...model, aiChats: true });
    const notifications = html.indexOf('aria-label="Notifications"');
    const ai = html.indexOf('aria-label="AI chats"');
    const computer = html.indexOf('aria-label="Computer"');
    expect(notifications).toBeGreaterThan(-1);
    expect(ai).toBeGreaterThan(notifications);
    expect(computer).toBeGreaterThan(ai);
  });
});

describe("the copy buttons", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    window.getSelection()?.removeAllRanges();
  });

  it("says Copied for the flash time and copies the step's own text", async () => {
    const root = mount(renderAiChatsSection(true));
    const copy = vi.fn(async () => true);
    wireAiChats(root, copy);
    const button = root.querySelector<HTMLButtonElement>('button[data-ai-step="1"]')!;
    button.click();
    await flush();
    expect(button.textContent).toBe("Copied");
    expect(copy).toHaveBeenCalledWith(AI_CHATS_MCP_URL);
    expect(root.querySelector('[data-ai-status="1"]')?.textContent).toBe("Copied");
    vi.advanceTimersByTime(TERM_COPY_FLASH_MS);
    expect(button.textContent).toBe("Copy the address");
    expect(root.querySelector('[data-ai-status="1"]')?.textContent).toBe("");
  });

  it("says the refusal and selects the step's text when the browser refuses", async () => {
    const root = mount(renderAiChatsSection(true));
    wireAiChats(root, async () => false);
    const button = root.querySelector<HTMLButtonElement>('button[data-ai-step="0"]')!;
    button.click();
    await flush();
    expect(root.querySelector('[data-ai-status="0"]')?.textContent).toBe(TERM_COPY_FAILURE);
    expect(button.textContent).toBe("Copy the command");
    expect(window.getSelection()?.toString()).toBe(AI_CHATS_READ_COMMAND);
  });
});
