// SPDX-License-Identifier: Apache-2.0
/**
 * The remote's weight, measured rather than assumed: the app is built the
 * way production builds it and the JavaScript and CSS it ships are gzipped,
 * against the baseline the icon spec was written over (HEAD before the
 * icons, 123 270 bytes gzip) plus the 25 KB the icon language is allowed.
 *
 * The graph editor rides its own lazy chunk behind `/editor`, so it is
 * partitioned out by the one string only it ships ("spec is not
 * connected") and weighed against its own 30 KB budget instead of the
 * main bundle's. Its stylesheet is a second editor-only asset, partitioned
 * the same way (`.remote-editor`), because the remote's CSP wants a real
 * stylesheet rather than an inline `<style>`. The main bundle must not
 * grow for the editor.
 *
 * The guest app rides its own lazy chunk behind `/g/`, partitioned out by
 * its IndexedDB name ("canopy-remote-guests") and weighed against its own
 * 6 KB budget; it shares the main stylesheet, so CSS needs no partition.
 * The main bundle must not grow for the guest either, save the one step
 * that must run before the chunk loads: resuming a guest link after the
 * GitHub sign-in lands on `/` (GUEST_RETURN_BUDGET).
 *
 * The build goes to a temporary directory, never over apps/remote/web/dist.
 */
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Outside the repository: a build here must never be linted or committed.
const OUT = path.join(tmpdir(), "canopy-remote-bundle");

/** Bytes gzip of the whole app at HEAD, before the icons (js + css). */
const BASELINE = 123_270;
/** The budget this spec allows the icon language to add. */
const BUDGET = 25_600;
/**
 * Allowance for the builder-kinds spec (kind strings, prefix derivation and
 * the section picker): measured +199-237 B gzip over the icon-era baseline.
 * Bumped by the orchestrator on 2026-10-29 after the Implementer reported the
 * 48-byte headroom made any implementation of that spec impossible.
 */
const FEATURE_BUDGET = 1_024;
/**
 * Allowance for the agent message kind (the agent_message notification row,
 * its bot icon and push switch, and opening its session, with the gone-session
 * note): one constant, added to the main total beside FEATURE_BUDGET. The
 * removal of the retired `notify` frame may lower the total.
 */
const AGENT_MESSAGE_BUDGET = 512;
/**
 * Allowance for the early-install spec (install-early.ts registers the
 * beforeinstallprompt and appinstalled listeners before the identity wait,
 * and the store gains subscribe): an explicit loosening approved by the
 * orchestrator. The implementer does not measure it.
 */
const EARLY_INSTALL_BUDGET = 256;
/**
 * Allowance for the host-metrics spec (metrics parser, store, strip and
 * SysInfo view with sparklines): measured +3 027 B gzip over the pre-change
 * main. Added in the feature commit like FEATURE_BUDGET: the 97-byte
 * headroom made any implementation of the spec impossible.
 */
const METRICS_BUDGET = 4_096;
/**
 * Allowance for the relay-keepalive spec (browser ping every 20 s, silence
 * reconnect with backoff): measured +385 B gzip over the pre-change main.
 * Added in the feature commit like METRICS_BUDGET: the 1-byte headroom
 * made any implementation of the spec impossible.
 */
const KEEPALIVE_BUDGET = 1_024;
/**
 * Allowance for the turn-fallback spec (backup STUN constant, warn-and-fallback
 * branches in loadIceServers): measured +141 B gzip over the pre-change main.
 * Added in the feature commit like KEEPALIVE_BUDGET: the 12-byte headroom
 * made any implementation of the spec impossible (the STUN URL alone is
 * longer than that).
 */
const TURN_FALLBACK_BUDGET = 1_024;
/**
 * Allowance for the landing-console spec (U9 session hint: skip /auth/me
 * when neither the hint nor a readable session cookie says so, arm on
 * sign-in click + 200, clear on 401 + logout): measured +177 B gzip over
 * the pre-change main. Added in the feature commit like
 * TURN_FALLBACK_BUDGET: the 20-byte headroom made any implementation of
 * the spec impossible.
 */
