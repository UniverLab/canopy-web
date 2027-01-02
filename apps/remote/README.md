# Canopy remote

Reach your Canopy sessions from a browser at remote.univerlab.org: pair
once with the code `canopy` shows, pick a host, and drive its sessions —
or watch its graphs — over an encrypted peer-to-peer link. `web/` is the
browser app, `worker/` the blind signaling relay that introduces the two
ends (see its own README). A pairing link opened while signed out keeps
its code through the GitHub sign-in and fills the pairing form on return.

## Before signing in

Opening `remote.univerlab.org` while signed out shows one story that plays
by itself, about 33 seconds, then repeats: a single live terminal screen
moves from an old computer at night to a phone in the street, a bus and a
kitchen, and back to the desk at dawn, while six short scenes play beside
it. No sign-in, WebSocket, or host connection is needed to watch it.

The header, the story, the sign-in button, a pause/play button and a
six-segment scene bar all fit the first screen, so nothing needs
scrolling on a phone. The photo, the phone and the screen on it scale
together with the height of the story, so a short phone shows a smaller, but
whole, scene. A tap
on a segment, a horizontal swipe over the story, or the left and right
arrow keys changes scene; vertical scrolling still works when the finger
starts on the story. The story stops while it is out of view or the tab is
hidden, and carries on where it stopped.

**Sign in with GitHub** stays visible during the whole story and starts the
normal GitHub sign-in flow, as does the second button in the section
**Nothing to open on your network.** below it, which lists three facts and
keeps the privacy and 30-day session cookie note. When a session expires,
the notice appears right above the first sign-in button. With reduced
motion enabled, the story starts paused on its first scene and the scene
bar shows each scene as a still image.

## Working in a session

An open session fills the screen: the header and footer stay out while one
is open and return on Home. The hamburger at the top-left opens the session
menu — the host's sessions with the current one marked, a New session entry,
and Home back to the session list. Choosing a session switches to it without
reloading; a failed or retrying connection still shows as a one-line strip
above the terminal. Escape or a tap outside closes the menu.

While a session is still attaching, the terminal pane shows a dark
honeycomb instead of a spinner. It opens from the last touch (or from the
centre) and, as soon as the terminal has its first screen, fades into the
terminal within about a third of a second. Tapping or dragging it sends light
ripples across the cells, and keys can be typed at once: the honeycomb never
holds back the terminal. The connection state appears as a small quiet line
at the bottom-left only after five seconds of waiting, and at once while a
retry is under way. With reduced motion the honeycomb stays still and the
change is a plain fade.

On the home screen the same swipe moves between Files, Sessions and Graphs
(Files only when the shelf is on), stopping at either end rather than
wrapping. The choice is remembered like a tap, and each tab keeps the page
scroll it left. A swipe that starts on a session, graph or file row never
opens it.

A sideways swipe (at least 60 px, quick and mostly horizontal) moves
between the session, its host's graphs list and the files page without
reloading; the pane follows the finger past a short lock and springs
back when the swipe is abandoned (or returns at once with reduced
motion). The Files/Session/Graphs tabs in the shared header row offer
the same switch, and only the visible session stays attached; the Web
tab, shown only while the tunnel has something to show (a forwarded
port or an open page), opens the local page viewer described below
instead of a pane; on a
computer they drive the side panel described below instead. Returning
to the session keeps its terminal mounted, showing the last screen at
once until the fresh state replaces it. The terminal keeps its size for
the whole swipe; if the screen changed size while you were on Graphs or
Files, the terminal refits once when you come back. Touch swipes may start on the
terminal, while mouse drags there stay text selection and swipes
starting in a text field are ignored. Vertical scrolls, text selection,
multi-touch gestures, pinch-zoom, and sideways pans of a wide terminal
win over the swipe. On a touch screen the first visit shows a one-time
swipe tutorial: a hand sweeping right to left and the line "Swipe left to
open graphs", shown inside the terminal area so it covers neither the
icon row nor the key bar. A tap closes it, a leftward
swipe closes it and opens graphs, and Escape closes it. It shows again
after Settings → "Show the swipe tip again". Escape or the back button
returns straight to the session.

The key bar under the terminal carries what a phone keyboard lacks in two
rows of six keys: Esc, Tab, Home, up, End, and Backspace on the first row;
Shift, Ctrl, left, down, right, and Enter on the second. Home sends the start
of the line and End the end of it (application cursor keys, when a program
turns them on, change their bytes). Left and right are a tap, a repeat or a
slide: a tap sends one arrow, holding for 400 ms repeats it every 60 ms, and
sliding a finger sideways sends one arrow for each 10 px, following the
finger's direction. Every key keeps a 44 px touch target inside the screen
from 360 px wide without sideways scrolling, freeing the third row's height
for the terminal. Ctrl and Shift are one-shot modifiers: a tap arms the key
and opens the keyboard, the next key goes out with it (for a repeated or slid
arrow, only its first arrow), and a second tap disarms it. On a phone, only
Ctrl, Shift, and a tap on the terminal pane open the keyboard; other bar keys,
including Home, End, a repeat and a slide, keep a dismissed keyboard closed,
and you can always reopen it with Ctrl, Shift, or a pane tap. While the
keyboard is up the session view follows it: the terminal and the key bar stay
above it and the pane keeps its last rows in view, with the header row and
terminal controls stepping aside.

Computer Settings stays inside the shared top bar and side column, in a
left-aligned column capped at 760 px on a neutral `#050505` background
with flat sections separated by thin grey lines and neutral grey fields;
the **Notifications** switch sits at the right of its section title with
no box around it and no repeated "Notifications Off" label. Teal
marks only keyboard focus and status (connected and enabled), while the
top bar and side column keep their green. It hides the swipe tip,
shows the **AI chats** commands in monospace fields with a copy icon
inside at the right (Copy changes to Check for two seconds and announces
"Copied"), and adds a **Keyboard** section with the computer layout's
shortcuts: Settings (`F1`), side column (`F2`), Overview (`F10`), New
session (`Alt+N` in a normal browser tab, `Ctrl+N` in the installed
app), builder (`Ctrl+B`), terminal search (`Ctrl+F`), quick prompts
(`F5`), previous/next session (`Shift+Up`/`Shift+Down`), session tabs
(`Shift+Left`/`Shift+Right`), terminal text size (`Ctrl++`/`Ctrl+-`),
close session (`F4`), the list keys (`j`/`k`, arrows, `Enter`, `n`,
`r`/`p`/`c`, `d`, `Escape`), Copy selection (`Ctrl+Shift+C`), Paste
(`Ctrl+V`), New line (`Shift+Enter`) and Interrupt (`Ctrl+C`), laid out
in two columns when the section is at least 720 px wide and in one
column below that. If push registration fails in
Brave with a push service error, Settings tells you to open
`brave://settings/privacy`, turn on "Use Google services for push
messaging" and restart the browser; other registration failures name the
failure and tell you to check browser notification settings and try
again. **Forget this browser** replaces **Forget this device** and
opens a confirmation dialog explaining the pairing keys, hosts, graphs,
files and sign-out it clears, acting only after you confirm. The phone
Settings layout keeps its swipe tip, labelled copy buttons and existing
**Forget this device** action.

