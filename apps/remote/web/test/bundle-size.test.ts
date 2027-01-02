// SPDX-License-Identifier: Apache-2.0
/**
 * The remote's weight, measured rather than assumed: the app is built the
 * way production builds it and the JavaScript and CSS it ships are gzipped
 * against the baseline plus the icon allowance and every feature allowance.
 * The allowances live in bundle-budgets.ts (split out when this file hit
 * the size gate); every assertion stays here.
 *
 * The editor, guest, PDF and WebGL chunks ride their own lazy chunks, so
 * the main bundle must not grow for them — save the one step that must run
 * before the guest chunk loads. The build goes to a temporary directory,
 * never over apps/remote/web/dist.
 */
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { DESKTOP_MARKER } from "../src/desktop-lazy.js";
import {
  AGENT_MESSAGE_BUDGET, AI_CHATS_BUDGET, ARC_BOUNDS_BUDGET, AUTO_UPDATE_RECONNECT_BUDGET,
  BAND_BUDGET, BASELINE, BUDGET,
  CHANNEL_OFFSET_BUDGET, COLOPHON_SEAL_BUDGET, CONTROL_SIZE_BUDGET, DESKTOP_HOME_BUDGET,
  DESKTOP_TOOLS_BUDGET,
  DICTATION_BUDGET, DIR_PICKER_BUDGET, EARLY_INSTALL_BUDGET, EDITOR_BUDGET, EDITOR_CSS_BUDGET,
  EDITOR_CSS_MARKER, EDITOR_MARKER, FEATURE_BUDGET, FILES_TAB_BUDGET, FILES_TAB_GUEST_BUDGET,
  FLOW_AXIS_BUDGET, GENERAL_SWITCH_BUDGET, GRAPH_PROGRESS_BUDGET, GRAPHS_SYNC_BUDGET,
  GUEST_BUDGET, GUEST_CONTROLS_BUDGET, GUEST_DESKTOP_BUDGET,
  GUEST_HIVE_BUDGET, GUEST_INVITE_BUDGET, GUEST_MARKER, GUEST_RETURN_BUDGET,
  HIVE_STAGE_BUDGET, HOLD_REPEAT_BUDGET, HOME_STORY_BUDGET, HOST_STATUS_BUDGET, ICE_RESTART_BUDGET,
  INSTALL_STEPS_BUDGET, KEEPALIVE_BUDGET, KEYBAR_BUDGET, LANE_BUDGET, MERGE_BUDGET,
  METRICS_BUDGET, MIC_LEVEL_BUDGET, NOTIFICATION_BUDGET, OFFLINE_FILES_BUDGET,
  PDF_BUDGET, PDF_CSS_BUDGET, PDF_CSS_MARKER, PDF_MAIN_BUDGET, PDF_MARKER, PHONE_CHROME_BUDGET,
  PUSH_BUDGET, PUSH_KINDS_BUDGET, PUSH_RESTORE_BUDGET, PUSH_WAIT_BUDGET, RESIZED_BUDGET,
  RESUME_BUDGET, ROUTER_BUDGET, SESSION_ATTACH_BUDGET, SESSION_CLOSE_BUDGET,
  SESSION_EXPIRY_BUDGET, SESSION_HINT_BUDGET, SESSION_MENU_BUDGET, SESSION_TOOLS_BUDGET,
  SESSION_VISIBILITY_BUDGET, SETTINGS_BUDGET, SHELF_CACHE_BUDGET, SHELF_DELETE_BUDGET,
  SHELF_HTML_THUMB_BUDGET,
  SHELF_INLINE_BUDGET, SHELF_UNION_BUDGET, SIGNIN_BUTTON_BUDGET, SWITCH_WIDTH_BUDGET,
  SWIPE_TUTORIAL_BUDGET, TAIL_PIN_BUDGET, TURN_FALLBACK_BUDGET, TYPED_PASTE_BUDGET,
  UNIT_GLOW_BUDGET, UPLOAD_BUDGET, WALK_BUDGET, WALK_TIMELINE_BUDGET, WEBGL_BUDGET, WEBGL_MARKER,
  WEB_TAB_BUDGET, WEB_VIEW_BUDGET,
} from "./bundle-budgets.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Outside the repository: a build here must never be linted or committed.
const OUT = path.join(tmpdir(), "canopy-remote-bundle");

function filesOf(dir: string, extension: string): string[] {
  const names = readdirSync(dir, { recursive: true }) as string[];
  return names.filter((name) => name.endsWith(extension));
}

function textOf(dir: string, extension: string): string {
  let all = "";
  for (const name of filesOf(dir, extension)) {
    all += readFileSync(path.join(dir, name), "utf8");
  }
  return all;
}

function gzipOf(dir: string, extension: string): number {
  let total = 0;
  for (const name of filesOf(dir, extension)) {
    total += gzipSync(readFileSync(path.join(dir, name))).length;
  }
  return total;
}