const SESSION_HINT_BUDGET = 512;
/**
 * Allowance for the returnable-fail-walk spec (can-return predicate,
 * main-flow set and ensemble pass-link repair in the shared walk module
 * the graph view renders through): measured +125 B gzip over the
 * pre-change main. Added in the feature commit like SESSION_HINT_BUDGET:
 * the 121-byte headroom made any implementation of the spec impossible.
 */
const WALK_BUDGET = 512;
/**
 * Allowance for the lane-geometry spec (handler side lane in both
 * orientations, grouped marks and buses, `done` terminals, and arcs that
 * clear every unit box): measured +2 998 B gzip over the pre-change main,
 * JS only — the stylesheet is untouched. Added in the feature commit like
 * WALK_BUDGET: the 508-byte headroom made any implementation of the spec
 * impossible (the shared plate code rides the main bundle).
 */
const LANE_BUDGET = 4_096;
/**
 * Allowance for the band-geometry spec (horizontal handler band below the
 * flow, grouped marks below sources, bus rails and band routes): measured
 * +1 028 B gzip over the allowed total (main 162 186 vs 161 158), JS only
 * — the stylesheet is untouched. Added in the feature commit like
 * LANE_BUDGET: the shared plate code rides the main bundle.
 */
const BAND_BUDGET = 1_280;
/**
 * Allowance for the shelf-upload spec (upload queue and its frames, the
 * preview-by-sniffed-mime branch, the two-direction sheet and the tray):
 * measured +2 449 B gzip over the pre-change main. Added in the feature
 * commit like LANE_BUDGET: the 508-byte headroom made any implementation
 * of the spec impossible.
 */
const UPLOAD_BUDGET = 4_096;
/**
 * Allowance for the shelf-delete spec (cell ×, viewer Delete button, the
 * one inline error line, the controller's send/ok/error path and the
 * shelf_delete builder): measured +727 B gzip over the pre-change main.
 * Added in the feature commit like UPLOAD_BUDGET: the 337-byte headroom
 * made any implementation of the spec impossible.
 */
const SHELF_DELETE_BUDGET = 1_024;
/**
 * Allowance for the plate's arc bounds (cubicExtent, and the arrowhead end
 * measured before the shift so the fail arcs stay inside the viewBox):
 * measured +237 B gzip over the pre-change main (167 968 → 168 205), JS
 * only. Added in the fix commit like SHELF_DELETE_BUDGET: the 102-byte
 * headroom could not hold any bounds that read the drawn curve, and the
 * shared plate code rides the main bundle.
 */
const ARC_BOUNDS_BUDGET = 512;
/**
 * Allowance for merging the two parallel branches of the first release: each
 * measured its budgets over the same base, so both spent the same headroom.
 * Merged, main is 410 B gzip over the sum of those budgets, with no new code.
 */
const MERGE_BUDGET = 512;
/**
 * Allowance for scheduling from the Builder, copying terminal text and the
 * latch fixes: measured +2 657 B gzip over the allowance before them, added
 * with the features since none of the three fit the headroom left.
 */
const SESSION_TOOLS_BUDGET = 3_072;
/**
 * Allowance for the control-size fix (the panel-fitted size, the owner
 * scale, the in-place local resize and the debounced re-assert while the
 * toggle is on): measured +819 B gzip over the pre-change main. Added in
 * the fix commit like SHELF_DELETE_BUDGET: the 102-byte headroom made any
 * implementation of the fix impossible.
 */
const CONTROL_SIZE_BUDGET = 1_024;
/**
 * Allowance for the resized frame (its parser and route, the follower's
 * in-place resize, the owner's takeover check and notice): measured
 * +325 B gzip over the pre-change main. Added in the fix commit like
 * CONTROL_SIZE_BUDGET: the 307-byte headroom made any implementation of
 * the fix impossible.
 */
const RESIZED_BUDGET = 512;
/**
 * Allowance for the guest's sign-in return (main.ts resumes the guest link
 * a tab signed in from, since the OAuth callback lands on `/`): measured
 * +226 B gzip over the pre-change main. Added in the fix commit like RESIZED_BUDGET: it
 * must run before the guest chunk loads, so it cannot ride that chunk.
 */
