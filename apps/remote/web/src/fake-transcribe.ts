// SPDX-License-Identifier: Apache-2.0
// The fake host's dictation (BYO STT stand-in): reassembles the transcribe
// parts of one req and answers `transcribed` once every part has arrived.
// `transcribe_cancel` drops the req, so no reply follows it. Like the real
// host, it matches the audio type exactly and refuses codec parameters.

export interface FakeTranscribeDeps {
  deliver: (frame: unknown) => void;
}

const HOST_MIMES = new Set(["audio/webm", "audio/mp4", "audio/m4a", "audio/x-m4a"]);

interface Inflight {
  total: number;
  parts: Map<number, string>;
}

export function createFakeTranscribe(deps: FakeTranscribeDeps): {
  handle: (frame: { t: string; req?: string; mime?: string; part?: number; parts?: number; data_b64?: string }) => boolean;
} {
  const inflight = new Map<string, Inflight>();
  return {
    handle(frame): boolean {
      if (frame.t === "transcribe_cancel" && typeof frame.req === "string") {
        inflight.delete(frame.req);
        return true;
      }
      if (frame.t !== "transcribe" || typeof frame.req !== "string") {
        return false;
      }
      const req = frame.req;
      if (!HOST_MIMES.has(frame.mime ?? "")) {
        deps.deliver({ t: "error", req, code: "bad_request", message: "mime must be audio/webm or audio/mp4" });
        return true;
      }
      const entry = inflight.get(req) ?? { total: frame.parts ?? 1, parts: new Map<number, string>() };
      entry.parts.set(frame.part ?? 0, frame.data_b64 ?? "");
      inflight.set(req, entry);
      if (entry.parts.size >= entry.total) {
        inflight.delete(req);
        deps.deliver({ t: "transcribed", req, text: "smoke dictation" });
      }
      return true;
    },
  };
}
