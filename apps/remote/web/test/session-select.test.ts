// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { armOwnerSelect, wireControlFocus } from "../src/session-select.js";

function finePointer(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: fine)" }));
}

function coarsePointer(): void {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
}

function paintControls(root: HTMLElement): HTMLButtonElement {
  root.innerHTML = `
    <div class="term-controls"><button type="button" id="term-zoom-in">+</button></div>
    <button type="button" id="term-latest">latest</button>
    <button type="button" id="outside">outside</button>`;
  const zoom = root.querySelector<HTMLButtonElement>("#term-zoom-in");
  if (!zoom) {
    throw new Error("test painted no zoom button");
  }
  return zoom;
}

describe("wireControlFocus", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("drops an idle phone focus on a coarse pointer without refocusing", () => {
    coarsePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    let blurs = 0;
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({
      blur: () => {
        blurs += 1;
      },
      focus: () => {
        focuses += 1;
      },
    }));
    zoom.click();
    expect(blurs).toBe(1);
    expect(focuses).toBe(0);
    dispose();
  });

  it("hands the keyboard back to the terminal on a fine pointer", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({
      blur: () => {},
      focus: () => {
        focuses += 1;
      },
    }));
    zoom.click();
    expect(focuses).toBe(1);
    dispose();
  });

  it("leaves the focus to a sheet the tap opened", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    zoom.addEventListener("click", () => {
      const overlay = document.createElement("div");
      overlay.className = "sheet-overlay";
      root.appendChild(overlay);
    });
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({
      blur: () => {},
      focus: () => {
        focuses += 1;
      },
    }));
    zoom.click();
    expect(focuses).toBe(0);
    dispose();
  });

  it("leaves the focus to a sheet mounted above the view's root", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    zoom.addEventListener("click", () => {
      // The owner's sheets mount on the shell root, outside the embedded
      // session host this listener watches.
      const overlay = document.createElement("div");
      overlay.className = "sheet-overlay";
      document.body.appendChild(overlay);
    });
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({
      blur: () => {},
      focus: () => {
        focuses += 1;
      },
    }));
    zoom.click();
    expect(focuses).toBe(0);
    dispose();
  });

  it("leaves the focus to an extra overlay the tap opened", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({ blur: () => {}, focus: () => { focuses += 1; } }), {
      overlayOpen: () => true,
    });
    zoom.click();
    expect(focuses).toBe(0);
    dispose();
  });

  it("ignores clicks outside the controls", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    paintControls(root);
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({ blur: () => {}, focus: () => { focuses += 1; } }));
    root.querySelector<HTMLButtonElement>("#outside")?.click();
    expect(focuses).toBe(0);
    dispose();
  });

  it("focuses once the terminal opens when still behind the font gate", async () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    let focuses = 0;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const view = {
      blur: () => {},
      focus: () => {
        focuses += 1;
      },
      fitted: false,
      ready: () => ready,
    };
    const dispose = wireControlFocus(root, () => view);
    zoom.click();
    expect(focuses).toBe(0);
    resolveReady();
    await ready;
    await Promise.resolve();
    expect(focuses).toBe(1);
    dispose();
  });

  it("stops listening after dispose", () => {
    finePointer();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const zoom = paintControls(root);
    let focuses = 0;
    const dispose = wireControlFocus(root, () => ({ blur: () => {}, focus: () => { focuses += 1; } }));
    dispose();
    zoom.click();
    expect(focuses).toBe(0);
  });
});

describe("armOwnerSelect", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("arms the drag selection on a fine pointer only", () => {
    const armed: boolean[] = [];
    finePointer();
    armOwnerSelect({ setGuestSelect: (on: boolean) => armed.push(on) } as never);
    expect(armed).toEqual([true]);
    coarsePointer();
    armOwnerSelect({ setGuestSelect: (on: boolean) => armed.push(on) } as never);
    expect(armed).toEqual([true]);
  });
});