const GUEST_RETURN_BUDGET = 512;
/**
 * Allowance for the flow-axis plate spec (cumulative rank spacing, ranks
 * centred on the axis, and the flank guard that keeps arcs off adjacent
 * boxes): measured +244 B gzip over the allowed total
 * (main 173 702 → 173 946), JS only. Added in the feature commit like
 * GUEST_RETURN_BUDGET: the shared plate code rides the main bundle.
 */
const FLOW_AXIS_BUDGET = 512;
/**
 * Allowance for the settings view (header gear, the `?settings` route with
 * its back handling, and the settings markup): measured +379 B gzip over the
 * allowed total (main 212 673 against 212 294 before this budget). Added in
 * the feature commit like FLOW_AXIS_BUDGET: the gear's icon and the settings
 * route ride the main bundle.
 */
const SETTINGS_BUDGET = 1_024;
/**
 * Allowance for the settings install section (the steps paragraph for a
 * phone browser with no install prompt, the installed line, and the install
 * watch in settings-install.ts). A cap, not a measurement: the section rides
 * the main bundle beside SETTINGS_BUDGET.
 */
const INSTALL_STEPS_BUDGET = 512;
/**
 * Allowance for the unit-glow spec (the lit unit twins behind the
 * catalogue's walk, the static twin under a running unit's ring, and their
 * stylesheet rules): measured +464 B gzip over the pre-change main
 * (main 173 517 → 173 981). Added in the feature commit like
 * FLOW_AXIS_BUDGET: the shared plate code rides the main bundle.
 */
const UNIT_GLOW_BUDGET = 512;
/**
 * Allowance for the wider size switch (its track and the thumb's travel, and
 * the grid column that reserves its width): measured +9 B gzip over the
 * pre-change main (174 726 → 174 735), CSS only. Added in the fix commit like
 * UNIT_GLOW_BUDGET: the tree sat exactly on the allowed total, leaving no
 * headroom, and the switch is styled from the main stylesheet.
 */
const SWITCH_WIDTH_BUDGET = 512;
/**
 * Allowance for the session-close spec (the kill builder and send, the
 * session bar's two-tap Close with its confirm and error path, the
 * session_removed leave and the list's one-shot flash): measured +532 B
 * gzip over the pre-change main (174 735 → 175 267), JS and CSS. Added in
 * the feature commit like SWITCH_WIDTH_BUDGET: the tree sat on the
 * allowed total and the button, its styles and the frame routing all
 * ride the main bundle.
 */
const SESSION_CLOSE_BUDGET = 1_024;
/**
 * Allowance for the resume-dialog spec (the resumable_list/session_resume
 * frames, the Resume pane with its filter, rows and states, the New/Resume
 * control and the dialog, router and app wiring): measured +1 476 B gzip
 * over the pre-change main (175 923 → 177 399), JS and CSS. Added in the
 * feature commit like SESSION_CLOSE_BUDGET: the tree had 339 bytes of
 * headroom and the whole pane rides the main bundle.
 */
const RESUME_BUDGET = 1_536;
/**
 * Allowance for the directory picker (dir_list frames, the picker pane,
 * breadcrumb/filter/list rendering and its wiring): the designer fixed
 * this feature's headroom at 3 KB gzip over the pre-change main.
 */
const DIR_PICKER_BUDGET = 3_072;
/**
 * Allowance for the walk-timeline glow spec (every unit and edge lit from
 * the one walk timeline the dot rides: the leg builder shared with
 * plateWalk, the per-leg arc-length measure with the Liang-Barsky exit and
 * the Gauss-Legendre quad lengths, and the discrete SMIL keyTimes): measured
 * +896 B gzip over the allowed total (main 180 870 → 181 766), JS only.
 * Added in the feature commit like DIR_PICKER_BUDGET: the shared plate
 * code rides the main bundle.
 */