On phones (up to 639 px wide), the toolbar row above the key bar shows
every tool as an icon-only 44 px-tall button that fits across 360 px
without sliding the row; pressing or focusing a tool reveals its name.

On a computer (1024 px and wider with a mouse or trackpad), every screen — the open session and Settings included — shares one fixed frame: a top bar and a side column stay in place while only the content area scrolls (and the side column scrolls inside itself when taller than the window). The top bar carries the logo, the host name with its CPU, MEM and GPU readings, the notifications bell, the settings button and the user menu button with the signed-in login and a chevron; the logo goes to Overview and there is no back arrow. The user menu shows the host with its connection state below it, a separator, then flat icon rows for Disconnect, Install app (when available) and Sign out; Forget this browser lives in Settings, not in the menu. The side column holds Overview and Files (the current entry uses the same filled background as the selected session), then an Agents group with a + button that starts a new agent session and a Terminals group with a + button that starts a new terminal session. Each session is a card: a status stripe on the left edge, the full-width session name (no icon while expanded; a truncated name shows its full text on hover), the harness (or shell for a terminal) and state or elapsed time on the next line (with the reason for sessions in error), and the last two segments of its working directory in monospace on the third; the open card is highlighted and each card reads Working, Quiet, Exited with code N or Disconnected in words as well as colour. A button collapses the column to icons with each name as a hover label — the choice is remembered per browser. The open session fills the height the bar leaves, reaching the edges of its area with square corners and no frame. The page never scrolls and there is no bottom bar: the session bar carries the session name, the Session, Files, Graphs and Web tabs, and — at the far right — zoom out, the current size in px, zoom in, the Prompt Builder, quick prompts, Attach, dictate, fullscreen and a "…" menu, each naming itself on hover. The active tab wears the accent underline. The terminal keys, Copy, Paste and the close X stay on the phone layout; on a computer the "…" menu offers Rename session and Close session instead, and Close asks for confirmation first. The zoom steps the terminal text one pixel at a time and remembers the size in this browser. In the Files tab and the Files panel the header stays put while only the list scrolls, and the terminal keeps its size no matter how long the list is. At 1280 px and wider the Files, Graphs and Web
tabs open a 420 px panel on the right with the terminal still usable:
one replaces the other and its button closes it. The panel shows one
title with its close icon at the far right, and its graphs and files
as flat rows — name, current step, status and progress — with colour
marking only the status. The Web tab appears only while the tunnel
has something to show — a forwarded port or an open page — and takes
no space in the tab row otherwise. It appears and disappears by
itself, without reloading and without moving the active tab or focus;
when it disappears while open, the view returns to the previous tab
(or Session). When shown, the Web tab lists the host-local ports the
owner forwarded (`canopy remote forward <port>`) and opens one as a
page inside the Remote: its CSS, images, fonts and scripts load
through the tunnel, links stay in the viewer, and closing the screen
closes the tunnel. The page runs isolated from the Remote — it reads
neither its storage, cookies nor session — and guests see neither the
tab nor the screen. When the host is too old to offer the tunnel, the
tab says to update Canopy on the host instead of listing ports. In a narrower window the
panel covers the terminal, as on a phone. Column cards and panel buttons
work with the keyboard and show a visible focus, and the terminal
refits once when the column or panel finishes opening or closing. The
interface uses one sans face with JetBrains Mono for technical text,
and green marks only status and focus. Guests keep the phone layout on every window size — no side rail, the
top bar, footer and back arrow stay visible, the terminal controls stay
in the bottom row, and their terminal keeps the host's columns and rows,
centred when smaller. Under a mouse or trackpad the key bar still starts
hidden, and the Keys button shares its remembered choice with the phone
layout rather than keeping a separate one. With a mouse, dragging
selects terminal text even while the program receives the mouse;
Ctrl+C or Cmd+C with a selection copies it, without one it is sent.

The connected computer views (Overview, Files, session, graph detail and
Settings) have no site footer. Overview content stays left-aligned as the
window grows and adds a third card column at 1900 px of content width;
a card whose current spec has no title leaves no empty gap.
Files without previews use a filled type tile the size of an image preview.

On a computer, the layout also responds to keyboard shortcuts and list
navigation (the phone layout is unchanged). **Global and session
shortcuts:** `F1` opens Settings, `F2` collapses or expands the side
column, and `F10` goes to Overview. `Alt+N` starts a new session in a
normal browser tab and `Ctrl+N` does in the installed app; Settings →
**Keyboard** shows whichever key works here. In an open session, `Ctrl+B`
opens the Prompt Builder, `F5` opens quick prompts without reloading the
page (elsewhere `F5` reloads as the browser does), `Shift+Up` and
`Shift+Down` open the previous and next session in the side column,
`Shift+Left` and `Shift+Right` switch the session tab, `Ctrl++` and
`Ctrl+-` step the terminal text size by 1 px like the zoom buttons, and
`F4` asks for confirmation and closes the session. `Ctrl+F` opens a search
bar above the terminal that counts case-insensitive matches in the last
5,000 lines of output and steps through them (`Enter` or Down for next,
`Shift+Enter` or Up for previous, `Escape` to close and return to the
terminal).

**List navigation** works in the side column, Overview cards and rows,
Graphs, Sessions and Files lists whenever neither the terminal nor a text
field has focus. `j` and `k` (or Down and Up) move the selection, which
keeps a visible focus ring even after focus moves elsewhere; `Enter` opens
the selected item and `n` starts a new session. On a selected graph, `r`
opens it, `p` pauses it and `c` continues it. `d` deletes a selected file
(or closes the selected session when it is the open one) after
confirmation. `Escape` closes the search bar, menu or open overlay, or
goes back one level (from another session tab back to Session, then to
Overview). While the terminal has focus, only the shortcuts above are taken
by the page — keys such as `Ctrl+C` (without a selection), `Ctrl+R`,
`Escape`, `Tab` and bare arrow keys reach the program unchanged. While a
text field or the search bar has focus, the list keys are ignored, and
`Alt+N` and `Shift+Arrow` stay with the field.

