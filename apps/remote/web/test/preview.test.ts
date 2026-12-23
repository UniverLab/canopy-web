// SPDX-License-Identifier: Apache-2.0
// The preview decision is the host's sniffed mime, or the extension when
// the host says nothing: images in <img>, video and audio with native
// controls, markdown as formatted text, HTML in a sandboxed frame,
// text-like types as text, everything else a card.

import { describe, expect, it } from "vitest";
import { extensionLabel, formatBytes, previewKind, resolveMime } from "../src/preview.js";

describe("preview kind", () => {
  it("renders images inside <img>, GIF included", () => {
    expect(previewKind("image/png", "a.png")).toBe("image");
    expect(previewKind("image/jpeg", "a.jpg")).toBe("image");
    expect(previewKind("image/svg+xml", "a.svg")).toBe("image");
    expect(previewKind("IMAGE/PNG", "a.png")).toBe("image");
    expect(previewKind("image/gif", "a.gif")).toBe("image");
  });

  it("plays video and audio with native controls", () => {
    expect(previewKind("video/mp4", "clip.mp4")).toBe("video");
    expect(previewKind("video/webm", "clip.webm")).toBe("video");
    expect(previewKind("video/quicktime", "clip.mov")).toBe("video");
    expect(previewKind("audio/mpeg", "song.mp3")).toBe("audio");
    expect(previewKind("audio/wav", "song.wav")).toBe("audio");
    expect(previewKind("audio/mp4", "song.m4a")).toBe("audio");
    expect(previewKind("audio/ogg", "song.ogg")).toBe("audio");
  });

  it("renders markdown as formatted text and HTML in a frame", () => {
    expect(previewKind("text/markdown", "notes.md")).toBe("markdown");
    expect(previewKind("text/html", "page.html")).toBe("html");
    expect(previewKind("text/html; charset=utf-8", "page.html")).toBe("html");
    expect(previewKind("application/xhtml+xml", "page.xhtml")).toBe("html");
  });

  it("renders text, code and json as text", () => {
    expect(previewKind("text/plain", "a.txt")).toBe("text");
    expect(previewKind("text/csv", "a.csv")).toBe("text");
    expect(previewKind("text/x-typescript", "a.ts")).toBe("text");
    expect(previewKind("application/json", "a.json")).toBe("text");
    expect(previewKind("text/plain; charset=utf-8", "a.txt")).toBe("text");
  });

  it("draws PDFs page by page, by mime or by extension", () => {
    expect(previewKind("application/pdf", "a.pdf")).toBe("pdf");
    expect(previewKind("APPLICATION/PDF; name=x", "a.bin")).toBe("pdf");
    expect(previewKind("", "a.pdf")).toBe("pdf");
    expect(previewKind("application/octet-stream", "Report.PDF")).toBe("pdf");
  });

  it("falls back to a card for zip and unknown types", () => {
    expect(previewKind("application/zip", "a.zip")).toBe("card");
    expect(previewKind("", "README")).toBe("card");
    expect(previewKind("application/octet-stream", "blob")).toBe("card");
  });

  it("derives the type from the extension when the host is silent", () => {
    expect(previewKind("", "clip.mp4")).toBe("video");
    expect(previewKind("application/octet-stream", "clip.mov")).toBe("video");
    expect(previewKind("", "song.mp3")).toBe("audio");
    expect(previewKind("application/octet-stream", "song.ogg")).toBe("audio");
    expect(previewKind("", "anim.gif")).toBe("image");
    expect(previewKind("", "notes.md")).toBe("markdown");
    expect(previewKind("application/octet-stream", "page.html")).toBe("html");
    expect(previewKind("application/octet-stream", "page.htm")).toBe("html");
  });

  it("lets a specific host type win over the extension", () => {
    expect(previewKind("image/png", "photo.mp4")).toBe("image");
    expect(previewKind("text/plain", "notes.md")).toBe("text");
    expect(previewKind("application/pdf", "page.html")).toBe("pdf");
    expect(resolveMime("image/png", "photo.mp4")).toBe("image/png");
    expect(resolveMime("", "clip.mp4")).toBe("video/mp4");
    expect(resolveMime("application/octet-stream", "clip.mp4")).toBe("video/mp4");
  });
});

describe("preview labels", () => {
  it("names the extension and the size", () => {
    expect(extensionLabel("notes.txt")).toBe("txt");
    expect(extensionLabel("README")).toBe("file");
    expect(extensionLabel("archive.tar.gz")).toBe("gz");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(2048)).toBe("2.0 kB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