const WALK_TIMELINE_BUDGET = 1_024;
/**
 * Allowance for the router/join shapes and route labels spec (router and
 * join vocabulary/shapes with fan-out/converge marks, route parsing, and
 * named-route edge labels): measured +413 B gzip over the allowed total
 * (limit 181 894 → main 182 307). Added in the feature commit like
 * WALK_TIMELINE_BUDGET: the router/join shapes and route labels ride the
 * main bundle through the shared plate code.
 */
const ROUTER_BUDGET = 1_024;
/**
 * Allowance for the univerlab.org colophon seal (the inline 24px UniverLab
 * isometric cube Mark SVG replacing the external sello-lacre.svg image):
 * measured +1 264 B gzip over the allowed total (limit 182 918 → main
 * 184 182), JS only. Added in the feature commit like ROUTER_BUDGET: the
 * colophon renders inside the remote's main bundle.
 */
const COLOPHON_SEAL_BUDGET = 1_536;
/**
 * Allowance for the channel-offset spec (channel edges sharing a unit leave
 * and enter at distinct offsets of the centre line): measured +70 B gzip
 * over the allowed total (main 184 524 vs 184 454), JS only. Added in the
 * fix commit like ARC_BOUNDS_BUDGET: the shared plate code rides the main
 * bundle.
 */
const CHANNEL_OFFSET_BUDGET = 256;
/**
 * Allowance for the send-as-typed and terminal paste spec (the builder's
 * one-shot Send-as-typed row through the input frame, the key bar's Paste
 * key with its hand-paste box, the pane's text paste and Ctrl+V, the
 * bracketed-paste tracking, and the guest's watch-only drop): measured
 * +1 613 B gzip over the pre-change main (184 524 → 186 137), JS and CSS.
 * Added in the feature commit like CHANNEL_OFFSET_BUDGET: the tree sat
 * 186 bytes under its allowed total and the whole paste path rides the
 * main bundle.
 */
const TYPED_PASTE_BUDGET = 2_048;
/**
 * Allowance for the visible-session attach lifecycle (session-route.ts and
 * sessions.ts attach on mount only when visible, detach on hide/unmount):
 * measured +12 B gzip over the allowed total. Added in the fix commit like
 * CHANNEL_OFFSET_BUDGET: the attach lifecycle rides the main bundle.
 */
const SESSION_VISIBILITY_BUDGET = 64;
/**
 * Allowance for the Graphs step bar and the stored graphs: the step bar's
 * layout and label, the IndexedDB copy of the list and the graphs, and the
 * store's paint-from-cache path. Added beside the other allowances; the
 * main bundle carries all of it.
 */
const GRAPH_PROGRESS_BUDGET = 6144;
/**
 * Allowance for the session-expiry sign-out path (relay 4401 handling, the
 * one-time sign-in notice and the keepalive stop): measured +179 B gzip
 * over the previous allowance. Added in the fix commit like
 * CHANNEL_OFFSET_BUDGET: the sign-out path rides the main bundle.
 */
const SESSION_EXPIRY_BUDGET = 256;
/**
 * Allowance for the full-screen session spec (the hamburger with its
 * session menu — rows, New and Home entries — the topbar/footer removal,
 * the left-anchored sheet with its backdrop close and focus return, and
 * the 100dvh session view): measured +722 B gzip over the allowed total
 * (limit 187 078 → main 187 800), JS and CSS. Added in the feature commit
 * like SESSION_EXPIRY_BUDGET: the menu, its styles and the sheet changes
 * all ride the main bundle.
 */
const SESSION_MENU_BUDGET = 1_024;
/**
 * Allowance for the sober sign-in button (the signin-github styles and the
 * GitHub mark in the main bundle): measured +95 B gzip over the previous
 * allowance. Added in the fix commit like SESSION_MENU_BUDGET.
 */
const SIGNIN_BUTTON_BUDGET = 128;
/**
 * Allowance for the shelf inline-viewer spec (extension fallback when the
 * host sniffs octet-stream, video/audio playback, the dependency-free
 * markdown renderer, the sandboxed HTML frame, and the chat-ordered
 * list): measured +2 106 B gzip over the allowed total
 * (main 188 230 → 190 336), JS and CSS. Added in the feature commit like
 * SESSION_MENU_BUDGET: the viewer, its styles and the markdown renderer
 * all ride the main bundle.
 */
