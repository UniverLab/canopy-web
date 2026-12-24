// SPDX-License-Identifier: Apache-2.0
// Test-only host catalog behind fake.html (served by vite dev, never built):
// the harnesses, projects, presets and skills the fake host offers, plus the
// flags it advertises (stt for dictation, quick_prompts for the Quick tool).
// Split out of fake-host.ts, which sits at the gate's size limit.

export const FAKE_CATALOG = {
  stt: true,
  quick_prompts: true,
  clis: [
    { cli: "muse", label: "Muse", models: ["spark", "core"], yolo: true },
    { cli: "claude", label: "Claude", models: [] },
  ],
  projects: [
    { name: "demo", path: "/home/u/demo" },
    { name: "other", path: "/home/u/other" },
  ],
  presets: [{ name: "review", preview: "Review the current diff, then fix what you find." }],
  skills: [
    { name: "tdd", label: "TDD" },
    { name: "docs", label: "Docs" },
  ],
};
