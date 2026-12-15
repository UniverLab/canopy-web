---
title: Orchestrator hooks
summary: The graph declares on_blocked, on_failed and on_completed hooks that message an orchestrator session to diagnose and continue or reset the run.
status: in use
implements: []
figure: resilient-members.figure.json
sources:
  - title: How we built our multi-agent research system (Anthropic), resilience
    url: https://www.anthropic.com/engineering/multi-agent-research-system
---

# Orchestrator hooks

## The problem

Cheap models run out of quota, harnesses fail mid-run, and specs block on missing context or broken assumptions. An earlier attempt put a `Resilience` node inside the graph to triage failures on a fail edge. That did not work: an in-graph node has no outer view of the workspace or session, shares the graph's execution lifecycle when infrastructure breaks, and still leaves completed or blocked runs unattended.

## The pattern

Move recovery and completion handling outside the graph via lifecycle hooks. Instead of an in-graph `Resilience` node, the graph declares three hooks — `on_blocked`, `on_failed` and `on_completed` — that message a live orchestrator session.

- **`on_blocked`:** fires when a node or ensemble reports a blocker, waking the orchestrator with the node and blocker details.
- **`on_failed`:** fires when the run fails, giving the orchestrator the failure context instead of silently stopping.
- **`on_completed`:** fires when the graph finishes, handing the result to the orchestrator for verification, follow-up, or landing.

When a hook messages the orchestrator session, the orchestrator inspects the run state and logs, diagnoses what happened, repairs or adjusts what is needed, and either **continues** the graph (for example retrying the current node or resuming from a node) or **resets** it for a clean re-run.

Anthropic notes in its multi-agent write-up that restarts are costly, so systems need to "resume from where the agent was when the errors occurred." Externalizing triage to an orchestrator session lets a higher-context operator decide whether to resume in place or reset.

## What we saw

Putting a `Resilience` node inside the graph failed in practice: it could not reliably recover a graph from within the failing run itself, and it did nothing for blocked or completed runs. Declaring `on_blocked`, `on_failed` and `on_completed` interactive hooks to an orchestrator session replaced it cleanly: the graph stays focused on executing specs while the orchestrator handles diagnosis, continuation, and reset.

## In Canopy

The graph schema supports a `hooks` map keyed by `on_blocked`, `on_failed`, `on_completed` (and `on_spec_completed`). Each interactive hook names a `target_session_name` (or `target_session_id`) and a `prompt` template carrying event variables such as `{{node}}` and `{{blocker}}`:

```json
{
  "hooks": {
    "on_blocked": [
      {
        "target_session_name": "orchestrator",
        "prompt": "Graph blocked at {{node}}: {{blocker}}. Diagnose and continue or reset."
      }
    ],
    "on_failed": [
      {
        "target_session_name": "orchestrator",
        "prompt": "Graph failed at {{node}}. Diagnose and continue or reset."
      }
    ],
    "on_completed": [
      {
        "target_session_name": "orchestrator",
        "prompt": "Graph completed. Inspect the result and decide the next step."
      }
    ]
  }
}
```

The figure shows the graph with three hook arrows — `on_blocked`, `on_failed` and `on_completed` — leaving to the `orchestrator` box.

## Try it

Declare `on_blocked`, `on_failed` and `on_completed` interactive hooks pointing at your orchestrator session by `target_session_name`, and keep recovery decisions (`continue` vs `reset`) in the orchestrator rather than inside an in-graph resilience node.