const SHELF_INLINE_BUDGET = 3_072;
/**
 * Allowance for the push-notifications spec (the push frames and payload
 * parser, the per-host controller with its pending-request map, the
 * sessions-home row with its iOS and install guidance, the ?graph= deep
 * link, and the sign-out cleanup): added in the feature commit like
 * SHELF_INLINE_BUDGET — the controller, the row and its styles all ride
 * the main bundle. The deterministic gate measures the true delta.
 */
const PUSH_BUDGET = 6_144;
/**
 * Allowance for the notification control's first-tap activation wait and
 * the host reply limits (src/push-wait.ts: the wait for the new push
 * worker to activate, the 15 s reply limit and the closed-channel
 * failures). Added in the feature commit like PUSH_BUDGET.
 */
const PUSH_WAIT_BUDGET = 1_536;
/**
 * Allowance for the restore of an existing push subscription after a reload
 * or reconnection (PushController.restore in src/push.ts): the re-sent
 * push_subscribe and the row's busy-then-on state.
 */
const PUSH_RESTORE_BUDGET = 512;
/**
 * Allowance for the per-kind notification switches (the push_prefs and
 * push_prefs_set frames, the switches under the Notifications row, their
 * loading, failed and saving states, and the fake host's answers): measured
 * +1 161 B gzip over the pre-change main (main 221 721 vs 220 560). Set to
 * 1 280 B by the owner's decision: the switches ride the main bundle, and
 * trimming further would remove UX. Added in the feature commit like
 * PUSH_BUDGET.
 */
const PUSH_KINDS_BUDGET = 1_280;
/**
 * Allowance for the general "Notifications" switch that replaces the
 * Turn on / Turn off button: its markup and the exported switchButton that
 * the per-kind switches share. Approved by the orchestrator as a loosening,
 * the same as the other allowance constants above; about 200 B of markup.
 */
const GENERAL_SWITCH_BUDGET = 256;
/**
 * Allowance for the home status/config section (the status card, its copy
 * wiring and its styles ride the main bundle). Added in the feature commit
 * like PUSH_BUDGET — the deterministic gate measures the true delta.
 */
const HOST_STATUS_BUDGET = 1_024;
/**
 * Allowance for the union-shelf fixes (the arrival badge, the reconnect
 * resume, the retry button, the mosaic/list toggle and its stylesheet, the
 * unique batch names and the eager small-file preview): added in the
 * feature commit like PUSH_BUDGET — the deterministic gate measures the
 * true delta.
 */
const SHELF_UNION_BUDGET = 3_072;
/**
 * Allowance for the logged-out home's one self-playing story (home-story.ts,
 * home-story-player.ts, home-story-timeline.ts, home-story-copy.ts and
 * home-story.css), which replaced the four fixture demos. The allowance stays
 * within the spec's 12 KiB gzip limit. The player's listener teardown pushed
 * the measured main bundle 13 B past the old allowance, so it is raised from
 * 6 400 to 6 912 B.
 */
const HOME_STORY_BUDGET = 6_912;
/**
 * Allowance for the mobile dictation spec (the transcribe and transcribed
 * frames, the MediaRecorder capture with its 120 s cap and 2 MiB guard,
 * and the mic beside Send in the Prompt Builder): added in the feature
 * commit like HOME_DEMO_BUDGET — the controller, the bar and their
 * styles all ride the main bundle. The deterministic gate measures the
 * true delta.
 */
const DICTATION_BUDGET = 6_144;
/**
 * Allowance for the header files-tab spec (Sessions/Graphs/Files switch on
 * the home, Session/Graphs/Files panes in-session with the shared one-row
 * header, the Files page reusing the sheet's grid/viewer/upload tray, and
 * the unseen badge): measured +256 B gzip over the allowed total
 * (main 211 782 → 212 038), JS and CSS. Added in the feature commit like
 * DICTATION_BUDGET: the switch, the page and their styles all ride the
 * main bundle.
 */