**Quick prompts** (the Quick tool in the toolbar) opens a sheet with the
host's quick prompts: each one's name and a one-line description, in the
order the host gives. One tap sends that prompt to the open session and
closes the sheet once the host accepts it. The list is asked each time the
sheet opens, so a prompt added on the computer appears without a reload.
If the person is mid-line in the session, the sheet says to finish or clear
that text first, and nothing is retried by itself. The Quick tool shows only
when the host offers quick prompts and you may write to the session; guests
and older hosts see no Quick tool.

The Prompt Builder keeps the phone's dictation: when the host transcribes
browser audio, a Mic button sits beside Send there. One tap records with a
live timer (two minutes at most, Cancel discards), the audio travels peer to
peer over the session channel to the host's own transcription, and the
returned text lands in the text area for review — never straight into the
session. Guests never see the Mic.

**Dictate** (the microphone icon in the toolbar, beside Paste text) speaks
into the open session. The button shows when the host transcribes browser
audio, you are not a guest and the browser can record. One tap starts a
recording and a bar over the terminal's bottom edge shows the elapsed time
and Cancel, with a short level band beside the time that follows the
microphone's volume and stays flat when no sound comes in; a second tap stops
and sends the audio, peer to peer, to the host's own transcription. While it transcribes the bar says so, and Cancel
still works. The text is typed into the session where the recording
started, with nothing submitted. If you have moved to another session, or
that one has ended, the text stays in the bar with Copy and Discard and is
never written to a different session. An error shows its message in the bar
until you close it, and nothing is inserted. Leaving the session, losing the
connection or hiding the app stops the microphone and discards the recording.
Recordings are capped at two minutes.

**Paste text** (the icon beside Copy) reads the clipboard and types it into
the session with nothing submitted, so you can review it before pressing
Enter. Pasted text with line breaks goes out wrapped while the session has
bracketed paste on, and asks first otherwise. When the browser refuses
clipboard access the button opens a one-field box to paste into by hand.
Pasting into the terminal with the system gesture or `Ctrl+V` works the
same way, while image pastes still start an upload as before.

**Copy** opens the terminal's text in a sheet where the phone's own long-press
selection works, with Copy selection and Copy all. With a mouse, drag over the
terminal and use the floating Copy button or `Ctrl+Shift+C`; plain `Ctrl+C`
stays an interrupt for the session, except on a computer where it copies
a selection instead (above). Copied text carries no trailing
spaces, and a line the terminal wrapped copies as one line.

**Close** ends the session on the host, not just this device's view: the
first tap arms a "Close?" confirm for a few seconds, the second sends
`kill{req,id}` and the view returns to the sessions list with a "Session
closed" note. A host refusal shows its message beside the title and the
button re-arms.

**Resize** (`+`, `−`) controls the terminal width from this device: `+`
shows fewer columns so the text is larger, and `−` shows more columns so
the text is smaller. Each press steps the width by 10 columns inside the
40-to-120 range on a phone (or up to the columns that fit the panel on a
wide screen when those exceed 120), starting at 60 by default on a phone
and the fitted columns on a wide screen, while rows stay fitted to the
panel. At either end the button that can do nothing more is disabled.
For screen readers each button is named by what it does to the text:
`+` is "Show larger text" and `−` is "Show smaller text".
Opening a session sends its current width at once, and a rotation, the
keyboard, or fullscreen re-sends the refitted rows; leaving the session
sends `resize_release`. The width is remembered per session on that
device. When another client resizes the session, this device follows in
place and takes its own size back on the next tap, key, or button press.
On a computer (1024 px and wider with a mouse or trackpad) the same buttons
change the text size by 1 px, from 9 to 28, remembered in the browser: the
terminal always fills its panel, so larger text means fewer columns. Moving
the pointer over the terminal never takes the size; a click or a key does.

Guests never send a size: they follow the host's columns and rows, and their text-size buttons change only the font on that device.
While following output, resizing, reconnecting, or opening and closing
the phone keyboard keeps the terminal's last row in view.

**Scrolling** a session with one finger: in the shell's history a drag moves
one row for each row the finger travels, and a quick flick keeps moving with
momentum that slows smoothly to a stop; the momentum depends on the finger's
speed, not on the screen's refresh rate, and a touch stops it at once. In a
fullscreen app (the alternate buffer) a drag sends one wheel step for about
every two rows of travel, so a program that moves about three lines per step
keeps up with the finger without flying past it. A new flick in the same
direction while the view is still moving adds a little speed to the new one.
Steps are sent once per drawn frame, so a long flick never floods the
connection, and keys you type are never held behind them. Horizontal swipes
between panes, text selection, two-finger gestures and the mouse wheel on a
computer work as before.

**Latest** (the round button at the bottom-right of the terminal) returns to
the newest output. On the shell it shows whenever the view is not at the end.
In a fullscreen app it shows once you have scrolled up more steps than down
since the last time you were at the end; a tap sends the steps back down and
hides it. Typing text into the session, leaving the fullscreen app or switching
session also clears the count, so the button hides.
The button sits above the last row, where you type, and is at least 44 px
across.

The **Prompt Builder** is one composer: a multiline text field, a Raw
toggle and a single Send button. Send opens a small choice of Send now or
Schedule; scheduling shows the date field above the buttons with no
immediate-send button while active. The primary button names the delivery
time in this device's time (preset to one hour from now) and updates as the
date changes, and Enter sends or schedules too. Back leaves the dialog with
the draft kept; an empty or past date schedules nothing and the date field
shows why. The draft survives closing the sheet until it is sent. The sheet
lists the session's pending schedules, each with a Cancel. The host delivers
a schedule even with no browser open; it needs the session still running at
that time. Terminals take no schedules, only agent sessions do.

**Raw** sends the line exactly as typed for the one line the host must
never wrap: with it on, the text goes to the open session followed by Enter,
so a slash command runs instead of arriving as pasted text. It takes a
single line — anything else disables the choice and says why — and disables
Schedule while it is on.

## Starting or resuming a session

When a host's GitHub sign-in expires, its row on the host list names the fix — run
`canopy remote login` on the host — with a Copy button, instead of offering Connect.

Signing in keeps a 30-day session cookie. When it expires, the page signs
out on its own and the sign-in screen says the session expired — a host that
reads as disconnected instead is still a host problem. A session cookie
without a session id is refused everywhere the relay checks sessions, the
same way an expired one is, so the browser returns to sign-in.

