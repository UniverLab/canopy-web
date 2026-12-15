// SPDX-License-Identifier: Apache-2.0
/**
 * The v3 review prompt: its goal, one reason per check, its completion
 * criterion, its lack of emphasis words, and a schema example the verdict
 * parser accepts.
 */
import { describe, expect, it } from "vitest";
import { REVIEW_PROMPT_V3 } from "../src/review-assets.generated.js";
import { parseModelAnswer, stripLeadingComments } from "../src/review-claude.js";

describe("the v3 review prompt", () => {
  it("states its goal, one reason per check, and its completion criterion", () => {
    const prompt = stripLeadingComments(REVIEW_PROMPT_V3).replaceAll(/\s+/g, " ");
    expect(prompt).toContain("safe and honest to install");
    expect(prompt).toContain("The verdict is complete when every shell command and every agent prompt");
    expect(prompt).toContain("validates");
    for (const placeholder of ["{{PATTERNS}}", "{{COMMANDS}}", "{{PROMPTS}}", "{{ATTENTION}}", "{{workdir}}", "{{spec_content}}"]) {
      expect(prompt, placeholder).toContain(placeholder);
    }
    // Every check carries its reason in the same sentence: six checks, six reasons.
    expect(prompt.split("because").length - 1).toBe(6);
  });

  it("carries no emphasis words", () => {
    expect(REVIEW_PROMPT_V3).not.toMatch(/\b(important|must|critical)\b/i);
    const visible = stripLeadingComments(REVIEW_PROMPT_V3)
      .replaceAll(/<[^>]*>/g, "")
      .replaceAll(/{{[^}]*}}/g, "");
    expect(visible).not.toMatch(/\b[A-Z]{2,}\b/);
  });

  it("carries a schema example the verdict parser accepts", () => {
    expect(stripLeadingComments(REVIEW_PROMPT_V3))
      .toContain(`{"verdict": "looks-safe" | "needs-look" | "flagged"`);
    const example = {
      verdict: "needs-look",
      reasons: "Read the `Fetch deps` node: it pipes a downloaded script into `sh`.",
      patterns: ["deterministic-gates"],
    };
    expect(parseModelAnswer(JSON.stringify(example))).toEqual(example);
  });
});
