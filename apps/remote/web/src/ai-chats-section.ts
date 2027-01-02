// SPDX-License-Identifier: Apache-2.0
// The settings view's "AI chats" section: three steps that connect an AI
// chat to the connected computer's MCP gateway, each with its own copy
// button, a disclosure with where each chat keeps its connector settings,
// and one line on how to end the access. Shown only when the computer has
// announced its MCP tokens on its live connection (`mcp: true` in the
// hosts list). Markup and one wire function; the copy goes through
// term-copy's copyText, the same helper the terminal uses.

import type { OnlineHost } from "./relay.js";
import { esc } from "./sheet.js";
import { renderCopyField } from "./settings-copy-field.js";
import { copyText, TERM_COPY_FAILURE, TERM_COPY_FLASH_MS } from "./term-copy.js";

/** The gateway address an AI chat adds as its connector. */
export const AI_CHATS_MCP_URL = "https://remote.univerlab.org/mcp";

/** The command that lets the chat read sessions, graphs and results. */
export const AI_CHATS_READ_COMMAND = "canopy remote mcp oauth read";

/** The first prompt to paste once the chat is connected. */
export const AI_CHATS_FIRST_PROMPT =
  "Use the Canopy connector. List my sessions and graphs, tell me which ones need my attention and why, and do not change anything.";

/**
 * Where each chat keeps its connector settings. Checked on 2026-12-25 on
 * the help pages of Google and Anthropic; menus change, so the section
 * says so under the list.
 */
export const AI_CHATS_WHERE: ReadonlyArray<{ chat: string; where: string }> = [
  { chat: "Claude", where: "Settings, Connectors, add a custom connector." },
  { chat: "ChatGPT", where: "Settings, Connectors; it depends on your plan." },
  { chat: "Gemini", where: "Connected Apps on gemini.google.com; not available in every country or account." },
];

/** One copy step: its heading, its sentence, the text it copies and its button label. */
export interface AiChatStep {
  heading: string;
  sentence: string;
  copy: string;
  button: string;
}

/** The three steps, in the order a person follows them. */
export const AI_CHATS_STEPS: readonly AiChatStep[] = [
  {
    heading: "Allow it on your computer",
    sentence: "Run this on the computer. It lets the chat see sessions, graphs and results, and change nothing.",
    copy: AI_CHATS_READ_COMMAND,
    button: "Copy the command",
  },
  {
    heading: "Add the connector in your chat",
    sentence: "Use this address as the connector's URL. The chat then opens this site to ask for your permission.",
    copy: AI_CHATS_MCP_URL,
    button: "Copy the address",
  },
  {
    heading: "Try it",
    sentence: "Once the chat is connected, paste this first prompt into it.",
    copy: AI_CHATS_FIRST_PROMPT,
    button: "Copy the prompt",
  },
];

/** True when the connected computer announced its MCP tokens on its live connection. */
export function hostHasMcp(hostId: string, online: OnlineHost[]): boolean {
  return online.some((host) => host.host_id === hostId && host.mcp === true);
}

function stepHtml(step: AiChatStep, index: number, desktop = false): string {
  const copyRow = desktop
    ? renderCopyField(step.copy, index, step.button)
    : `<p class="ai-copy-row">` +
      `<code class="ai-text" id="ai-chats-text-${index}">${esc(step.copy)}</code>` +
      `<button type="button" class="ai-copy" data-ai-step="${index}" aria-label="${esc(step.button)}">${esc(step.button)}</button>` +
      `</p>` +
      `<span class="ai-status" role="status" data-ai-status="${index}"></span>`;
  return (
    `<div class="ai-step">` +
    `<h4>${esc(`${index + 1}. ${step.heading}`)}</h4>` +
    `<p>${esc(step.sentence)}</p>` +
    copyRow +
    `</div>`
  );
}

function whereHtml(): string {
  const items = AI_CHATS_WHERE.map((row) => `<li><strong>${esc(row.chat)}:</strong> ${esc(row.where)}</li>`);
  return (
    `<details class="ai-where"><summary>Where to add it</summary>` +
    `<ul>${items.join("")}</ul>` +
    `<p>Menus change; look for connector or MCP in the settings of your chat.</p>` +
    `</details>`
  );
}

/** The section's markup, or "" while the computer has not announced MCP tokens. */
export function renderAiChatsSection(show: boolean, desktop = false): string {
  if (!show) {
    return "";
  }
  return (
    `<section class="settings-section settings-ai-chats" aria-label="AI chats">` +
    `<h3>AI chats</h3>` +
    AI_CHATS_STEPS.map((step, index) => stepHtml(step, index, desktop)).join("") +
    whereHtml() +
    `<p class="ai-end">To end the access, run on the computer: <code>canopy remote mcp token list</code> ` +
    `and <code>canopy remote mcp token revoke &lt;id&gt;</code>.</p>` +
    `</section>`
  );
}

/** Select the whole text of an element, so the user can copy it by hand. */
export function selectText(element: Element): void {
  const selection = globalThis.getSelection?.();
  if (!selection || typeof document === "undefined") {
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Say the copy's outcome in the step's live region. A copy shows "Copied"
 * for the flash time, then the button returns to its own label; a refused
 * copy says so and stays until the next try.
 */
function say(root: ParentNode, index: number, button: HTMLElement, label: string, ok: boolean): void {
  const status = root.querySelector(`[data-ai-status="${index}"]`);
  if (status === null) {
    return;
  }
  if (!ok) {
    status.textContent = TERM_COPY_FAILURE;
    return;
  }
  status.textContent = "Copied";
  button.textContent = "Copied";
  globalThis.setTimeout(() => {
    if (status.isConnected) {
      status.textContent = "";
    }
    if (button.isConnected) {
      button.textContent = label;
    }
  }, TERM_COPY_FLASH_MS);
}

/** Wire the three copy buttons under `root`; a refused copy leaves the text selected. */
export function wireAiChats(root: ParentNode, copy: (text: string) => Promise<boolean> = copyText): void {
  root.querySelectorAll<HTMLElement>("button[data-ai-step]").forEach((button) => {
    const index = Number(button.dataset["aiStep"]);
    const step = AI_CHATS_STEPS[index];
    if (step === undefined) {
      return;
    }
    const label = button.textContent ?? step.button;
    button.addEventListener("click", () => {
      void copy(step.copy).then((ok) => {
        if (!ok) {
          const text = root.querySelector(`#ai-chats-text-${index}`);
          if (text) {
            selectText(text);
          }
        }
        say(root, index, button, label, ok);
      });
    });
  });
}
