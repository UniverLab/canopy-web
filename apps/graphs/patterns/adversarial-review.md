---
title: Adversarial review
summary: Review the work with models of different families, one told to break it, and back the verdict with deterministic checks.
status: standard
implements:
  - graph:adversarial-developer
  - node:reviewer
figure: adversarial-review.figure.json
sources:
  - title: Building effective agents (Anthropic), evaluator-optimizer workflow
    url: https://www.anthropic.com/engineering/building-effective-agents
---

# Adversarial review

## The problem

A model that wrote a change is a poor judge of it, and a model of the same family as the author tends to share its blind spots. It learned the same habits, trips on the same cases, and reads the spec through the same lens as the author. A friendly review passes work that a hostile one would reject. On cheap models, where a single pass is unreliable, that gap costs real runs.

It also shares the author's quota ceiling. When the vendor subscription runs out, the writer and the judge go dark together, and the graph stalls with work waiting.

## The pattern

Put a single reviewer behind the implementer, and run it on a different platform or model than the author, so the two do not fail in the same way. One family writes, another family judges. Splitting the two also means one exhausted subscription does not stall the whole graph: the implementer keeps drafting on its platform while the reviewer keeps checking on another.

Keep the review after the deterministic gates. The gate (formatter, linter, tests) decides by exit code first, so no reviewer is asked to judge what a command can decide, and only code that builds ever reaches review. One review at the end of the work replaces per-step reviewers: a single final check, after the gates, is the lab's practice since 2026-12.

The reviewer answers one question: is every single thing the spec asks for actually present in this change? It reports the first unmet requirement with its file and line, quoting the spec's words and saying where it looked. Keep the prompt narrow — the diff, the spec, and an instruction to find what is wrong. A reviewer invited to re-implement will re-implement, and then there are two authors and no reviewer.

Finding nothing is a legitimate, unpunished outcome. A reviewer that believes an empty report reflects badly on it will produce findings, and will bounce every change forever.

A failure routes back to the implementer, and the bounce is bounded: the per-node iteration budget (5 entries per node per spec) caps how many times the work can come back. When the budget runs out, the spec fails instead of bouncing forever.

Anthropic describes the shape in its evaluator-optimizer workflow: "one LLM call generates a response while another provides evaluation and feedback in a loop." The lab's version adds the cross-family binding and the deterministic gates in front.

## What we saw

Early in Canopy, a bug defeated Opus 4.6. The operator spent many tokens on it without a fix. MiMo 2.5 solved it on the first try. The operator no longer remembers which bug it was.

This is one anecdote, and it proves nothing about which model is better. The lesson the lab took from it is that the models are different: MiMo's training may have covered a problem that Opus's did not. A reviewer from another family may see what the author's family cannot.

Since then, the lab's standard is a single final review by a model of a different family, after deterministic checks.

## In Canopy

The figure shows the whole shape: implement, then the gate, then the one reviewer on another platform. The gate's fail edge and the reviewer's fail edge both route back to the implementer; the reviewer's pass ends the loop.

```json
{
  "from_node": "Full gates",
  "to_node": "Reviewer",
  "condition": "pass"
},
{
  "from_node": "Reviewer",
  "to_node": "Implementer",
  "condition": "fail"
}
```

No node names a platform or model, so whoever installs the graph binds the reviewer to a different family than the implementer. The `adversarial-developer` graph is the baseline implementation of this shape: the reviewer fails bad diffs back to the implementer, and deterministic gates judge what a command can decide.

Use it for security-sensitive changes, and anywhere the fix looks overfit to one model's reading of the spec.

## Try it

```sh
canopy graph install canopy-builder
```

Bind the reviewer to a different platform or model than the implementer at install time, and keep the review prompt to diff plus spec plus "find what is wrong".
