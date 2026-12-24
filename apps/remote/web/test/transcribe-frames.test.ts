// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import {
  TRANSCRIBE_PART_CHARS,
  encodeTranscribeCancel,
  encodeTranscribeParts,
} from "../src/transcribe-frames.js";

const MIME = "audio/webm;codecs=opus";

describe("encodeTranscribeParts", () => {
  it("keeps every frame under 16 KiB and numbers the parts from 0", () => {
    const b64 = "A".repeat(TRANSCRIBE_PART_CHARS * 2 + 100);
    const frames = encodeTranscribeParts("r1", MIME, b64);
    expect(frames).toHaveLength(3);
    frames.forEach((frame, index) => {
      expect(frame.length).toBeLessThan(16 * 1024);
      const parsed = JSON.parse(frame);
      expect(parsed.t).toBe("transcribe");
      expect(parsed.req).toBe("r1");
      expect(parsed.mime).toBe(MIME);
      expect(parsed.part).toBe(index);
      expect(parsed.parts).toBe(3);
    });
  });

  it("reassembles the exact base64 when the parts are joined", () => {
    const b64 = Array.from({ length: 40000 }, (_, i) => "ABCD"[i % 4]).join("");
    const frames = encodeTranscribeParts("r2", MIME, b64);
    const joined = frames.map((frame) => JSON.parse(frame).data_b64).join("");
    expect(joined).toBe(b64);
  });

  it("sends a single part for a short recording", () => {
    const [only] = encodeTranscribeParts("r3", MIME, "QUJD");
    expect(JSON.parse(only as string)).toEqual({
      t: "transcribe",
      req: "r3",
      mime: MIME,
      part: 0,
      parts: 1,
      data_b64: "QUJD",
    });
  });

  it("still sends one empty part for an empty recording", () => {
    const frames = encodeTranscribeParts("r4", MIME, "");
    expect(frames).toHaveLength(1);
    expect(JSON.parse(frames[0] as string).parts).toBe(1);
  });
});

describe("encodeTranscribeCancel", () => {
  it("names the req to drop", () => {
    expect(JSON.parse(encodeTranscribeCancel("r9"))).toEqual({
      t: "transcribe_cancel",
      req: "r9",
    });
  });
});
