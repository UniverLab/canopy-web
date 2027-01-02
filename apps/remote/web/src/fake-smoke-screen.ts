// SPDX-License-Identifier: Apache-2.0
// The smoke session's screen and prompt helpers: a real canopy-like
// screen, so the operator's screenshots show the palette, the box
// drawing and the block elements instead of two grey lines.
import { b64encode } from "./crypto.js";
import type { PromptDraft } from "./protocol.js";

export const b64 = (text: string): string => b64encode(new TextEncoder().encode(text));

// The terminal's recorded writes are bytes, exactly as xterm receives them;
// joining them before decoding keeps a character split across frames whole.
const joinBytes = (chunks: Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

export const textOf = (chunks: Uint8Array[]): string => new TextDecoder().decode(joinBytes(chunks));

export function composeText(draft: PromptDraft): string {
  const parts: string[] = [];
  if (draft.preset) {
    parts.push(`preset: ${draft.preset}`);
  }
  for (const section of draft.sections) {
    parts.push(`## ${section.title}\n${section.content}`);
  }
  if (draft.skills.length > 0) {
    parts.push(`skills: ${draft.skills.join(", ")}`);
  }
  if (draft.project) {
    parts.push(`project: ${draft.project}`);
  }
  return parts.join("\n\n");
}

// What the smoke session prints.
export const SMOKE_OUTPUT = [
  "$ muse run",
  "hello from the host",
  "",
  "\x1b[30m██\x1b[31m██\x1b[32m██\x1b[33m██\x1b[34m██\x1b[35m██\x1b[36m██\x1b[37m██\x1b[0m  normal",
  "\x1b[90m██\x1b[91m██\x1b[92m██\x1b[93m██\x1b[94m██\x1b[95m██\x1b[96m██\x1b[97m██\x1b[0m  bright",
  "\x1b[38;2;63;184;176mtruecolor 3fb8b0\x1b[0m",
  "┌──────────┐",
  "│ canopy   │",
  "│ session  │",
  "└──────────┘",
  "▁▂▃▄▅▆▇█",
  "\x1b[32m●\x1b[0m smoke · running · 80×24 · 2.3k tok",
].join("\r\n") + "\r\n";