When a connection needs the relay's TURN server, the issued credentials last
four hours. The browser keeps them in memory and in the tab's `sessionStorage`
and reuses them for reconnects and new connections while at least half of
that lifetime remains, so reconnects and reloads of the same tab do not
spend another grant from the hourly limit. They are never written to logs or
to long-lived storage, and they are dropped when the tab closes, on sign-out,
on session expiry, when a session ends or is refused, or on a change of
account or host.

If ICE has not found a connection path six seconds after the host answers,
the browser tries up to two ICE restarts on the same connection. These retries
reuse the existing TURN credentials and do not interrupt the session; the
usual connection timeout still applies if no path is found.

The relay also revokes them at once, so they stop working before they
expire, when the session signs out, when its guest is dropped from the
host's allow list, or when the host removes the device that asked for
them. Only the caller's own credentials can be revoked this way: other
sessions and devices of the account keep theirs. If the revocation fails,
the sign-out or removal still goes through and the credential simply
expires on its own.

The relay also caps TURN credentials per UTC day: 200 in total across the
whole service, with a per-account cap set in the relay's deploy
configuration (currently 120 per account; 40 is only the default when
unset). A request abandoned before the response is sent or failed by
Cloudflare is released and does not spend the cap, and a repeat from the
same caller (the host, or the same browser device) within 5 minutes of its
last counted grant gets fresh credentials without counting again. When
either cap is hit the browser still tries the direct connection and says
which cap it is — "you reached your maximum for today" (with a note that
updating canopy on the computer may help, since older versions spend one
credential per connection) or "the relay is full today" — each with when
it resets and that some networks cannot connect without the relay.

