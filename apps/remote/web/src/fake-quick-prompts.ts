// SPDX-License-Identifier: Apache-2.0
// Test-only quick prompts behind fake.html (served by vite dev, never built):
// quick_prompts answers the host's named prompts in their fixed order, and
// quick_prompt answers ok for a known name (or not_found for an unknown one).
// failNext makes the next quick_prompt answer an error once, so a test can
// exercise the sheet's composing and other-error paths. Split out of
// fake-host.ts, which sits at the gate's size limit.

export const FAKE_QUICK_PROMPTS = [
  { name: "review", description: "Review the current diff and list what to fix." },
  { name: "tests", description: "Run the test suite and report the failures." },
  { name: "summary", description: "Summarise what this session has changed so far." },
];

interface FakeQuickFrame {
  t: string;
  req?: string;
  id?: string;
  name?: string;
}

interface FakeQuickDeps {
  deliver: (frame: unknown) => void;
}

export function createFakeQuickPrompts(deps: FakeQuickDeps): {
  handle: (frame: FakeQuickFrame) => boolean;
  failNext: (code: string, message: string) => void;
} {
  let pendingError: { code: string; message: string } | null = null;
  return {
    handle(frame: FakeQuickFrame): boolean {
      if (frame.t === "quick_prompts" && typeof frame.req === "string") {
        deps.deliver({ t: "quick_prompts", req: frame.req, items: FAKE_QUICK_PROMPTS });
        return true;
      }
      if (frame.t === "quick_prompt" && typeof frame.req === "string") {
        if (pendingError !== null) {
          deps.deliver({ t: "error", req: frame.req, ...pendingError });
          pendingError = null;
        } else if (FAKE_QUICK_PROMPTS.some((item) => item.name === frame.name)) {
          deps.deliver({ t: "ok", req: frame.req });
        } else {
          deps.deliver({ t: "error", req: frame.req, code: "not_found", message: "no such quick prompt" });
        }
        return true;
      }
      return false;
    },
    failNext(code: string, message: string): void {
      pendingError = { code, message };
    },
  };
}
