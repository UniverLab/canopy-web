---
title: Event intake
summary: A graph triggered by a file watcher or cron that checks for new work, remembers overlapping events for idle, and finishes cleanly.
status: in use
implements: []
figure: event-intake.figure.json
sources:
  - title: GitHub webhooks documentation
    url: https://docs.github.com/en/webhooks
---

# Event intake

## The problem

Work arrives while nobody is watching. Issues are filed at night, feeds update on their own schedule, and a graph that only starts by hand waits for a human to notice. At the same time, external triggers can fire while a run is already in progress, so launching overlapping runs would corrupt or duplicate work.

## The pattern

Event intake separates how a graph wakes up, what its first node verifies, how overlapping events are coalesced, and how the run ends. In order, the four stages are:

1. **Trigger (file watcher or cron):** the graph declares either a `watch` trigger on a file or directory path (with debounce) or a `cron` trigger on a 5-field local schedule. No manual start is required.
2. **First node check:** when the graph wakes, the first node checks whether there is actually new work to process — reading the watched file or polling the source, turning actionable items into queued specs, or observing that nothing changed.
3. **Event while running (remembered and fires once on idle):** a triggered graph never launches a second concurrent run while it is already `Running` or `Paused`. Any event that arrives mid-run is remembered as a single pending trigger and fires once when the graph returns to idle, collapsing bursts into one follow-up pass.
4. **End of run:** the run ends either when the first node check finds no new work, or when the graph finishes processing its queued specs and returns to idle — at which point any remembered event fires once.

## What we saw

Running a fire-and-forget trigger without coalescing risks overlapping runs on the same working tree; running without an initial check wastes full-graph turns when an event carries no actionable work. Treating the trigger, the initial check, the single-slot pending memory while busy, and the clean return to idle as distinct stages keeps unattended intake predictable.

## In Canopy

The figure shows the four stages in order: `watch-or-cron` (the file watcher or cron trigger), `check-event` (what the first node checks), `remember-event` (remembering an event that arrives while running so it fires once when idle), and `end-run` (what ends the run).

A trigger is attached via `trigger` on `graph_edit` (`kind: "watch"` with `path`, `events`, and `debounce_seconds`, or `kind: "cron"` with `schedule`), and the first node checks the watched input before queueing specs or ending cleanly.

## Try it

Attach a `watch` or `cron` trigger to the graph, make the first node's check idempotent and cheap when nothing is new, rely on the engine's single pending trigger while the graph is running rather than building an external lock, and let the run finish cleanly to idle.