describe("the remote's bundle", () => {
  it("grows by less than 25 KB gzip for the whole icon language", async () => {
    rmSync(OUT, { recursive: true, force: true });
    await build({
      configFile: path.join(WEB, "vite.config.ts"),
      root: WEB,
      logLevel: "silent",
      build: { outDir: OUT, emptyOutDir: true },
    });
    const assets = path.join(OUT, "assets");
    // The build really is this app: the icon layer is in the emitted bytes.
    expect(textOf(assets, ".js")).toContain("0 0 24 24");
    // The editor chunk split: exactly the files carrying the marker.
    const editorFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(EDITOR_MARKER),
    );
    expect(editorFiles.length, "the editor must ride its own lazy chunk").toBeGreaterThan(0);
    let editorJs = 0;
    for (const name of editorFiles) {
      editorJs += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    // The guest chunk split: exactly the files carrying the marker.
    const guestFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(GUEST_MARKER),
    );
    expect(guestFiles.length, "the guest must ride its own lazy chunk").toBeGreaterThan(0);
    expect(
      guestFiles.filter((name) => editorFiles.includes(name)),
      "the guest must not share the editor chunk",
    ).toEqual([]);
    let guestJs = 0;
    for (const name of guestFiles) {
      guestJs += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    // The PDF reader rides its own lazy chunk, and so does its stylesheet.
    const pdfFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(PDF_MARKER),
    );
    expect(pdfFiles.length, "the PDF reader must ride its own lazy chunk").toBeGreaterThan(0);
    expect(
      pdfFiles.filter((name) => editorFiles.includes(name) || guestFiles.includes(name)),
      "the PDF reader must not share the editor or guest chunk",
    ).toEqual([]);
    let pdfJs = 0;
    for (const name of pdfFiles) {
      pdfJs += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    // The tunnel screen rides the main bundle (owner only): the guest
    // chunk must not carry it.
    const tunnelFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes("tunnel-nav"),
    );
    expect(tunnelFiles.length, "the tunnel screen must ride the main bundle").toBeGreaterThan(0);
    expect(
      tunnelFiles.filter((name) => guestFiles.includes(name)),
      "the guest chunk must not carry the tunnel screen",
    ).toEqual([]);
    // The WebGL renderer rides its own lazy chunk, fetched after first paint.
    const webglFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(WEBGL_MARKER),
    );
    expect(webglFiles.length, "the WebGL renderer must ride its own lazy chunk").toBeGreaterThan(0);
    expect(
      webglFiles.filter(
        (name) =>
          editorFiles.includes(name) ||
          guestFiles.includes(name) ||
          pdfFiles.includes(name),
      ),
      "the WebGL renderer must not share another lazy chunk",
    ).toEqual([]);
    let webglJs = 0;
    for (const name of webglFiles) {
      webglJs += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    // The computer layout (frame, column, keys, desktop Settings) rides its
    // own lazy chunk, fetched only on a computer: no phone or guest loads
    // it. The one string only that chunk ships names it.
    const desktopFiles = filesOf(assets, ".js").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(DESKTOP_MARKER),
    );
    expect(desktopFiles.length, "the computer layout must ride its own lazy chunk").toBeGreaterThan(0);
    expect(
      desktopFiles.filter(
        (name) =>
          editorFiles.includes(name) ||
          guestFiles.includes(name) ||
          pdfFiles.includes(name) ||
          webglFiles.includes(name),
      ),
      "the computer chunk must not share another lazy chunk",
    ).toEqual([]);
    let desktopJs = 0;
    for (const name of desktopFiles) {
      desktopJs += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    const pdfCssFiles = filesOf(assets, ".css").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(PDF_CSS_MARKER),
    );
    expect(pdfCssFiles.length, "the PDF reader's stylesheet must be its own asset").toBeGreaterThan(0);
    let pdfCss = 0;
    for (const name of pdfCssFiles) {
      pdfCss += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    // The computer chunk's stylesheets ride with it, never the main
    // bundle: only its collapsed-column rule names them.
    const DESKTOP_CSS_MARKER = ".column-collapsed";
    const desktopCssFiles = filesOf(assets, ".css").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(DESKTOP_CSS_MARKER),
    );
    expect(desktopCssFiles.length, "the computer styles must be their own assets").toBeGreaterThan(0);
    let desktopCss = 0;
    for (const name of desktopCssFiles) {
      desktopCss += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    const js = gzipOf(assets, ".js");
    const css = gzipOf(assets, ".css");
    // The editor's stylesheet is its own asset, linked when its chunk loads
    // (inline <style> on the remote is xterm's exception alone): count it
    // against the editor's budget, never the main bundle's.
    const editorCssFiles = filesOf(assets, ".css").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(EDITOR_CSS_MARKER),
    );
    expect(editorCssFiles.length, "the editor's stylesheet must be its own asset").toBeGreaterThan(0);
    let editorCss = 0;
    for (const name of editorCssFiles) {
      editorCss += gzipSync(readFileSync(path.join(assets, name))).length;
    }
    const main = js - editorJs - guestJs - pdfJs - webglJs - desktopJs + css - editorCss - pdfCss - desktopCss;
    rmSync(OUT, { recursive: true, force: true });
    const report = {
      baseline: BASELINE,
      js,
      editorJs,
      guestJs,
      pdfJs,
      webglJs,
      desktopJs,
      css,
      editorCss,
      pdfCss,
      desktopCss,
      main,
      added: main - BASELINE,
    };
    // Keep the numbers in the failure message: a regression says by how much.
    expect(main, JSON.stringify(report)).toBeLessThanOrEqual(
      BASELINE +
        BUDGET +
        FEATURE_BUDGET +
        AGENT_MESSAGE_BUDGET +
        METRICS_BUDGET +
        KEEPALIVE_BUDGET +
        TURN_FALLBACK_BUDGET +
        SESSION_HINT_BUDGET +
        WALK_BUDGET +
        LANE_BUDGET +
        BAND_BUDGET +
        UPLOAD_BUDGET +
        SHELF_DELETE_BUDGET +
        ARC_BOUNDS_BUDGET +
        MERGE_BUDGET +
        SESSION_TOOLS_BUDGET +
        CONTROL_SIZE_BUDGET +
        RESIZED_BUDGET +
        GUEST_RETURN_BUDGET +
        FLOW_AXIS_BUDGET +
        SETTINGS_BUDGET +
        INSTALL_STEPS_BUDGET +
        UNIT_GLOW_BUDGET +
        SWITCH_WIDTH_BUDGET +
        SESSION_CLOSE_BUDGET +
        RESUME_BUDGET +
        DIR_PICKER_BUDGET +
        WALK_TIMELINE_BUDGET +
        ROUTER_BUDGET +
        COLOPHON_SEAL_BUDGET +
        CHANNEL_OFFSET_BUDGET +
        TYPED_PASTE_BUDGET +
        SESSION_VISIBILITY_BUDGET +
        GRAPH_PROGRESS_BUDGET +
        SESSION_EXPIRY_BUDGET +
        SESSION_MENU_BUDGET +
        SIGNIN_BUTTON_BUDGET +
        SHELF_INLINE_BUDGET +
        PUSH_BUDGET +
        PUSH_WAIT_BUDGET +
        PUSH_RESTORE_BUDGET +
        PUSH_KINDS_BUDGET +
        GENERAL_SWITCH_BUDGET +
        HOST_STATUS_BUDGET +
        SHELF_UNION_BUDGET +
        HOME_STORY_BUDGET +
        DICTATION_BUDGET +
        FILES_TAB_BUDGET +
        SWIPE_TUTORIAL_BUDGET +
        PDF_MAIN_BUDGET +
        NOTIFICATION_BUDGET +
        SHELF_CACHE_BUDGET +
        PHONE_CHROME_BUDGET +
        AI_CHATS_BUDGET +
        HIVE_STAGE_BUDGET +
        GRAPHS_SYNC_BUDGET +
        KEYBAR_BUDGET +
        HOLD_REPEAT_BUDGET +
        OFFLINE_FILES_BUDGET +
        MIC_LEVEL_BUDGET +
        SESSION_ATTACH_BUDGET +
        DESKTOP_TOOLS_BUDGET +
        DESKTOP_HOME_BUDGET +
        WEB_VIEW_BUDGET +
        WEB_TAB_BUDGET +
        EARLY_INSTALL_BUDGET +
        SHELF_HTML_THUMB_BUDGET +
        ICE_RESTART_BUDGET +
        AUTO_UPDATE_RECONNECT_BUDGET,
    );
    expect(guestJs, JSON.stringify(report)).toBeLessThanOrEqual(
      GUEST_BUDGET +
        GUEST_INVITE_BUDGET +
        TAIL_PIN_BUDGET +
        FILES_TAB_GUEST_BUDGET +
        GUEST_HIVE_BUDGET +
        GUEST_CONTROLS_BUDGET +
        GUEST_DESKTOP_BUDGET,
    );
    expect(editorJs, JSON.stringify(report)).toBeLessThanOrEqual(EDITOR_BUDGET);
    expect(editorCss, JSON.stringify(report)).toBeLessThanOrEqual(EDITOR_CSS_BUDGET);
    expect(pdfJs, JSON.stringify(report)).toBeLessThanOrEqual(PDF_BUDGET);
    expect(pdfCss, JSON.stringify(report)).toBeLessThanOrEqual(PDF_CSS_BUDGET);
    expect(webglJs, JSON.stringify(report)).toBeLessThanOrEqual(WEBGL_BUDGET);
    // The app still ships the icons inline: no sprite chunk, no font request.
    expect(css).toBeGreaterThan(0);
  }, 120_000);
});