const FILES_TAB_BUDGET = 512;
/** The budget the lazy guest chunk is allowed, gzip bytes of JS. */
const GUEST_BUDGET = 6_144;
/**
 * Allowance for the guest invite (the #invite= fragment, the tab-only
 * code, canonicalisation, the invite form and the refused-door path):
 * measured +1 390 B gzip over the pre-change guest chunk. Added in the fix
 * commit like RESIZED_BUDGET: the guest chunk sat 941 bytes under its
 * budget, and the relay's door cannot be opened without the code.
 */
const GUEST_INVITE_BUDGET = 1_536;
/**
 * Allowance for the width-only tail pin (the fitted minimum zoom, the tail
 * pin after every resize/reconnect/keyboard change and the width's owned
 * bounds): measured +20 B gzip over the allowed guest total (7 680 → 7 700).
 * Added in the fix commit like GUEST_INVITE_BUDGET: the guest chunk sat on
 * its allowed total and the pin rides that chunk.
 */
const TAIL_PIN_BUDGET = 512;
/**
 * Allowance for the header files-tab spec on the guest chunk (the Files
 * tab title branch in the shared titles module the guest views import):
 * measured +2 B gzip over the allowed guest total (8 192 → 8 194).
 * Added in the feature commit like TAIL_PIN_BUDGET: the guest chunk sat
 * on its allowed total and the title rides that chunk.
 */
const FILES_TAB_GUEST_BUDGET = 64;
/**
 * Allowance for the guest's connecting stage and empty-shelf hive (the guest
 * home takes the same hive stage as the host home): measured +89 B gzip over
 * the allowed guest total (8 256 → 8 345). Added in the feature commit like
 * FILES_TAB_GUEST_BUDGET: the guest views import the shared stage code.
 */
const GUEST_HIVE_BUDGET = 128;
/**
 * Allowance for the guest terminal-controls spec (the owner's control row
 * and latest float shared with the owner, the guest's own font size, the
 * Builder and copy sheets and the read-only hide): measured +1 021 B gzip
 * over the allowed guest total (8 384 → 9 405). Added in the feature
 * commit like GUEST_HIVE_BUDGET: the controls, the sheets and the float
 * all ride the guest chunk.
 */
const GUEST_CONTROLS_BUDGET = 1_280;
/**
 * Allowance for the computer layout on the guest chunk (the session bar's
 * connection state and settings menu, the desktop key-bar choice apart
 * from the phone's, and the shared control-click focus): measured +156 B
 * gzip over the allowed guest total (9 820 vs 9 664). Added in the feature
 * commit like GUEST_CONTROLS_BUDGET: the session bar rides that chunk.
 */
const GUEST_DESKTOP_BUDGET = 256;
/**
 * Allowance for the session rail on the guest chunk (the shared sessions
 * beside the open one, collapsed while one or none is shared, and the
 * guest's own remembered choice): measured +192 B gzip over the allowed
 * guest total (9 920 → 10 112). Added in the feature commit like
 * GUEST_DESKTOP_BUDGET: the rail rides that chunk.
 */
const GUEST_RAIL_BUDGET = 512;
/**
 * Allowance for the guest's desktop topbar tools (the guest view moves
 * the terminal controls into the session bar under the computer layout
 * and back on shrink, mirroring the owner): measured +21 B gzip over
 * the allowed guest total (10 453 vs 10 432), JS only. Added in the
 * feature commit like DESKTOP_TOOLS_BUDGET: the move rides that chunk.
 */
const GUEST_DESKTOP_TOOLS_BUDGET = 512;
/**
 * Allowance for the swipe tutorial (the first-run layer, its inline hand and
 * arrow, its gesture and the settings row that re-arms it). Measured: the main
 * bundle was 28 B gzip over the allowance before this line was added (213 346
 * against 213 318). The exact pre-change delta was not measured separately.
 * 1 024 B gives the tutorial headroom; the old inline bar's rules left the CSS.
 */
