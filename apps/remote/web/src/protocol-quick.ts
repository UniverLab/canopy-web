// SPDX-License-Identifier: Apache-2.0
// The terminal's quick prompts: the host's named prompts the phone can send
// to the open session with one tap. quick_prompts asks the list (answered
// with items of {name, description}); quick_prompt sends one by name to the
// session. Kept apart from protocol.ts, which sits at the gate's size limit.

/** One quick prompt the host offers: its name and a one-line description. */
export interface QuickPrompt {
  name: string;
  description: string;
}

function isRecord(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null && !Array.isArray(frame);
}

function parseQuickPrompt(value: unknown): QuickPrompt | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.name !== "string" || value.name === "") {
    return null;
  }
  if (typeof value.description !== "string") {
    return null;
  }
  return { name: value.name, description: value.description };
}

/**
 * The host's quick_prompts reply, in the order the host gives. Malformed
 * rows are dropped so one bad prompt never empties the sheet.
 */
export function parseQuickPrompts(
  frame: unknown,
): { req: string; items: QuickPrompt[] } | null {
  if (!isRecord(frame) || frame.t !== "quick_prompts") {
    return null;
  }
  if (typeof frame.req !== "string" || !Array.isArray(frame.items)) {
    return null;
  }
  const items: QuickPrompt[] = [];
  for (const value of frame.items) {
    const item = parseQuickPrompt(value);
    if (item) {
      items.push(item);
    }
  }
  return { req: frame.req, items };
}

export function buildQuickPrompts(req: string): string {
  return JSON.stringify({ t: "quick_prompts", req });
}

export function buildQuickPrompt(req: string, id: string, name: string): string {
  return JSON.stringify({ t: "quick_prompt", req, id, name });
}