**New session** starts one on the host: pick Agent or Terminal, then the
harness and directory (the host's last one is prefilled), optionally yolo, a
name and a first prompt. Yolo stays disabled for a harness that cannot skip
approvals.

On a host that speaks `dir_list`, the directory field gains **Browse**: the
picker walks the host's folders with a breadcrumb, a name filter and an
optional hidden-folder switch, and offers recent directories before the
first navigation. **Use this folder** fills the field without starting the
session; the typed path still works on hosts without the feature, and the
fake host's `?dirs=off` greets like one.

On a host that speaks `session_resume`, Agent offers a second control with
**New** and **Resume**. Resume lists the host's recorded conversations newest
first, each with its harness, folder and how long ago it started; a folder's
latest with no transcript is marked as such. The filter matches the name,
harness or folder, case-insensitively. Tapping a row brings that conversation
back on the host and opens its session. An empty history says "No past
sessions to resume."; a host refusal shows its message above the list with a
Retry. A host without the feature shows no Resume control. Against the fake
host, `?resume=off` greets like an older host, `?resume=empty` has no history
and `?resume=error` refuses the request.

## Files

The **Files** tab lists the host's and every session's files as one
union, newest first by default — on the home screen beside Sessions
and Graphs, and inside a session as the first pane, before Session. Terminal sessions
contribute none of their files to the union. New arrivals badge the
Files tab until it is shown, which clears the badge. A List/Mosaic switch above the grid
changes the layout and the choice is remembered on the device. A **Newest first** / **Oldest first** button beside it shows the order in use and switches it; switching goes back to the top of the list without downloading anything again. The order is remembered on the device, and a file that arrives keeps the place you are reading. An **Upload** button above the grid sends files (on a phone it shares a row with the order and view buttons, with the same gap the home's tabs use) to the host — or to the open session from its Files pane — on hosts that speak `shelf_upload`. To give the open session a file that is already on the shelf, open it from the session's Files pane and tap **Attach to session** beside Download: the viewer closes, the session shows, and the file's full host path is typed into the input once the terminal attaches, never submitted — as `Attachment: <path>` with one trailing space, or, for an image, as the path alone in its own bracketed paste (hosts that send no path keep Attach visible and write `Attachment: <name>` with one trailing space). A file uploaded from the session's own paperclip, drop or paste is typed into that session by itself when it finishes (once, in the same form), and waits for the session if it is not attached yet. Files uploaded from the Files pane show an **Attach** chip there instead; tapping it shows the session and types the reference the same way. No chip is offered once the session has ended or when you are a guest of it; the file stays on the shelf and nothing is typed. Small
files (256 KiB or less) are fetched ahead so their previews are local,
as are HTML files of 512 KiB or less for their thumbnails;
larger images load as their cells come into view, and other larger files
download when opened. Each row carries **Send to session** beside **Delete**,
both at finger size: Send shows only while a session admits attachments
(on the home tab it asks which session takes the file), Delete needs no
session. Download lives in the viewer. A reconnect re-asks for
downloads still in flight and continues each from the first part it is
missing, keeping the parts already received. A file that changed on the
shelf (its name, type, size or creation time) downloads from the start,
and so does a host that answers from the first part again. A failed upload offers **Retry** beside its
dismiss, re-sending without reselecting the file, and files dropped
together get unique names (`a.txt`, `a (2).txt`). Each file is titled
with its own name in every shelf list, wrapped in full so
files sharing a caption or differing only at the end stay distinguishable.
When a file has a caption, it appears below the name as a quieter
secondary line (not shown when empty or blank). Thumbnail and viewer
images use the file name as their alternative text. An HTML file of
512 KiB or less shows the start of its page as its thumbnail; a larger
or unloadable one keeps its extension chip. The viewer plays videos (centered and fitted inside the stage without
scrolling) and audio with the native controls, animates GIFs, renders
markdown as formatted text (links open in a new tab), and shows HTML
pages sandboxed with no scripts; an HTML page with a script or an `on*`
attribute gets an Enable JS button, and Enable JS plays it in a second frame (see
"Running an HTML page" below); PDFs show their pages one below the
other, fitted to the width, with the current page and the total shown,
pinch and double-tap zoom, and scrolling to move around a zoomed page
(links inside a PDF do nothing); a file the browser cannot play or read,
or a PDF that is damaged or needs a password, falls back to a download
card with the reason.
Download and Delete stay available for every file, and swiping or using
the arrow keys steps through the files in the order shown.
Up to 640 px wide the viewer's bar has two rows. The first holds the name,
cut with an ellipsis when it does not fit (its full text is the title), the
caption on one line under it when there is one, the counter and the close
button. The second holds previous, next, Download, Attach to session (when
offered) and Delete; there Download, Attach and Delete show only their icons,
and their names stay for screen readers. Above 640 px the bar keeps one row
with the labels beside the icons.

A file that is still downloading when it opens shows the living honeycomb
where the file will appear, the same one as the session's loading screen.
The cells light from the centre of the view outwards, so the lit area grows
as a circle. The loaded area stays alive as it grows, with each step flashing
at its edge, and fades to a faint shadow when no data arrives. Only the cells the screen shows count: at 25% a quarter of
those visible cells is lit, however many cells the comb has off screen. A
small line under them gives the percentage and the size ("40% · 2.0 kB of
5.0 kB"), also read by assistive technology as a progress bar. A resumed
download starts from the part already received. When the file is ready the
honeycomb dissolves into it in about a third of a second. A file that is
already on the phone, or ready within 150 ms, opens with no honeycomb. Touching
or dragging the honeycomb sends light ripples without moving the viewer.
If the download fails ("Couldn't load NAME.") or the connection drops
("Connection lost. Try again when it is back."), the honeycomb stops and dims
under that line, keeping the share it had when the download failed, and a
**Retry** button asks for the file again. With reduced
motion preferred the cells light with the progress without any movement or
ripples. Closing the viewer stops the animation at once.

Deleting from the viewer's Delete button shows "Deleting…" until the
computer answers. If the answer is an error, or nothing comes back within
10 seconds, or the connection drops, the viewer stays on the same file, the
button works again, and one line under the bar says why ("Couldn't delete
NAME", "No answer from your computer. Try again.", or "Connection lost. Try
again when it is back."). When the file is gone (the computer confirms the
delete, or the file was removed elsewhere), the viewer closes and the list
says so for four seconds: "Deleted NAME" if you tapped Delete on it, or
"NAME is no longer available" otherwise. The viewer never moves to another
file by itself. Names longer than the line are cut with an ellipsis.

### Running an HTML page

An HTML file with a `<script>` element or an `on*` attribute shows an
**Enable JS** button over its still view; any other HTML opens as before,
with no button. A file the owner's session sent starts running as soon as it
opens; a file a guest or this device uploaded stays still until **Enable JS**
is tapped. Enabling replaces the still view with the running page, which
fills the viewer; the button then reads **Disable JS** and goes back to the
still view. Closing the viewer or moving to another file removes the
running page.

The isolation comes from two frames. The still view keeps its empty sandbox
and no scripts. The running page lives in an iframe with
`sandbox="allow-scripts"` and nothing else, loading `/run/`, a document of
ours with its own Content-Security-Policy (`public/_headers`: no network,
no frames, no forms, no base URL). The viewer hands it the HTML by
`postMessage` once the frame says it is listening, and the frame takes
one message, and only from its parent. Because the sandbox gives the page
an opaque origin, it cannot read the Remote's origin, cookies, storage or
IndexedDB, call the Remote's functions, open windows, navigate the Remote
or reach the network; the viewer ignores every message it sends.
Scrolling and touches inside the page stay with the page; the previous,
next, download, delete and close controls keep working.

A page that needs the network shows what it could load and the viewer says
"This page runs without internet access" under **Disable JS**. If the running frame
does not answer within five seconds, the viewer returns to the still view
and says "This page could not be run.".

## Watching graphs

Every wait shows the same living honeycomb. It is already moving when it first paints and keeps moving while it is on screen; a tap or a drag adds its ripple to the motion without restarting it. On the home, while the first session list has not arrived, the honeycomb fills the area below the header with "Connecting to the host…" as its line, and Sessions, Graphs and the New session entry appear in one step when the first session list arrives. An offline or retrying home keeps that one honeycomb and changes only its line; offline with cached shelf files, it also shows one Files tab that opens the cached shelf. A Graphs list that is still loading fills the height below its heading down to the bottom of the screen. A shelf with no files shows the honeycomb in the file grid's place, with "No files on this shelf yet." as its line at its bottom left and the upload controls above it. The honeycomb starts below the controls and runs to the bottom of the screen (in a session's Files pane, in the home's Files section and in the Files sheet), never shorter than 320 px, and it follows a change of screen size or orientation. Upload rows in progress sit above it and take the space that is left; the honeycomb leaves when the first file appears and returns when the last file is deleted, and an upload row does not remove it. With reduced motion the honeycomb is a still scatter of softly lit cells, with no continuous animation. Each honeycomb is removed when its place is left, and none animates while the page is hidden.

The home screen switches between three tabs — **Files**, **Sessions** and **Graphs**, in that order — and remembers the open one on the device across reloads. On a computer (1024 px and wider with a mouse or trackpad) the header stays on one row and the home shares the computer frame: the top bar described above and a side column with **Overview** and **Files**, then **Agents** and **Terminals** groups with their own + buttons. Overview shows only graphs, with no session or machine panels; sessions stay in the side column. A **Running** section lists every running, paused, waiting, blocked or failed graph as cards in two equal columns, with the count in its heading; beneath it, a **Finished** section lists done graphs as flat rows with no box and only a thin bottom separator. When only finished graphs exist, the top heading reads **Finished**. A Running card shows the graph name with its current node at the right, the spec it is working on clipped at two lines, a progress bar with one segment per spec (completed segments filled and the current one marked apart), and the directory basename in monospace with "N of M specs" at the bottom; paused, waiting, blocked and failed cards name their state in words as well as colour. A Finished row shows the name, the directory basename in monospace and the spec count (such as "71 specs" or "1 spec"). A card or a row opens the graph and nothing on it changes the graph's state; with no graphs the Overview shows one line ("No graphs on this machine"). The computer home reads as a desktop tool: headings and rows wear the interface sans face, colour marks only status and focus, and the top-bar controls (host status with metrics, notifications, settings, account) are borderless icons or text that name themselves on hover, with Disconnect in the account menu rather than the bar. The header stays short with the wordmark on one line while the machines' background is unchanged; phones keep the card design. The Files tab shows the files page described below and carries the unseen-files count; when the host offers no files (guests never get any) the tab is hidden. Graphs lists
every graph running on the machine — name, status, `done/total` with a
step bar that draws one segment per node of the running spec (passed
nodes filled, the running node taller, a node waiting for approval
hatched, pending nodes outlined; a spec of more than 16 nodes merges runs
of passed or pending nodes to fit, and if that is not enough it shows one
segment per state), the current spec and the workdir. The bar's accessible
name gives the count and the running or waiting step. A row whose host
sends no node states keeps the percent bar. It keeps itself current while
it is on screen and the page is visible: asked again 10 seconds after each reply,
and when the tab opens, the page returns or the connection comes back.
A small dot in the heading shows the sync: pulsing while a request is in
progress, and the warning colour after a request that got no reply in 15
seconds, until the next good reply. With reduced motion the dot changes
colour without pulsing. The dot is not a button, and there is no reload;
hovering shows its state as a tooltip. On a computer the sync dot is
hidden; when graphs cannot be updated, **Could not update** appears
beside the heading and is announced to assistive technology.
Running graphs sort first, the rest by name; a row moves as its status
changes.

The Graphs list and each graph's last drawing are also kept on the device
in IndexedDB (`canopy-remote-graphs`), per signed-in user and host: the
20 graphs whose watch started most recently. A reopened tab paints the
stored list at once while the host answers, and an opened graph paints
its stored row and drawing with "Updating…" under the header until its
reply arrives. Sign-out and Forget drop the user's stored graphs, and
removing a paired host drops that host's. A guest stores nothing.

Tapping a row opens the graph: the same plate the catalogue draws, with
the running node lit, the passed and failed nodes badged, and the queue
below it as a checklist that ticks as specs finish. The plate is a pan and
zoom canvas at every size. On a computer the open graph shares the computer frame — the top bar and side column with no back arrow, so the way back is the logo or the Overview entry — with the drawing at the left and the specs in a 380 px column at the right when the content area is at least 1200 px wide; when it is narrower than 1200 px (such as a 1280 px window with the side column open), the specs move under the drawing and the drawing takes the full width. The drawing opens fitted whole inside its frame (the same as pressing Fit) and stays fitted when the window or side column changes size until you zoom or pan, with Fit returning to it. When zoomed out so labels would be smaller than 11 px on screen, the current node's name stays readable at 11 px or more (with its harness line hidden), shifts clear of ensemble boxes and other names when needed, and wears a dark halo so it stays legible over lines beneath. Ensemble names stay at least 11 px inside their boxes using natural letter widths (never stretched or squeezed, and with no extra letter spacing while zoomed out); names wider than their box are cut with `…` and reveal more letters as you zoom in, keeping the full name and member count in the tooltip. Member counts, member numbers, edge labels, error/fail marks at edge ends and `✓ done` labels stay hidden until they reach 11 px on screen; other node names and harness lines hide until you hover, focus them with the keyboard, or zoom in. It never overflows its frame or scrolls the page; the specs scroll in their own column. The computer view reads in the interface sans face with monospace for paths and identifiers, and its spec rows are flat with a thin separator and no box. A guest's shared sessions form a card grid with columns of at least 320 px. While the graphs list or a graph's drawing is
still on its way, the stage shows the same dark honeycomb with a small
quiet status line instead of a spinner, and it answers to taps the same
way. Error edges (the dotted recovery links) stay
hidden unless the Show error edges checkbox above the plate is ticked;
the choice is remembered on the device. Leaving the view (back,
another tab, a hidden page) stops the live updates; returning resumes
them. If the link drops, the view keeps its last state and says when it
arrived, then resumes on reconnect.

Watching never resets a graph, and the controls live only in the open
view, never in the list rows. While a graph runs, the view offers
**Pause**; a paused or refused graph offers **Continue** instead (on a
computer, sized to match the other controls of that bar). Pause
takes no confirmation: it is reversible, and the running node finishes
first. The new status arrives live through the same pushes, and a refused
request names itself on the view's note. The buttons need a host that
speaks `graph_control` — against an older host the view stays read-only
and shows no button. Against the fake host (`/fake.html` in development) the default fixture
graphs exercise the whole view, with the running one advancing every 2 seconds;
`?board=on` adds desktop Overview fixtures (blocked, waiting for approval, a
two-line-clipped spec, a 13-of-17 segmented bar and a 71-spec finished row),
and `?graphs=empty` serves an empty graphs list.

## Notifications

The signed-in header carries a gear: **Settings** opens the settings view
at its own address, so the phone's back button closes it. The view holds the
**Notifications** row for a host that speaks `push`, which says that it
covers graphs, files sent by agents and messages from agents, the connected
computer's name and state, how long the sign-in lasts, the app version and,
while the app is not installed, an **Install app** button. The row's one
switch is named **Notifications**: it turns notifications on and off, and
with notifications off it is the only control in the row, with no divider and
no kinds below it. On a phone browser
that offers no install prompt (an embedded tab in another app, say) the
Install section shows no button; after 5 seconds it shows the steps: open
this page in the full browser from its menu, then tap Install app or Add to
Home screen. A
prompt that arrives at any moment while settings is shown replaces the steps
with the button; a person who already installed the app sees "Canopy is
installed. Open it from its icon on your home screen." Turning
notifications on asks the browser's permission, fetches the host's
key, subscribes, and hands the subscription to the host; turning it off
unsubscribes and tells the host to forget this browser. The first tap is
enough: the browser finishes registering the notification worker before
it subscribes. If that takes more than 10 seconds, or the host does not
answer within 15 seconds, or the connection closes meanwhile, the row
says so ("Notifications could not start in this browser. Try again.",
"The host did not answer. Try again.", "The connection closed. Try
again.") and the next tap starts again. If registration fails in Brave
with a push service error, the row tells you to open
`brave://settings/privacy`, turn on "Use Google services for push
messaging" and restart the browser; any other registration failure
names the failure and a next step instead of showing a bare error code. Each host holds
its own subscription, so one host never silences another. After a reload or
a reconnection the row shows on again when the browser still holds the
subscription and the permission is granted: the same subscription is sent to
the host once more, with no prompt, and a host error or a 15-second silence
leaves the row as it was, with no note. A tap on a graph notification opens
the graph after sign-in and the connection; a notification the page cannot
read appears as a generic Canopy notification.
On an iPhone or iPad the row instead explains that notifications need
the app on the home screen, with the steps. When the browser blocked the
permission the row says so and how to allow it. Guests see no gear and no
row. Signing out removes every push subscription of the browser.

With notifications on, a host that announces `push_kinds` also shows one
switch under the row per kind its list carries: **Needs your approval**
(`graph_approval`), **Graph blocked** (`graph_blocked`), **Graph failed**
(`graph_failed`), **Graph finished** (`graph_completed`), **File from an
agent** (`file_received`) and **Messages from agents** (`agent_message`). The
page asks the host with `push_prefs{req}`, which answers
`push_prefs{req, kinds}` with one boolean per kind; moving a
switch sends `push_prefs_set{req, kinds}` with that kind alone, and the
host's full `push_prefs` answer settles it. A failed load offers a retry; a
failed save reverts the switch and says so. Kinds turned off still appear in
the notification list. Turning notifications off hides the switches; turning
them on again in the same page shows the same choices without asking the host,
and a reload asks the host again.

Until settings is opened once, and while notifications are off or blocked
for the host, the gear carries a small mark whose tooltip reads
"Notifications are off" (the mark is not shown in the computer layout). The sessions home
itself starts with New session and the session list: it carries no
notification row, no install notice and no computer card.
Settings works offline with what the browser already knows.

The header account menu carries a fixed **Install app** entry (above
**Sign out**) on every signed-in screen where the menu exists —
sessions, hosts, pair, graphs, and metrics — for as long as the page is
not installed and the browser offers installation (or the device is an
iPhone or iPad, where it opens the same home-screen steps sheet). In
browsers that offer no way to install, the entry is hidden. It shares
the settings view's install prompt, so there is only one prompt to accept,
and it disappears without a reload once the app is installed or detected
as installed. It
never appears on the sign-in screen, in the guest view, or over an open
session. A prompt the browser offers while the page is still loading is kept,
so the entry appears as soon as the signed-in screen does.

The connected host's badge in the header names its state. From 360 px the
header's controls share one row under the logo, with the metrics below; a long account or host name is cut with an ellipsis. On a phone that row is settings, account, bell, host and Disconnect, and below 640 px Disconnect shows only its icon while screen readers still hear its name. On a computer the row is ordered logo, host, metrics, bell, settings and the account menu, with Disconnect in the menu rather than the bar. The SysInfo screen has no back arrow; the header logo returns home (and on a computer the side column is there too). When the host's
sign-in expired, the sessions home says so above the session list: the fix
is to run `canopy remote login` on the host, with a **Copy** button. That
host is never offered for connection. A host whose relay socket just
dropped stays in the computers list as reconnecting for a minute instead
of vanishing and coming back; while it waits it is not offered for
connection either.

When an agent needs input or finishes, its row in the session list
carries a dot badge plus a one-line `title — body` entry ("Needs your
approval", "Board ready", "Render finished"). Opening the session
clears its badge. Guests never see these notifications.

### The notification centre

A host that speaks `notifications` in its hello gives the owner a bell in
the header, on the home and inside a session, with the unread count (`9+`
from ten). Guests see no bell: the host refuses them by its own check. The
bell opens the **Notifications** sheet: the kept notifications, newest first,
under *Today*, *Yesterday* or the date. Each row shows its kind's icon, title,
body and time; an unread row is marked by a dot, and screen readers announce the word
"unread" (it is not drawn), so the mark is not colour alone. The list loads 50 rows at a time as its end comes into view.
**Mark all as read** marks every row; an empty list says "No notifications
yet".

A tap marks its row read and opens what it is about: a graph opens its
graphs view; a file opens in Files of its session with the viewer on that
file. A target that no longer exists leaves the row saying "No longer
available" and opens nothing. New and read notifications arrive live and
change the count and list in place; a reconnection reads the list again.

A file_received push (an agent sent a file) tapped on the phone opens the
Remote on that file, also when the Remote was closed, and marks its row read.
Each file keeps its own phone notification: notifications of different
sessions, and of different files, do not replace each other.

An agent_message row (a message an agent sent with its `notify` action) opens
its session when tapped, in the centre or on the phone's push; a session the
host no longer lists opens the sessions home with "That session is gone."
instead.

The frames, all additive to v1: the browser sends `notifications_list{req,
before?}` (page one has no `before`; `before` is the id of the last item
received) and `notifications_read{req, id}` or `{req, all: true}`. The host
answers `notifications{req, items, unread, more}` and `ok{req}`, and sends
`notification{item, unread}` and `notifications_state{ids, all, unread}` when
one is raised or read. An item is `{id, kind, title, body, graph_id,
session_id, file_id, created_at, read_at}`. The simulated host (`?notifications=off`
hides the feature) answers the same frames.

## Offline home

When the browser is offline or the relay cannot be reached, the home
screen mounts the same dark honeycomb with a quiet monospace line
(`offline · cached shelf available` or `offline · waiting for network`)
and drops it cleanly once the browser returns online. Offline with cached
shelf files, the home shows the honeycomb and one Files tab that opens the
cached shelf. Offline with no cached files, it shows only the honeycomb.
While connecting, it shows only the honeycomb. Sessions, Graphs and New
session appear when the first session list arrives. A minimal Service
Worker (`offline-sw.js`) caches the app shell, self-hosted fonts, hive
assets, and manifest/icons while keeping `/api/*`, `/auth/*`, `/ws/*`,
`/mcp`, and marketing `/home/*.webp` scenes out of precache.

Lightweight shelf metadata, UTF-8 text previews (up to 128 KiB per item,
no binary blobs or auth tokens), and the active Prompt Builder draft
persist in `localStorage` under a 1 MiB FIFO cap
(`canopy.remote.offline-shelf.v1`), so cached shelf items remain readable
after an offline reload and reconcile with the host shelf on reconnect
without overwriting prompt drafts.

Downloaded shelf files (images, videos, PDFs and other large files) are
also kept on the device in IndexedDB (`canopy-remote-shelf`), capped at
256 MiB with the oldest copy evicted first. A stored copy opens after a
reload without a new transfer, also offline, only while its name, type
and size match the file the shelf lists. Copies are kept apart per
signed-in user and host; a removed file or an ended session removes its
copies, and a sign-out (or Forget, which signs out) removes the signed-in
user's copies on every host. A browser that refuses storage keeps working
from the network as before. The Graphs tab's stored list and graph
drawings (see Graphs above) follow the same rules: per user and host,
dropped on sign-out and Forget, and never kept for a guest.

## Guests

A host shares sessions with another GitHub account through an invite:
`canopy remote invite <login>` prints a single-use code and the guest
link `<origin>/g/<owner_uid>/<host_id>#invite=<code>`. The guest opens
the link and signs in with GitHub (the page comes back to the link after
the sign-in); the code rides the fragment, so it never reaches the
relay's logs or a Referer. The page keeps it in this tab's
sessionStorage only, strips it from the address bar, and opens the
relay's guest door with its canonical `CNR-XXXX-XXXX-XXXX-XXXX` form,
the string whose SHA-256 the host publishes. A current link carries a
second part after a dot — the binding secret the page uses to prove the
offer comes from this device; only the door part ever reaches the
relay. Once the host admits the device, the page drops the secret from
sessionStorage and keeps only the door part so later offers go out
signed by the device key without it. A link without a code asks for it
in a form (`CNR-XXXX-XXXX-XXXX-XXXX` plus a dot and 26 characters; case,
spaces and dashes do not matter). An old link with no second part
cannot bind a key, and if the host rejects the offer signature the page
also stops retrying: both cases ask for a new invite link. The relay
refuses a wrong, expired, revoked or used code before the socket opens;
the page says so and asks again. Each code opens the door once, so a
guest whose relay socket closes after joining needs a fresh invite.
Logging out or letting that session expire also closes the guest's open
relay sockets (other sessions of the same account and other accounts
stay connected), and it revokes the TURN credentials issued to that
session. Dropping a guest from a host's allow list revokes the TURN
credentials of that guest's sessions the same way. Each host of an owner
keeps its own guest list and invites: an invite admits a guest only to
that host (one socket per login per host), and revoking trust or publishing
an empty list on one host leaves another host's guests and invites untouched.
If the host never answers the offer — nothing back within 20 seconds,
or an answer the page cannot read — the page leaves the loading screen,
says the host did not answer, and offers a Try again button that sends
a fresh offer without reloading the page.
Against the fake host, `/fake.html?screen=guest` starts connected,
`&invite=ask` starts on the form and `&invite=refuse` also refuses the
first code.

A guest's session shows the owner's control row — smaller and larger
text (the guest's own size, 8 to 28 px in one-pixel steps, remembered on
the device and never sent: the columns and rows stay the host's), Keys,
Builder, Copy, Paste and Fullscreen, plus the button to the latest
output. The guest Builder is its own box: it sends the typed text with
or without Enter and offers no catalogue, files, skills, schedule or
microphone, and asks the host for none. On the first open the size starts
at the largest one, from 8 to 16 px, at which all the host's columns fit
the panel. With a fine pointer, dragging
over the terminal selects text even while the program on screen takes
the mouse, and Ctrl+C or Cmd+C copies the selection without sending
anything; a plain Ctrl+C still interrupts. A guest the host leaves
watch-only keeps the zoom buttons, Copy, Fullscreen and the latest
button while Keys, Builder, Paste and the key bar hide at once: typing,
pastes and sends are dropped for that session.

## Connecting an AI client (OAuth)

A cloud AI connector (Claude, ChatGPT, Gemini) reaches a host's sessions
through `POST /mcp` with a bearer token. It obtains one without the QR
pairing: the connector registers itself (`POST /oauth/register`, RFC 7591),
sends the user to `GET /oauth/authorize` with a PKCE S256 challenge, and
the user approves on a consent page. The page shows the host of the redirect
URI as the address that receives the access, the client's name as the name
the client gives itself, and one sentence per scope (`read`, `orchestrate`,
`workspace-read`, `workspace-write`, `exec`; `orchestrate` says it equals
access to the computer). The request may name the computer with `host_id`;
then the page shows that computer's label and offers no choice. Without
`host_id` the page lists the user's connected computers as radio buttons, none
selected unless there is exactly one, and `Allow` needs a selection. With no
computer connected the page says so, asks the user to open Canopy and turn the
Remote on, and offers only a link that repeats the request. The chosen
computer is checked again against the user's connected computers when the code
is issued: a computer that is not connected now is refused with `unknown_host`,
and a form whose fixed computer was changed is refused with `invalid_consent`.
When OAuth is off on the chosen computer, the client learns it on its first
call; the page reminds the user that OAuth access must be allowed on that
computer with `canopy remote mcp oauth`. A signed-out browser is sent through
GitHub sign-in (`/auth/login`) and returns to the consent page. The approval itself needs
that session: a `POST /oauth/authorize` without it is refused with
`401 login_required`. The connector then
exchanges the single-use code (valid two minutes) at `POST /oauth/token` for
an access token (`cnpy_oa_…`, one hour) and a refresh token (`cnpy_rt_…`,
30 days). Each refresh rotates the refresh token; presenting a spent one from
the last 24 hours revokes the whole grant, and an older spent one is refused
with `invalid_grant` and ends nothing. `POST /oauth/revoke` (RFC 7009) ends a
grant at once; a token it does not recognise changes nothing. A `/oauth/*`
POST over 16 KiB gets `413`, and a redirect URI over 512 characters gets
`invalid_redirect_uri`. Discovery lives at `/.well-known/oauth-authorization-server` and
`/.well-known/oauth-protected-resource`. A bearer that is missing, expired
or revoked gets `401` with a `WWW-Authenticate` header that points at the
protected-resource metadata.

Only a hash of each token and of the client id is stored. A grant (one
OAuth family) has one stable id, its `grant_id`, which is also the
`token_id` of its calls. The room sends each host its live grants over its
relay socket as `mcp_grant_sync` (`{grants:[{grant_id, client_name, scopes,
expires_at}]}`) when the host joins and whenever a grant is created,
renewed or ended, and a host ends one of its grants with
`mcp_token_revoke` and `origin: "oauth"`. Host-minted tokens keep their own
`mcp_token_sync` and `mcp_token_revoke` frames. Each grant is limited to 60
calls a minute; the room keeps at most 20 live grants per user (the one
renewed longest ago ends when a new one passes that) and 20 pending codes.

### Adding the connector from the settings

The settings view of a connected computer shows an **AI chats** section,
between Notifications and Computer: on a phone once that computer has
announced its MCP tokens, and always on a computer layout. Guests do not
see it. It has three steps: on a phone each has a labelled copy button
(after a copy it reads «Copied» for two seconds), and on a computer each
command sits in a monospace field with a copy icon inside at the right
that morphs from Copy to Check for two seconds (and announces «Copied»).
If the browser refuses the copy, the text stays selected so you can copy
it by hand.

1. **Allow it on your computer**: run `canopy remote mcp oauth read`. The
   `read` level lets the chat see sessions, graphs and results, but not
   change anything.
2. **Add the connector in your chat**: add the connector address
   `https://remote.univerlab.org/mcp`. The chat then opens this site to ask
   for your permission.
3. **Try it**: paste this first prompt into the chat once it is connected:
   `Use the Canopy connector. List my sessions and graphs, tell me which ones need my attention and why, and do not change anything.`

A closed **Where to add it** disclosure lists where each chat keeps its
connector settings:

- Claude: Settings, Connectors, add a custom connector.
- ChatGPT: Settings, Connectors; it depends on your plan.
- Gemini: Connected Apps on gemini.google.com; not available in every
  country or account.

Menus change; look for connector or MCP in the settings of your chat.

To end the access, run `canopy remote mcp token list` on the computer to see
the tokens, then `canopy remote mcp token revoke <id>` with the id of the one
to end.

The server card, which describes this gateway for tools that discover it, is
served at `/.well-known/mcp/server-card.json` and `/mcp/server-card`. The card
says the gateway needs OAuth and names the protected-resource metadata.

On the computer Overview, blocked, waiting, failed and paused graphs appear
under **Needs attention**, above the separately counted **Running** graphs.
The attention group is hidden when empty. The computer Files panel aligns
its contents to one margin and truncates long file names visually with an
ellipsis while keeping the full name available on hover and to assistive
technology.
