// SPDX-License-Identifier: Apache-2.0
// The browser's dictation frames over the E2E DataChannel. A recording
// travels as one or more `transcribe` parts so every frame stays under
// the 16 KiB channel frame; the host reassembles them by req and answers
// `transcribed{req,text}`. Cancel drops an in-flight req on the host.

/** Base64 characters per part: a multiple of 4 that keeps each frame under 16 KiB. */
export const TRANSCRIBE_PART_CHARS = 15360;

/**
 * One `transcribe` frame per part, in order, part numbered from 0. An
 * empty recording still sends one (empty) part, so the host always hears
 * a request it can answer.
 */
export function encodeTranscribeParts(req: string, mime: string, dataB64: string): string[] {
  const parts = Math.max(1, Math.ceil(dataB64.length / TRANSCRIBE_PART_CHARS));
  const frames: string[] = [];
  for (let part = 0; part < parts; part += 1) {
    const slice = dataB64.slice(part * TRANSCRIBE_PART_CHARS, (part + 1) * TRANSCRIBE_PART_CHARS);
    frames.push(
      JSON.stringify({ t: "transcribe", req, mime, part, parts, data_b64: slice }),
    );
  }
  return frames;
}

/** Cancel an in-flight transcription: the host drops the req's parts and reply. */
export function encodeTranscribeCancel(req: string): string {
  return JSON.stringify({ t: "transcribe_cancel", req });
}
