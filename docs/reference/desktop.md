# The desktop app

StarCore's third client, for Windows: Mission Control in a native shell (Electron, in
`desktop/`). It is not a third renderer. The app draws nothing of its own: it shows the web
client of a StarCore server, holds that server's session itself, and gives Mission Control a few
things a browser does not (an upload's progress on its own address, music that keeps playing
with the window closed, a list of servers). The design and the reasons behind it are in
`docs/project/desktop-design.md`; the plan it was built from is `docs/project/desktop-plan.md`.

The app claims exactly the web client's capabilities: a document that runs in Mission Control
runs the same in the app. There is no Engine change and no UI contract change.

## Running, testing, building

From `desktop/`:

| What | Command |
| --- | --- |
| Install Electron (downloads it) | `npm install` |
| The rules' tests, without Electron | `npm test`, or `node --test desktop/tests/*.test.mjs` from the repository |
| The shell against a stand-in server | `npm run e2e` (about two minutes; writes a 2 GB file in the temp folder and removes it) |
| Start the app | `npm start -- --user-data-dir=<a temp folder>` |
| Frame pacing, in the app / in Edge | `npx electron tests/e2e/frames.mjs` / `node tests/e2e/frames.mjs --edge` |
| Short screens: every page reachable at 1280x360 | `npx electron tests/e2e/fit.mjs` (a real server: `FIT_ORIGIN`, `FIT_USERNAME`, `FIT_PASSWORD`; another size with `FIT_SIZE=1280x320`) |
| The Windows installer | `npm run dist` (writes `dist/StarCore Setup <version>.exe`) |
| The installed app, checked from outside | `node tests/e2e/installed.mjs "<the installed StarCore.exe>"` (about a minute; opens the app's windows) |
| The system's file dialogs, answered for real | `npx electron tests/e2e/save.mjs` (about a minute; takes the focus, and works in a folder of its own in the home folder, which it removes) |

Run the app against an isolated Engine with its own data directory and a test account, never
against a real configuration. The end-to-end run starts its own stand-in server
(`tests/e2e/stand-in.mjs`) and needs no Engine.

The end-to-end run loads the shell into an Electron of its own, which the installed
executable's fuses refuse; so it runs on the development build (the same source, the same
Electron), and `tests/e2e/installed.mjs` checks the installed app from outside, each time with
a profile of its own: it never runs as plain Node, ignores `NODE_OPTIONS`, `--inspect`,
`--remote-debugging-port` and `--ignore-certificate-errors`, listens on no port, loads Mission
Control from the server, shows its shipped copy while the server is down and reloads from the
server once it answers. It puts the development Electron
through the same probes first, where the answer must differ, so a probe that could not fail is
seen.

`tests/e2e/save.mjs` is apart from both: it has the page ask for the system's save, open and
folder dialogs and answers each one itself (`tests/e2e/dialog.ps1` drives the dialog's own
controls), so it needs the desktop and is not part of `npm run e2e`.

## How it works

- **One address for the page.** The web client always lives at `starcore://app/`, an address of
  the app's own (a standard, secure scheme that supports `fetch` and streams, registered with
  no one else on the system). The shell's own pages live at `starcore://shell/`.
- **Where the files come from.** When a window loads, the shell asks the server for the page. If
  it answers, every file of that load comes from the server (the Mission Control that belongs
  to that Engine); if not, every file of that load comes from the copy shipped in the app,
  which shows Mission Control's own "cannot reach" state. The two never mix in one load. While
  the shipped copy shows, the shell asks the server every five seconds and reloads the window
  once it answers.
- **Each server apart.** Each server in the list has its own storage partition: caches, local
  storage and the session never meet another server's. One app window at a time; opening
  another server closes the first one's window.

## The relay

The handler of `starcore://app/` forwards `/api/` to the active server and nowhere else. Every
other path is a static file, `GET` and `HEAD` only; a path that is not under `/api/` as written
but would be once decoded or with its case folded is refused.