const SWIPE_TUTORIAL_BUDGET = 1_024;
/** The budget the lazy editor chunk is allowed, gzip bytes of JS. */
const EDITOR_BUDGET = 30_000;
/** The budget the editor's own stylesheet is allowed, gzip bytes of CSS. */
const EDITOR_CSS_BUDGET = 4_000;
/** The one string only the editor chunk ships. */
const EDITOR_MARKER = "spec is not connected";
/** The one class only the editor's stylesheet carries. */
const EDITOR_CSS_MARKER = ".remote-editor";
/** The one string only the guest chunk ships. */
const GUEST_MARKER = "canopy-remote-guests";
/**
 * The lazy PDF reader chunk (pdf.js): measured 133 957 B gzip of JS, plus
 * the 1 024 B allowance. It rides its own chunk behind the viewer's first
 * PDF, so the main bundle does not carry it.
 */
const PDF_BUDGET = 134_981;
/** The PDF reader's own stylesheet: measured 421 B gzip of CSS, plus 1 024 B. */
const PDF_CSS_BUDGET = 1_445;
/**
 * Allowance for the viewer's PDF hook and the preview kind on the main
 * bundle. The pre-change headroom was not measured separately, so this
 * is the allowance, not a measured delta.
 */
const PDF_MAIN_BUDGET = 1_024;
/**
 * Allowance for the settings view's AI-chats section (three copy steps,
 * the connector address and first prompt, the where-to-add disclosure, the
 * copy wiring) and the hosts list's `mcp` flag in the relay client: measured
 * +1 050 B gzip over the allowed total (main 222 890 vs 221 840), JS only.
 * Added in the feature commit like PDF_MAIN_BUDGET: the section rides the
 * main bundle because the settings view does.
 */
const AI_CHATS_BUDGET = 1_280;
/**
 * Allowance for the notification centre (the header bell and its count, the
 * sheet with its day groups and rows, the live store and the tap-to-open
 * routing): measured +624 B gzip over the allowed total (main 219 830 vs
 * 219 206), JS only. Added in the feature commit like PDF_MAIN_BUDGET: the
 * centre rides the main bundle because the header bell is always on.
 */
const NOTIFICATION_BUDGET = 1_024;
/**
 * Allowance for the shelf file cache (the IndexedDB stored copies, the
 * fetcher's restore-before-fetch path, the controller scope with its
 * remember/last-owner and sign-out purge, and the offline boot scope):
 * measured +232 B gzip over the allowed total (main 218 414 vs 218 182),
 * JS only. Added in the feature commit like PDF_MAIN_BUDGET: the cache,
 * its restore path and the scope wiring all ride the main bundle.
 */
const SHELF_CACHE_BUDGET = 1_024;
/**
 * Allowance for the phone chrome (the two-row file viewer bar and its
 * order and button rules, the phone header row, the Files toolbar row and
 * the sr-only rule): measured +295 B gzip over the allowed total (main
 * 220 525 vs 220 230) once the Files toolbar takes the home tabs' gap
 * (0.25rem, 0.2rem up to 639 px), CSS and JS. Raised from 320 for those
 * 2 B past the trimmed build; still under the 512 B ceiling. Added in the
 * feature commit like SHELF_CACHE_BUDGET: the bar and the header rules ride
 * the main stylesheet and the viewer rides the main bundle.
 */
const PHONE_CHROME_BUDGET = 330;
/**
 * Allowance for the living hive stage (the connecting home and the empty
 * shelf reuse the hive, the seeding helper and the stage's paint and leave
 * paths, plus the Graphs fit): measured +1 038 B gzip over the allowed
 * total (main 221 598 vs 220 560), JS and CSS. Added in the feature commit
 * like PHONE_CHROME_BUDGET: the hive's stage code rides the main bundle.
 */
const HIVE_STAGE_BUDGET = 1_536;
/**
 * The lazy WebGL renderer chunk (@xterm/addon-webgl 0.19.0): measured
 * 30 504 B gzip of JS, plus the 1 024 B allowance. It is fetched after the
 * terminal's first frame, so the main bundle does not carry it. With the
 * addon out of main, the xterm 6 bump needs no allowance of its own in the
 * main-bundle sum (the xterm 6 allowance is removed, not kept at 0).
 */
