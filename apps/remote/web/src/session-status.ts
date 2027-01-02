// SPDX-License-Identifier: Apache-2.0
// Side column session status: stripe + text label, never colour alone.

import type { SessionItem } from "./protocol.js";

/** Card states. */
export type CardStatus = "working" | "quiet" | "error" | "disconnected";

/** Card status + label. */
export interface CardStatusInfo {
  status: CardStatus;
  label: string;
}

/** Working window, in ms. */
export const WORKING_WINDOW_MS = 12_000;

/** Last output time noted per session. */
const notedOutputAt = new Map<string, number | null>();

/** When the browser last noted a change. */
const notedChangeAt = new Map<string, number>();

/** Forget noted changes (tests only). */
export function resetCardNotes(): void {
  notedOutputAt.clear();
  notedChangeAt.clear();
}

/** Note sessions seen, report one card's status. */
export function cardStatus(
  item: SessionItem,
  options: {
    /** Host exit code, or null. */
    exitCode: number | null;
    /** False while host link is down. */
    connected: boolean;
    /** Browser now, so tests pin the window. */
    nowMs: number;
  },
): CardStatusInfo {
  if (!options.connected) {
    return { status: "disconnected", label: "Disconnected" };
  }
  if (item.status === "exited" || item.status === "dead") {
    if (options.exitCode !== null && options.exitCode !== 0) {
      return { status: "error", label: `Exited with code ${options.exitCode}` };
    }
    return { status: "quiet", label: "Quiet" };
  }
  const previous = notedOutputAt.has(item.id) ? notedOutputAt.get(item.id) : undefined;
  notedOutputAt.set(item.id, item.lastOutputAt);
  if (previous !== undefined && previous !== item.lastOutputAt) {
    notedChangeAt.set(item.id, options.nowMs);
  }
  const changedAt = notedChangeAt.get(item.id);
  if (changedAt !== undefined && options.nowMs - changedAt < WORKING_WINDOW_MS) {
    return { status: "working", label: "Working" };
  }
  return { status: "quiet", label: "Quiet" };
}

/** Ms until the soonest Working card exits the window, or null when none are active. */
export function nextWorkingExpiryMs(nowMs: number): number | null {
  let soonest: number | null = null;
  for (const changedAt of notedChangeAt.values()) {
    const remaining = changedAt + WORKING_WINDOW_MS - nowMs;
    if (remaining > 0 && (soonest === null || remaining < soonest)) {
      soonest = remaining;
    }
  }
  return soonest;
}

/** Stripe class for a status. */
export function cardStripeClass(status: CardStatus): string {
  switch (status) {
    case "working":
      return "card-stripe-working";
    case "quiet":
      return "card-stripe-quiet";
    case "error":
      return "card-stripe-error";
    case "disconnected":
      return "card-stripe-disconnected";
  }
}

/** Kind mark a card wears. */
export function cardKindIcon(item: SessionItem): "bot" | "squareTerminal" | "square" {
  if (item.status === "exited" || item.status === "dead") {
    return "square";
  }
  return item.kind === "terminal" ? "squareTerminal" : "bot";
}

/** Card second line: harness name; a terminal without a cli reads as its shell. */
export function cardHarness(item: SessionItem): string {
  if (item.kind === "terminal") {
    return item.cli !== "" ? item.cli : "shell";
  }
  if (item.cli !== "") {
    return item.cli;
  }
  if (item.model !== "") {
    return item.model;
  }
  return "session";
}

/** Card third line: last two workdir segments. */
export function workdirTwoSegments(workdir: string): string {
  const trimmed = workdir.replace(/\/+$/, "");
  if (trimmed === "") {
    return "/";
  }
  const parts = trimmed.split("/").filter((part) => part !== "");
  if (parts.length <= 2) {
    return parts.join("/");
  }
  return parts.slice(-2).join("/");
}
