// SPDX-License-Identifier: Apache-2.0
// How a shelf file is shown: the host's sniffed mime wins unless it is
// empty or application/octet-stream, in which case the file extension
// decides. Images (GIF included) render inside <img>, video and audio
// play with native controls, markdown renders as formatted text
// (shelf-markdown.ts), HTML renders inside a sandboxed <iframe> with an
// opaque origin and no scripts, PDFs are drawn page by page on a canvas
// (shelf-pdf.ts), text-like types render as plain text, and everything
// else is a download card. SVG only ever renders inside <img> — never as
// markup.

export type PreviewKind =
  | "image"
  | "video"
  | "audio"
  | "markdown"
  | "html"
  | "pdf"
  | "text"
  | "card";

const TEXT_APPLICATION = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
]);

const HTML_MIMES = new Set(["text/html", "application/xhtml+xml", "application/xhtml"]);

const EXT_MIME: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  gif: "image/gif",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  pdf: "application/pdf",
};

function normalizeMime(mime: string): string {
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot >= name.length - 1) {
    return "";
  }
  return name.slice(dot + 1).toLowerCase();
}

/**
 * The effective mime for a shelf file: the host's sniffed type wins
 * unless it is empty or application/octet-stream, in which case the
 * file extension decides. Unknown extensions stay unresolved ("").
 */
export function resolveMime(mime: string, name: string): string {
  const host = normalizeMime(mime);
  if (host !== "" && host !== "application/octet-stream") {
    return host;
  }
  return EXT_MIME[extensionOf(name)] ?? "";
}

/** The rendering an effective mime earns. An unknown or empty type is a card. */
export function previewKind(mime: string, name = ""): PreviewKind {
  const type = resolveMime(mime, name);
  if (type === "") {
    return "card";
  }
  if (HTML_MIMES.has(type)) {
    return "html";
  }
  if (type === "text/markdown") {
    return "markdown";
  }
  if (type === "application/pdf") {
    return "pdf";
  }
  if (type.startsWith("image/")) {
    return "image";
  }
  if (type.startsWith("video/")) {
    return "video";
  }
  if (type.startsWith("audio/")) {
    return "audio";
  }
  if (type.startsWith("text/") || TEXT_APPLICATION.has(type)) {
    return "text";
  }
  return "card";
}

/** The extension shown in a cell before (or instead of) a thumbnail. */
export function extensionLabel(name: string): string {
  const ext = extensionOf(name);
  return ext === "" ? "file" : ext;
}

/** A short byte size for the download card. */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) {
    return "0 B";
  }
  if (size < 1024) {
    return `${Math.floor(size)} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} kB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
