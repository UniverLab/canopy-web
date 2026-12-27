// SPDX-License-Identifier: Apache-2.0
// The stored drawing is the reduced document: only what the plate reads.
// Rendering the reduced copy must give the same plate as the full one.
import { describe, expect, it } from "vitest";
import builderGraph from "./fixtures/builder-graph.json" with { type: "json" };
import { renderPlate } from "../../../../packages/plate/render.js";
import type { GraphDocument } from "../../../../packages/plate/document.js";

type Obj = Record<string, unknown>;

function pick(source: unknown, keys: readonly string[]): Obj {
  const out: Obj = {};
  if (typeof source !== "object" || source === null) {
    return out;
  }
  for (const key of keys) {
    if (key in source) {
      out[key] = (source as Obj)[key];
    }
  }
  return out;
}

function list(value: unknown, map: (item: unknown) => Obj): unknown {
  return Array.isArray(value) ? value.map(map) : value;
}

/** The document the plate reads, field by field (the host's reduction). */
function reduceDoc(doc: Obj): Obj {
  const member = (item: unknown) => pick(item, ["platform", "model"]);
  const ensemble = (item: unknown) =>
    pick(item, [
      "name", "kind", "min_pass", "entry_from_node", "entry_condition",
      "extra_entry_sources", "on_pass_to", "on_fail_to", "members",
    ]) as Obj;
  const route = (item: unknown) => pick(item, ["label", "edges", "ensembles"]);
  const node = (item: unknown) => {
    const reduced = pick(item, ["name", "kind", "position", "config"]);
    if (reduced["config"] !== undefined) {
      const config = pick(reduced["config"], ["platform", "model", "commit_rights", "routes", "infra_node"]);
      if (Array.isArray(config["routes"])) {
        config["routes"] = list(config["routes"], route);
      }
      reduced["config"] = config;
    }
    return reduced;
  };
  const reducedEnsembles = list(doc["ensembles"], (item) => {
    const reduced = ensemble(item);
    if (Array.isArray(reduced["members"])) {
      reduced["members"] = list(reduced["members"], member);
    }
    return reduced;
  });
  return {
    ...pick(doc, ["format_version", "name", "nodes", "edges", "infra_node"]),
    nodes: list(doc["nodes"], node),
    ...(reducedEnsembles === undefined ? {} : { ensembles: reducedEnsembles }),
  };
}

describe("the stored drawing", () => {
  it("renders the same plate from the reduced document as from the full one", () => {
    const full = builderGraph as unknown as Obj;
    const reduced = reduceDoc(full);
    const fromFull = renderPlate(full as unknown as GraphDocument, undefined, undefined, "plate", {});
    const fromReduced = renderPlate(reduced as unknown as GraphDocument, undefined, undefined, "plate", {});
    expect(fromFull).not.toBe("");
    expect(fromReduced).toBe(fromFull);
  });
});
