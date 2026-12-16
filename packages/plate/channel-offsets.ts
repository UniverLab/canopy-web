// SPDX-License-Identifier: Apache-2.0
/**
 * Channel-edge endpoint offsets: channel edges that share a source or a
 * target unit leave and enter that unit at distinct horizontal offsets of
 * the centre line, spaced CHANNEL_DX apart and centred on the middle,
 * ordered by the other end's rank so the paths fan out instead of crossing
 * near the unit. The offsets stay small, so every leg still emerges from
 * under the painted unit shape and reads as leaving the middle. Distinct
 * endpoints plus one channel height per edge keep two edges sharing a unit
 * from ever running along a common stretch.
 */
import type { EdgeClass } from "./document.js";
import { num, type Pt } from "./vocabulary.js";

/** Horizontal spacing between channel edges sharing one unit, in plate units. */
export const CHANNEL_DX = 1.2;

/** The edge endpoints `spreadChannelEnds` offsets: a minimal structural type. */
export interface RawEdge {
  from: string;
  to: string;
  cls: EdgeClass;
  a: Pt;
  b: Pt;
  channel: boolean;
  tip: Pt | null;
  dir: Pt | null;
  label: string | null;
}

/**
 * Spread the channel edges sharing a unit across distinct horizontal
 * offsets of the centre line. Mutates `a`, `b` and `tip` in place;
 * deterministic for the same input order and ranks.
 */
export function spreadChannelEnds(raw: RawEdge[], rankByName: Map<string, number>): void {
  const channels = raw.filter((edge) => edge.channel);
  const rank = (name: string): number => rankByName.get(name) ?? Number.MAX_SAFE_INTEGER;
  const byFrom = new Map<string, RawEdge[]>();
  const byTo = new Map<string, RawEdge[]>();
  for (const edge of channels) {
    const outs = byFrom.get(edge.from);
    if (outs === undefined) {
      byFrom.set(edge.from, [edge]);
    } else {
      outs.push(edge);
    }
    const ins = byTo.get(edge.to);
    if (ins === undefined) {
      byTo.set(edge.to, [edge]);
    } else {
      ins.push(edge);
    }
  }
  const atIndex = new Map<RawEdge, number>(channels.map((edge, index) => [edge, index]));
  const fromDx = new Map<RawEdge, number>();
  for (const list of byFrom.values()) {
    const sorted = [...list].sort(
      (p, q) =>
        rank(p.to) - rank(q.to) ||
        (p.to < q.to ? -1 : p.to > q.to ? 1 : 0) ||
        (p.cls < q.cls ? -1 : p.cls > q.cls ? 1 : 0) ||
        (atIndex.get(p) ?? 0) - (atIndex.get(q) ?? 0),
    );
    sorted.forEach((edge, index) => {
      fromDx.set(edge, num((index - (sorted.length - 1) / 2) * CHANNEL_DX));
    });
  }
  const toDx = new Map<RawEdge, number>();
  for (const list of byTo.values()) {
    const sorted = [...list].sort(
      (p, q) =>
        rank(p.from) - rank(q.from) ||
        (p.from < q.from ? -1 : p.from > q.from ? 1 : 0) ||
        (p.cls < q.cls ? -1 : p.cls > q.cls ? 1 : 0) ||
        (atIndex.get(p) ?? 0) - (atIndex.get(q) ?? 0),
    );
    sorted.forEach((edge, index) => {
      toDx.set(edge, num((index - (sorted.length - 1) / 2) * CHANNEL_DX));
    });
  }
  for (const edge of channels) {
    const ax = fromDx.get(edge) ?? 0;
    const bx = toDx.get(edge) ?? 0;
    edge.a = { x: num(edge.a.x + ax), y: edge.a.y };
    edge.b = { x: num(edge.b.x + bx), y: edge.b.y };
    if (edge.tip !== null) {
      edge.tip = { x: num(edge.tip.x + bx), y: edge.tip.y };
    }
  }
}