| Rule | |
| --- | --- |
| Who is answered | Only the app's own documents: the app page and what shares its origin, by the origin the engine below says started the request. A request with no one behind it is the shell's own (a window it loads or reloads) and may only read, as may the one request the shell's filter does not see (a download the app page asks for). Anything else inside the window (a page of another site in a frame, a sandboxed document of the server) is not answered: the session goes with every request the relay forwards, and a browser would not send the session cookie with those either. |
| The session | Taken from the `starcore_session` cookie of the server's sign-in or first-setup answer, held by the shell (encrypted on disk with the system's facility, DPAPI on Windows, or in memory only where there is none), sent as `Authorization: Bearer` on `/api/` requests except sign-in and first setup, forgotten at sign-out or when the server clears the cookie. The page never sees it. |
| Going out | The page's `Cookie`, `Origin`, `Referer`, any `Authorization` it set and the shell's own headers are dropped, with what describes one connection. The sign-in request gains `device_name: "Desktop app"`. |
| Coming back | `Set-Cookie` is dropped. Under `/api/`, code (JavaScript, CSS) comes back as plain text, every answer carries `X-Content-Type-Options: nosniff`, and an answer that could open as a document able to run script gets `Content-Security-Policy: sandbox`: HTML, XML and what derives from them, SVG, a multipart stream, no type, or a list of types (every type named counts, a header given twice too). |
| Script and style under `/api/` | Refused, whatever their type: a request under `/api/` whose use is a script, a worker or a style sheet never leaves the app. A Satellite's files can be read, shown as an image, a media or a document, and saved. |
| Redirects | Followed only while they stay on the server, five at most; a redirect of a request that carries a body is an error (502). |
| Bodies | The server reads a body by its `Content-Length`. The page declares a file's length in `X-StarCore-Body-Length` (and an id in `X-StarCore-Transfer` for its progress); a body without a declared length is read up to 1 MB to learn it and refused beyond (413). A body shorter or longer than declared ends the request (502). Bodies are streamed in pieces of 256 KB, never held whole. |
| Abandoned requests | When the page abandons a request (a cancelled upload, a media element that seeks, a window that closes), the server's side is abandoned too. |
| Certificates | Checked on every path, with the system's store; no way round an error: the shell drops Chromium's switches that would ignore one, and the path that sends bodies does not let the environment turn the check off (`NODE_TLS_REJECT_UNAUTHORIZED`). A plain `http://` server is allowed, as in the Android app. |

## The bridge

Mission Control finds the app through one module, `mission_control/ui/host.js`, which reads
`window.starcoreHost` and does nothing in a browser. The object exists only for the app page
itself, at the top of its window; a file window and the servers page never have it.

| Entry | What it does |
| --- | --- |
| `kind`, `platform`, `version` | `"desktop"`, the system, the app's version. |
| `reportPlayback({ state, title, artist })` | What plays, for the notification area icon. The shell strips line breaks, control and reordering characters and caps each text at 200 characters. |
| `onPlaybackCommand(listener)` | The icon's commands: `"toggle"`, `"next"`, `"previous"`. |
| `onTransferProgress(id, listener)` | An upload's progress, `{ sent, total }`, at most every 100 ms and once at the end, sent only to the window that made the request. |
| `showServers()` | Shows the servers page, at most once a second. |
| `openInBrowser(route)` | Opens this server in the system's browser at one of Mission Control's routes (`#/...`). The page gives a route, never an address; at most once every two seconds. |

Every message is checked in the main process before anything else: it must come from the app
page's main frame, in an app window. The servers page has its own bridge
(`window.starcoreShell`: list, add, remove, open), checked the same way.

## Windows, links, files and permissions

