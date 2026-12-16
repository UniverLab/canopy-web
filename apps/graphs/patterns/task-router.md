---
title: Tier Router
summary: A router judges each spec by tier or complexity and sends it to a model suited to it.
status: standard
implements: []
figure: task-router.figure.json
sources:
  - title: Building effective agents (Anthropic), routing
    url: https://www.anthropic.com/engineering/building-effective-agents
---

# Tier Router

The lab uses this pattern in production to route specs by tier before implementation starts.

## The problem

One model for every task wastes money and quota on easy work and risks quality on hard work. Trivial edits (docs, comments, renames, single-constant changes) do not need a full design-implement-review loop, while complex specs need stronger models and full verification.

## The pattern

Insert a router in front of the work. It reads the spec, judges its tier or complexity, and sends it down the branch that fits. A fast, cheap tier handles trivial or simple specs, while the full, higher-tier branch handles complex work.

Anthropic names this workflow: "Routing classifies an input and directs it to a specialized followup task." It is a standard pattern.

Three things about the diagram are load-bearing and easy to get wrong.

**A failed cheap implement escalates to the expensive one. It does not go back to the router.** The router would classify the same spec the same way and send it back to the model that just failed, forever. Routing decisions based on the spec are stable by definition; only new information should produce a new decision.

**The check's fail edge also goes to the expensive implementer**, for the same reason: by the time a build is red, the cheap classification has been falsified by evidence.

**The router must be cheap.** A router as expensive as the expensive implementer means the high price is paid on every task, including the ones routed away from it.

## What we saw

The lab runs this pattern in production. Trivial specs route straight to a fast, lightweight path and skip unnecessary overhead, while full specs take the heavier branch. When the cheap branch fails or hits a non-trivial boundary, escalation carries it to the stronger tier instead of re-entering the router.

Keep the router prompt focused on classifying scope and risk, and measure escalation rate: if most specs escalate, the threshold is too aggressive.

## In Canopy

The graph schema has a `router` node kind, and edges can carry a route label as their condition. A router graph sends each label to a different branch: the simple route to the cheap implementer, the complex route to the expensive one.

The figure shows the full shape with its two load-bearing edges. The cheap implementer's `fail` edge points at the expensive implementer, and the gate's `fail` edge does the same. Neither points back at the router.

## Try it

Keep the router cheap, keep both fail edges on the expensive branch, and let failed simple runs escalate rather than re-classifying the same spec.
