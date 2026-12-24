// SPDX-License-Identifier: Apache-2.0
// The two HTML files the fake host keeps on the smoke session's shelf when
// it is opened with ?runfile=1 (src/fake-host.ts): a page with scripts, which
// the viewer runs in its own frame, and a page without any, which has no Run
// button. The probe page scrolls an animation and tries what the isolation
// must stop (the network, the Remote's parent document, localStorage); the
// results land in #probes as JSON.

export const RUN_PROBE_NAME = "run-probe.html";
export const STILL_PAGE_NAME = "still-page.html";
/** A 60-character name: the phone bar must hold it at 320 to 430 px. */
export const LONG_PAGE_NAME = "the-sixty-character-file-name-for-the-phone-bar-check-x.html";

export const RUN_PROBE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>run probe</title>
<style>
  #scroller { height: 120px; overflow-y: auto; }
  #spacer { height: 600px; }
  #mover { width: 40px; height: 40px; background: #c33; }
</style>
</head>
<body>
<div id="scroller"><div id="spacer"></div></div>
<div id="mover"></div>
<pre id="probes">pending</pre>
<script>
  var scroller = document.getElementById("scroller");
  var mover = document.getElementById("mover");
  scroller.addEventListener("scroll", function () {
    mover.style.transform = "translateY(" + scroller.scrollTop + "px)";
  });
  var results = {};
  var fetched = fetch("https://example.com/probe.json").then(
    function () { results.fetch = "reached"; },
    function () { results.fetch = "blocked"; }
  );
  var image = new Image();
  var loaded = new Promise(function (resolve) {
    image.onload = function () { results.image = "reached"; resolve(); };
    image.onerror = function () { results.image = "blocked"; resolve(); };
  });
  image.src = "https://example.com/probe.png";
  try {
    void window.parent.document.title;
    results.parentDocument = "reached";
  } catch (err) {
    results.parentDocument = "blocked";
  }
  try {
    void window.localStorage.length;
    results.storage = "reached";
  } catch (err) {
    results.storage = "blocked";
  }
  results.origin = window.origin;
  Promise.all([fetched, loaded]).then(function () {
    document.getElementById("probes").textContent = JSON.stringify(results);
  });
</script>
</body>
</html>
`;

export const STILL_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>still page</title>
</head>
<body>
<h1>A page without scripts</h1>
<p>Nothing here runs.</p>
</body>
</html>
`;