- The app window only ever shows `starcore://app/` (Mission Control routes by hash). A file
  opened from it ("Open" on a file) gets a window of its own, of the same partition, with no
  bridge, no handle on the app window and no way to navigate; eight at most are open at a
  time. A reload (F5, Ctrl+R, or the shell's own when a server returns) loads the window's own
  address, whatever address the page has given itself. A link to another site goes to
  the system's browser (`http` and `https` only, at most once a second per window); anything
  else opens nothing. A window the
  shell did not open is closed.
- **No Satellite code with native reach.** A Satellite's own page (`page.js`) never runs in the
  app. A Satellite that has only its own page shows a notice, "Not available in the desktop app",
  with a button that opens the server in the system's browser.
- Permissions are refused unless listed: the app window may write to the clipboard
  (`clipboard-sanitized-write`) and go full screen; a file window may go full screen.
- A download asks where to save in the system's dialog; three at most wait for their place at
  a time. Where the page asks for the dialog itself (Mission Control's download queue), the app
  page may write the file that dialog made (`fileSystem`): a file, not a folder, that is empty
  when the engine below first asks about it, as the save dialog leaves it, and that file again
  while the app runs. It cannot read it back, rename it, or use a file picked to be opened or
  a folder this way. A place the system protects (its own folders, an app's data, this app's
  included) is refused with a word from the shell and the choice of another place.
- Closing the window while transfers run asks first ("Transfers are running. Close anyway?").
- Closing it while audio plays only hides it: the music goes on and an icon in the notification
  area (Open StarCore, Play or Pause, Next, Previous, Servers, Quit) stays until Quit. Closing it
  when nothing plays quits the app.
- One instance: starting the app again shows the running one.
- Each window opens at its size where the work area of the display the pointer is on holds it,
  and never larger than that area: the app window 1280x820, no smaller than 380x360, so a
  maximised window fits a 1280x400 display (`windowSize` in `src/core/window-policy.js`).
  Mission Control fits what it keeps (its "short windows" rules, under 560 pixels high).

## Electron's settings

Every window has context isolation and the renderer sandbox on, Node integration off, no
`webview`, web security on, spell checking off (its dictionaries come from a third party). No
client certificate is ever offered on its own. The app listens on no port: the shell drops
Chromium's remote debugging switches (`--remote-debugging-port`, `--remote-debugging-pipe`),
which no fuse closes and which would let any account of the machine drive the page through the
loopback address. It drops the switches that would make Chromium accept a certificate it cannot
verify (`--ignore-certificate-errors`, `--ignore-certificate-errors-spki-list`) the same way.
In an installed app the fuses are closed (`desktop/electron-builder.yml`): no running as plain
Node, no Node options or inspector, only the app's own archive, checked; developer tools open
only when it is started with `--devtools`. The installer packs nothing that asks for
elevation.

## Known limits

- Windows only. The installer is not signed: Windows warns before installing it.
- The builder's own dependencies carry advisories (`npm audit` in `desktop/`): `tar` before 8
  and `minimatch`, which electron-builder 26 pins below their fixed versions. They run only on
  the machine that builds, where `tar` unpacks the builder's own tools, downloaded from its
  releases and checked against their sums; nothing of theirs ships in the app.
- Uploads do not use the system's proxy (they go through Node's `http`/`https`, which streams
  them with their length); every other request does.
- Only an upload sent with `XMLHttpRequest` from a file on disk is streamed by the engine below
  in pieces, as Mission Control's upload helper does; a body built in the page's memory reaches
  the shell whole.
- A session opened by first setup carries no device name (the Engine's setup route takes none).
- A document of the server that is sandboxed (an HTML file of a Satellite, opened in its own
  window) shows without the images it takes from `/api/`, as in a browser: they are not the
  app's own requests.
- Removing a server forgets its session in the app; the server keeps it until it expires or is
  revoked in its own list of sessions.
- The page has no Content-Security-Policy of its own (the Engine sends none for Mission Control).
- `safeStorage`'s synchronous calls the shell uses are deprecated in Electron 45 in favour of
  asynchronous ones.

## Security review

Done (2026-12-03): what was tried, what was found and fixed, what is accepted and what is still
open are in the design's "Security review" (`docs/project/desktop-design.md`).

## Measurements

The throwaway spike of the design measured the base (Electron 45.6, Windows 11, a 240 Hz
display): see the design's "What the spike measured". Building the app measured, on the
development build against an isolated Engine:

| What | Result |
| --- | --- |
| An upload of 2,147,607,105 bytes through Mission Control's upload helper | checksum equal on the server; main process at most 275 MB; 104 progress reports, the last the whole size |
| Music with the window closed (stand-in, 5 s) | the audio advanced 5 s in 5 s; a 100 ms timer kept its pace |
| Music with the window closed (isolated Engine, three tones of 35 s) | two track changes, the icon followed each; Pause, Play, Next, Previous from its menu |
| Listening sockets of the running app | none (TCP or UDP), over its four processes |

The installer (2026-12-03, electron-builder 26.18.0, Electron 45.6.1): 116 MB, installed for the
signed-in user without elevation; the archive holds the shell's `src/`, `assets/` and
`package.json`, and the 62 files of Mission Control (its tests left out) lie beside it.
`tests/e2e/installed.mjs` against the installed app: every check ok, the three controls
included; the fuses read back from the installed executable as configured. By hand, on copies
of the installed folder: an archive with one changed byte in its
header stops at start ("Integrity check failed for asar archive"); an `app` folder in place of
the archive does not run (exit 1, its code never ran). Uninstalling removes the app, its
shortcuts and its entry in the system's list.

Frame pacing, `tests/e2e/frames.mjs`, the app on the 240 Hz display (2026-12-03, isolated Engine,
routes between two Satellites' interfaces, the second scrolled):

| Scenario | Frames | Rate (Hz) | Median (ms) | 95th percentile (ms) | Over twice the median |
| --- | --- | --- | --- | --- | --- |
| route changes (20, 700 ms apart) | 3337 | 238 | 4.2 | 4.3 | 5 |
| ten-second scroll | 2394 | 238 | 4.2 | 4.3 | 1 |

The same in Edge is still to measure: its window must be in front of the others while it runs
(`node tests/e2e/frames.mjs --edge`), which an unattended run cannot arrange. The viewer
scenario needs photos on the server and is still to measure too.

Short screens, `tests/e2e/fit.mjs` (2026-12-03, isolated Engine with generated music and
photos, music playing): the window, then 27 states (the sign-in form, every page of the sidebar
with its tabs and first item, a photo's viewer, a Satellite's settings, the accent picker, the
full-screen player).
Before the "short windows" rules, at 1280x360: 121 problems (the window would not go under
441 pixels of content, the sign-in button and four of the full-screen player's buttons cut off,
the sidebar's Satellites and a settings dialog's Save button under the player's bar, covers
taller than the page), with a page 174 pixels high. After: every page fits at 1280x400,
1280x360, 1280x320 (a browser under its toolbars) and 1280x800, with a page 226 pixels high at
1280x360.