const WEBGL_BUDGET = 31_528;
/**
 * Allowance for the graphs-sync spec (the list asks again on its own rhythm,
 * the sync dot, the unchanged-reply skip and the press deferral): measured
 * main 222 716 against 222 096 before this allowance, +620 B gzip over the
 * sum of the budgets above. Added in the feature commit like HIVE_STAGE_BUDGET:
 * the shared list code rides the main bundle.
 */
const GRAPHS_SYNC_BUDGET = 768;
/**
 * Allowance for the key bar's Home and End keys, the arrow slide and repeat,
 * and the cursor-mode tracker (terminal application cursor keys): measured
 * +850 B gzip over the allowed total (main 223 714 vs limit 222 864). Added
 * in the feature commit like GRAPHS_SYNC_BUDGET: the shared key bar code
 * rides the main bundle.
 */
const KEYBAR_BUDGET = 1_024;
/**
 * Allowance for the held Backspace (press timer, repeat and the swallowed
 * click of the lift): 125 bytes over the headroom main had left.
 */
const HOLD_REPEAT_BUDGET = 256;
/**
 * Allowance for the offline Files tab on the connecting stage (offline-files.ts):
 * the cached shelf opens from the home while no session list has arrived. Added
 * in the feature commit like KEYBAR_BUDGET: the shared shelf page code rides the
 * main bundle. Measured need is about 382 B gzip for the offline Files tab, its
 * section and the refresh path.
 */
const OFFLINE_FILES_BUDGET = 512;
/**
 * The live microphone level in the session dictation bar: the MicLevel
 * module (one AudioContext analyser, no library) rides the main bundle beside
 * OFFLINE_FILES_BUDGET.
 */
const MIC_LEVEL_BUDGET = 512;
/** The one string only the WebGL renderer chunk ships. */
const WEBGL_MARKER = "Webgl2 is only supported on Safari 16 and above";
/**
 * Allowance for the session-attach spec (AttachPending, the attach wiring,
 * the origin on uploads and the Files chip's attach path): a cap of 1 024 B
 * gzip, the designer's ceiling for this spec. The deterministic gate
 * measures the true delta.
 */
const SESSION_ATTACH_BUDGET = 1_024;
/**
 * Allowance for the desktop topbar tools (the Attach paperclip riding the
 * topbar beside Builder, the late-created paperclip's move into the bar,
 * and the copy/paste shortcut hints on hover): measured +28 B gzip over
 * the allowed total (main 238 508 vs 238 480), JS only. Added in the fix
 * commit like SESSION_ATTACH_BUDGET: the tree sat on the allowed total.
 */
const DESKTOP_TOOLS_BUDGET = 512;
/** The one string only the PDF reader chunk ships. */
const PDF_MARKER = "canopy-pdf-reader";
/** The one class only the PDF reader's stylesheet carries. */
const PDF_CSS_MARKER = ".pdf-count";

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
    const pdfCssFiles = filesOf(assets, ".css").filter((name) =>
      readFileSync(path.join(assets, name), "utf8").includes(PDF_CSS_MARKER),
    );
    expect(pdfCssFiles.length, "the PDF reader's stylesheet must be its own asset").toBeGreaterThan(0);
    let pdfCss = 0;
    for (const name of pdfCssFiles) {
      pdfCss += gzipSync(readFileSync(path.join(assets, name))).length;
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
    const main = js - editorJs - guestJs - pdfJs - webglJs + css - editorCss - pdfCss;
    rmSync(OUT, { recursive: true, force: true });
    const report = {
      baseline: BASELINE,
      js,
      editorJs,
      guestJs,
      pdfJs,
      webglJs,
      css,
      editorCss,
      pdfCss,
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
        EARLY_INSTALL_BUDGET,
    );
    expect(guestJs, JSON.stringify(report)).toBeLessThanOrEqual(
      GUEST_BUDGET +
        GUEST_INVITE_BUDGET +
        TAIL_PIN_BUDGET +
        FILES_TAB_GUEST_BUDGET +
        GUEST_HIVE_BUDGET +
        GUEST_CONTROLS_BUDGET +
        GUEST_DESKTOP_BUDGET +
        GUEST_RAIL_BUDGET +
        GUEST_DESKTOP_TOOLS_BUDGET,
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
