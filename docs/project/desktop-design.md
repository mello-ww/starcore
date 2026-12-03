# Design: the desktop app, Mission Control in a native shell

Status: **approved** by the owner (2026-12-02), **built** (2026-12-03), the installer
included, and **security-reviewed** (2026-12-03, the last section). The plan is `docs/project/desktop-plan.md`; the reference is
`docs/reference/desktop.md`. This is D0, the design and its security model. A new client
folder (`desktop/`), small generic additions to Mission Control, no Engine change, no UI
contract change.

## Intent

StarCore has two clients of the UI contract: Mission Control in a browser and the Android app.
The owner wants a third, a desktop app, and wants it cheap to keep: the contract moves often
(21 changes in 1.2), and every change already lands in two renderers.

A third renderer would triple that cost. The desktop app is therefore **not a renderer**: it is
a native shell that shows Mission Control itself, and adds what a browser tab cannot do. The
first of those additions is the one the owner asked for: music that keeps playing with the
window closed, controlled from the notification area.

The owner's two stated reasons for an app rather than a browser tab: animation that stays
smooth on a high refresh rate display, and room for native features later (offline music,
backup of a folder, protected screens).

## Goals

The first version is **the foundation plus music with the window closed**.

- A Windows app, installed from a file, that opens Mission Control for a StarCore server the
  owner adds by its address. Several servers can be kept, one active at a time, as in the
  Android app.
- Everything Mission Control does in a browser works in the app with the same behaviour:
  every Satellite's shared interface, sign-in and sign-out, media playback and seeking, the
  viewer, downloads, uploads with their progress, opening a file, copy to the clipboard, media
  keys.
- A new StarCore release on the server needs **no new desktop build**: the app shows the
  server's own Mission Control files. A new build is needed only for a new native ability or a
  new Electron.
- Closing the window while audio plays keeps it playing. An icon in the notification area shows
  what plays and offers Open, Play or Pause, Next, Previous, Servers and Quit.
- The session token never reaches page script and is stored encrypted on disk.
- Nothing another program on the computer, or a web page in a browser, can connect to: the app
  opens no port.
- Animation runs at the display's refresh rate. Measured, not assumed (see "What done looks
  like").

## Non-goals (later, each its own piece)

- Offline music (`media.audio-offline`), backup of a folder (`device.media-sync`), protection
  of protected pages from capture (`secure.screen`). Each is a client capability the desktop
  host would claim, with its own design and security review.
- Native transfers: a download queue that survives a restart, drag out of the app, open with
  the system's program.
- Linux and macOS builds. The code is written so they follow (no Windows-only API outside one
  small platform module), but they are not built or tested now.
- Updating itself, starting with the system, a signed installer. The first installer is
  unsigned, and Windows says so when it runs.
- Making Mission Control's own animation code lighter. What the measurements find is recorded
  as follow-up work, which the browser gains from too.
- A `desktop` session kind in the Engine. The app's session is a `web` session that carries a
  device name.

## Anti-goals

- **No third renderer.** No block, format or action of the UI contract is drawn by code in
  `desktop/`. If Mission Control cannot do something, Mission Control learns it, for the browser
  too when a browser can.
- **No general door to the computer.** The page never gets a file path, a file's bytes by path,
  a program to run, or an address to fetch. Every bridge entry is one named ability with fixed
  arguments.
- **No Satellite code with native reach.** A Satellite's own page module never runs in the app.
- **No Satellite named** in `desktop/` or in the additions to Mission Control; the modularity
  guard (`engine/tests/test_client_modularity.py`) covers the new folder.
- **No listening port**, and no system-wide link scheme: `starcore://` exists only inside the
  app's own windows.
- **No Engine or contract change** for this version, and the browser's behaviour does not move.
- No host name, path or address from the owner's machines in code or docs.

## Approaches considered

What the app is:

1. **A shell around Mission Control, with a narrow bridge** (chosen). One renderer to keep,
   native abilities added one at a time as client capabilities.
2. **React Native for Windows**, reusing the Android app's renderer. Its native modules (video,
   maps, the audio service, the keychain) have no Windows counterpart; most of the app would be
   rewritten.
3. **A native third renderer.** The best possible feel, and every contract change paid three
   times.

Within approach 1, where the page comes from:

- An installed web app (the browser's "install this site"): no code, and no native ability at
  all, so no music with the window closed.
- A shell that loads the server's address directly: simple, but the page's origin is the server,
  so the session lives in the page's cookie jar and each server is a different origin to trust
  with the bridge.
- **A shell that serves the page itself and relays the API** (chosen by the owner, "hybrid"):
  one fixed origin, the session held by the shell, Mission Control's files taken from the
  server when it answers and from a copy shipped in the app when it does not.

The base, Electron or Tauri: the owner chose **Electron**. On Windows both show the page with
Chromium (Tauri through WebView2), so memory is about the same; Tauri's gain is the installer's
size and an engine Windows updates by itself. Electron keeps the native side in JavaScript,
which the repository already tests with `node --test`, gives the same engine on every system,
and its own scheme can stream, where Tauri's answers in one block and would need a local
server.

How the page reaches the server, measured by a throwaway spike (below):

- **The shell's own scheme, with a relay that streams** (chosen by the owner). Unreachable from
  outside the app, a fixed origin so Mission Control's stored preferences stay. Costs: the page
  must tell the shell an upload's length, and upload progress comes through the bridge.
- A loopback server on `127.0.0.1`. Everything behaves as in a browser with no Mission Control
  change, but it is a port other programs can knock on (guarded by a per-launch key), and it
  needs a fixed port to keep the stored preferences.

### What the spike measured

Electron 45.6 (Chromium 156) on Windows 11, a test page and Mission Control's real files, against
a stand-in server that refuses any request without a session. Thrown away after this document.

| Question | Result |
| --- | --- |
| Animation frames on a 240 Hz display | 238 per second, none late, also while a video plays |
| A 310 MB video through the relay | plays; seeks to the start, middle and end in under 110 ms |
| A 1 GB download through the relay | streamed, first bytes after 5 ms |
| A 2 GB upload, scheme, `net.fetch` with the body | the whole body held in memory (about 2.7 GB for a 600 MB file); the app crashes at 2 GB |
| A 2 GB upload, scheme, Node's `http` as the relay | streamed (about 175 MB in the main process throughout), checksum equal; the page's upload progress events never fire; the relay is not told the length |
| A 2 GB upload, loopback server | streamed, checksum equal, 76 progress events |
| Audio with the window hidden | keeps playing; timers drop to about one a second unless `backgroundThrottling` is off, then run normally |
| Mission Control's files from `starcore://app` | all load unchanged, no console error; `document.cookie` is unusable there (Mission Control never uses it) |

Not covered: sign-in against a real Engine, Mission Control's real pages under the frame
counter, the installer.

## Decided

### The pieces

- `desktop/` at the repository's root holds the app: the main process, two preload scripts,
  the shell's own pages, its tests. Its only runtime dependency is Electron; the main process
  uses Node's built-ins.
- **The shell** is the main process: windows, the list of servers, sessions, the notification
  area icon, and the policy below.
- **The relay** is the handler of the `starcore` scheme. The page's address is always
  `starcore://app/`, a standard, secure scheme that supports `fetch` and streams. The shell's
  own pages live at `starcore://shell/`, a different origin, served from the app's files only.
- **The bridge** is the object the app's preload script gives the page, `window.starcoreHost`.
  Mission Control reads it through one new shared module and behaves exactly as today when it
  is absent.

### Where Mission Control's files come from

- When a window loads, the shell asks the active server for the page. If it answers, every
  static file of that load comes from the server, revalidated by ETag as a browser does, so the
  app always runs the Mission Control that belongs to that Engine.
- If it does not answer, every static file of that load comes from the copy shipped in the app,
  which shows Mission Control's own "cannot reach" state. When the server answers again the
  shell reloads the window from the server.
- The two sources never mix within one load.
- The server's script therefore runs with the bridge. That is accepted: it is the server the
  owner added and signs in to, and the bridge is built for a hostile page (below).

### The relay

- A path under `/api/` is forwarded to the active server and nowhere else; any other path is a
  static file, `GET` and `HEAD` only.
- The session: the relay takes the `starcore_session` cookie out of the server's `Set-Cookie`,
  keeps the token, removes the header, and from then on sends `Authorization: Bearer`. It
  forgets the token at sign-out. Mission Control's sign-in form is used as it is; the page
  never holds the token, as in a browser. A 401 changes nothing in the relay: Mission Control
  shows its sign-in, and the next sign-in replaces the token.
- The shell adds a device name to the sign-in request, so the session can be recognised in the
  Engine's list of sessions.
- Going out, the relay drops `Cookie`, `Origin`, `Referer`, any `Authorization` the page set
  and the shell's own headers. Coming back, it drops `Set-Cookie`.
- Requests without a body go through the browser engine's network stack (`net.request`), so
  the system's proxy and certificates apply, and are streamed. Electron's `fetch` was the first
  choice; it cannot hand a redirect back to the shell, which must judge each one.
- **A request with a body is never handed to `net.fetch`** (the spike's crash). It is streamed
  by a path that sends a `Content-Length`, which the Engine requires. The page declares the
  length in a header only the shell reads; a body with no declared length is read up to a small
  limit to learn it, and refused beyond.
- Upload progress: the relay counts what it has sent for a request that carries a transfer id
  and tells the page through the bridge, since the page's own progress events do not fire on
  this scheme.
- A response under `/api/` is never given to the page as a script or a stylesheet. This is what
  keeps a Satellite's own page module out of the app, whatever Mission Control asks for. Two
  measures, since the first alone proved not enough: code comes back as plain text, and the
  partition refuses a request under `/api/` whose use is a script, a worker or a style sheet.
- A document under `/api/` of a type that can run script (HTML, SVG, XML) always gets
  `Content-Security-Policy: sandbox` from the relay, whether or not its route sent it.
- A redirect to another origin is not followed. A certificate error is an error, with no way
  round it: not a switch at start, not the environment. A plain `http://` server is allowed,
  as in the Android app.
- The relay answers only the app's own documents. The session goes with every request it
  forwards, so a request made by anything else inside the window (a page of another site in a
  frame, a sandboxed document of the server) never leaves the app, as a browser would not send
  the session cookie with it. Added by the security review.
- When the page abandons a request, the relay abandons the server's. The scheme's handler is
  never told; the partition's request events are, and the shell marks each request with a
  number of its own to know which one they mean.
- A redirect of a request that carries a body is an error: a body is sent once.

### What building the shell found (D1)

Measured on Electron 45.6 while building the first milestone; each changed how a rule above is
kept, none changed a rule.

| Found | Consequence |
| --- | --- |
| Electron's `fetch` rejects `redirect: "manual"` | requests without a body use `net.request`, which reports each redirect |
| On this scheme a classic `<script src="/api/x.js">` runs even when served as `text/plain` with `nosniff` (off `http`, the engine trusts the `.js` ending); a module import is refused | requests under `/api/` are also filtered by resource type |
| The handler's `request.signal` never aborts, and cancelling an answer's body does not end the request below | abandonment comes from the partition's request events |
| A body made in the page's memory, and any body sent with `fetch`, reaches the shell as one block held in memory; only `XMLHttpRequest.send(file)` arrives in pieces | uploads go through Mission Control's upload helper (it uses `XMLHttpRequest`); the shell writes any body out in pieces of 256 KB |
| An empty file's body cannot be read at all | a declared length of zero sends an empty body |
| The Engine's first-setup route takes no device name | only a session opened by sign-in shows as "Desktop app" |

### The bridge

Three entries in this version, each checked in the main process (sender is the app's main frame
at `starcore://app/`, arguments match a fixed shape, strings are capped and shown as text):

- **About the host**: its kind (`desktop`), platform and version. Read-only.
- **Playback**: the page reports what plays (state, title, artist); the shell sends back the
  commands of the notification area icon (toggle, next, previous).
- **Transfers**: the page subscribes to the progress of an upload it started, by its id.

Two more, for the shell's own interface: **show the servers page**, and **open the active
server in the system's browser** at one of Mission Control's routes (the notice's button below;
the page gives a route, never an address).

Mission Control's additions, all generic and inert in a browser:

- one module that finds the host object and exposes it;
- the upload helper declares its length and transfer id and takes its progress from the host;
- the audio host reports playback and obeys the icon's commands;
- a Satellite that has only its own page shows a notice in the app, with a button that opens
  the server in the system's browser;
- a control in the top bar's shared slot that shows the servers page.

The desktop host claims exactly the browser's client capabilities in this version.

### Servers and sessions

- A server is an origin (`http` or `https`, no path, no credentials in it) and a name. Each
  gets an id made by the app, not derived from its address.
- Each server has its own storage partition, so preferences, caches and anything a server's
  page stores never meet another server's. The scheme's handler is registered on each
  partition's session; Electron does not carry it over from the default one.
- Tokens are encrypted with the system's facility (`safeStorage`: DPAPI on Windows). Where no
  such facility is available, the token is kept in memory only and the owner signs in at each
  start.
- The servers page is the shell's own, with its own preload script and nothing of Mission
  Control's. It is also what opens when no server exists yet.

### Windows, links and files

- The app window only ever shows `starcore://app/` (Mission Control routes by hash). Any other
  navigation of its main frame is refused. This also keeps a document under `/api/` from ever
  being the document the bridge is given to.
- A link to another site opens in the system's browser, `http` and `https` only.
- "Open" on a file (a new tab in a browser) opens a second window of the same partition
  **without any preload script**: no bridge, no handle on the app window, navigation locked to
  that address.
- A download asks where to save in the system's dialog. The page never names a path. Where the
  page itself asks for the dialog (Mission Control's download queue, which follows the
  download and can stop it), it may write the file the dialog made and nothing else: not a
  file picked to be opened, not a folder, not a place the system protects.
- What a page can pile up without the person has a limit: file windows open at a time,
  downloads waiting for their place.
- A reload keeps a window to its address as a navigation does.
- Web permissions are refused by default; the short list Mission Control needs today (writing
  to the clipboard, and whatever else the builder finds it uses) is allowed and written down in
  the reference document.
- One instance: starting the app again shows the running one.

### Music with the window closed

- Background throttling is off for the app window, so the audio host's timers keep their pace
  while it is hidden.
- Closing the window hides it when audio is playing, and quits the app when nothing plays. Once
  hidden, the app stays in the notification area until the owner opens it or chooses Quit, so a
  paused track can be resumed.
- The icon's tooltip shows the title and artist. Media keys and the system's media controls
  come from Mission Control's existing Media Session.

### Electron's settings

- Context isolation and the renderer sandbox on, Node integration off, no `webview` tag, no
  remote module, web security on, for every window; a guard on `web-contents-created` refuses
  any window created otherwise.
- Packaged builds turn off the fuses that let the executable run as plain Node or take Node
  options, and check the archive's integrity.
- Each StarCore release that ships the app takes the current stable Electron; the pre-release
  audit checks it, as it checks the Android app's dependencies.

### The security model, in one place

| Who could attack | What they could try | What stops it |
| --- | --- | --- |
| A server that is hostile or taken over | use the bridge, steal the token, leave the app's origin | the bridge has no path, program or address in it; the token never enters the page; navigation is locked |
| An add-on Satellite | run its page module or an HTML file with the bridge | no script or stylesheet from `/api/`; active documents sandboxed; second windows have no preload |
| A document inside the window that is not the app's (a framed page of another site, a sandboxed file) | use the owner's session through the relay | the app's address answers the app's own documents only |
| Another program or user on the computer | call the relay, read the token | no port; the token is encrypted for the signed-in user. A program running as that same user is not defended against, as with a browser |
| A web page in a browser | reach the app | no port, no system-wide scheme |
| The network | read or change traffic | TLS checked on every path the relay uses when the server has it; no bypass, by switch or by environment |
| A dependency | run in the main process | Electron is the only runtime dependency |

A security review of the finished version closes the work, as for every piece that touched
sessions.

## What done looks like

- Against an isolated Engine with a test account: sign in, every shipped Satellite's interface
  opens, a video seeks, a download saves, a file opens in its second window, sign out.
- A 2 GB upload completes with the main process's memory flat, the right checksum on the
  server, and a progress bar that moves.
- Music keeps playing for ten minutes with the window closed, track changes included, and the
  icon's four commands work.
- A test Satellite with a page module of its own shows the notice, and its module is not run.
- On a 240 Hz display, frame times are recorded during Mission Control's shared transitions
  and a long scroll, in the app and in Edge: the app is no worse than Edge, and what both drop
  is written down as follow-up work.
- `node --test` covers the relay's rules (headers, the token, the two refusals), the checks on
  bridge messages and the window policy, as plain functions without Electron. The modularity
  guard covers `desktop/`.

## Left to the builder

- The layout inside `desktop/`, the packager, the installer's details, the app's icon files
  (the existing mark).
- How the relay streams a body (`net.request`, Node's `http` and `https`, or another), as long
  as the 2 GB test holds and the system's certificates are honoured.
- Whether static files rely on the session's HTTP cache or a small cache of the shell's own,
  and how long the shell waits for the server before it falls back to the shipped copy.
- The names of the two headers, the bridge's method names, the small-body limit, how often
  progress is sent.
- The device name's wording, the servers page's layout in Mission Control's visual identity,
  the notice's wording, the icon menu's order.
- What the second window does with a type it cannot show (offer to save it).
- Whether developer tools open in a packaged build (off unless started with a flag).

## Milestones

1. **D1, the shell**: scheme and relay, servers and sessions, window policy, the servers page.
   Ends with Mission Control usable in the app from a development run; uploads over the
   small-body limit wait for D2.
2. **D2, the host in Mission Control**: the shared module, upload length and progress, the
   own-page notice, the servers control.
3. **D3, music with the window closed**: throttling, the icon, playback reports and commands.
4. **D4, shipping**: the installer, the checks and the guard, the frame measurements, the docs,
   then the security review.

## Docs

- `docs/reference/desktop.md` (new): the relay's rules, the bridge's entries, the permissions
  allowed, how to run and build.
- `docs/concepts/architecture.md`, `docs/project/roadmap.md`, `docs/project/remaining-work.md`,
  `docs/project/releasing.md`, `CHANGELOG.md`: the third client, and the installer's place in a
  release.
- `docs/reference/ui-contract.md`: one line saying the desktop app is the web renderer in a
  host, with the web's client capabilities.
- `CLAUDE.md` and `AGENTS.md`: the new folder, its checks, and "no Satellite code with native
  reach" among the architectural rules.

## Security review (2026-12-03)

The review the plan asks for, made on Fable 5.2 once the app and its installer were built. A
first pass at the end of the build (Opus 5.5) had tried the plan's list of attacks and fixed
three things; this review took that pass as a list of what to try again, not as a result, and
went through the security table above one row at a time: reading the code, then attacking the
running app from the page of a hostile stand-in server, from a page of another origin framed
in it, and from outside the installed app.

Where each check lives: the rules' tests (`desktop/tests/*.test.mjs`), the end-to-end run
(`desktop/tests/e2e/run.mjs`, checks 3, 6, 12 to 14 and 18d, 18e), the system's file dialogs
answered for real (`desktop/tests/e2e/save.mjs`), and the installed app from outside
(`desktop/tests/e2e/installed.mjs`). Every fix below has a check that failed before it.

### What was tried

| Attack | Outcome |
| --- | --- |
| Reach the bridge from a document under `/api/`: in a file window, in an iframe of the page, in the app window itself | No bridge in a file window or a frame; a document under `/api/` that could run script is sandboxed (no script, no origin of its own). **Found**: the page can give itself another address without navigating (`history.pushState`), and the shell's own reload (F5, or the reload when a server returns) then loaded that address in the app window. No bridge is given there, but the window had left the app page. **Fixed** (5 below). |
| Run script or style from `/api/`: a module, a classic script, a worker, a shared worker, an audio and a paint worklet, `importScripts` inside a worker, `object` and `embed`, a service worker, every script type | Refused by what the address is asked for, before the request leaves; a service worker cannot be registered on the app's address at all; code types come back as plain text anyway. |
| Make a document under `/api/` run script by its type: a list of types, a type given twice, a multipart stream, no type, SVG | Sandboxed, however the type is written (the first pass's fix holds). |
| Make the relay talk to another origin: a redirect elsewhere, a `//host` path, an absolute URL as the path, a `Host` header, another host on the scheme | Never. **Found** (no way to use it against the Engine, which reads a path as written): a path that is only under `/api/` once decoded or with its case folded (`/%61pi/...`, `/API/...`) was taken for a static file and sent on as it was. **Fixed** (6 below). |
| Use the session from a document that is not the app's: a page of another origin framed in the app page (`fetch`, an image, a form sent to `starcore://app/api/...`), a sandboxed document of the server (its images, its frames) | **Found**: the relay put the session on every request made in a server's partition, whoever made it, and the server could not tell (the relay drops `Origin`). In a browser the session cookie (`SameSite=Lax`) goes with none of these. **Fixed** (1 below). |
| Read the token: response headers, `document.cookie`, error text, progress events, `tokens.json`, another server's requests | Not found anywhere a page reads; on disk it is encrypted with DPAPI; a server never sees another server's. |
| Leave `starcore://app/`: a navigation to a file, to another site, to the servers page, to another scheme (from the page and from a frame), a redirect of the page | Refused; a scheme of another program is refused as a permission (`openExternal`) and nothing starts. |
| Malformed bridge messages and floods: wrong types, 100,000-character strings, 3,000 playback reports, 50 asks for the servers page, 20 links at once, 30 file windows at once, bursts of downloads | Messages dropped or cleaned, links and asks held to one per interval (the first pass's fixes hold). **Found**: every `window.open` on a file made a window (30 for 30), and every burst of downloads opened up to ten of the system's save dialogs, again and again. **Fixed** (4 below). |
| Get past a certificate error: a server whose certificate the system does not know, the app started with `--ignore-certificate-errors`, `NODE_TLS_REJECT_UNAUTHORIZED=0` in the environment | **Found**: both worked. With the switch, the page loaded from that server; with the variable, every request that carries a body (sign-in, with the password; uploads, with the session) went to it. **Fixed** (2 below). |
| The system's file dialogs, end to end: the save dialog and what the page can do with its file afterwards, a file picked to be opened, a folder picked, a place the system protects | **Found**: writing the file the person had just chosen was refused (the permission added during the build was never asked the way it expected), so a download through Mission Control's queue failed and left an empty file; and a place the engine below protects left the page's dialog open for ever. **Fixed** (3 below). Reading a picked file or folder this way, writing into a folder, renaming the saved file: refused. |
| Every other permission a page can ask for: reading the clipboard, notifications, location, camera and microphone, the screen, USB, HID, serial, Bluetooth, MIDI, the keyboard lock, idle detection, the list of screens, persistent storage, local fonts | Refused, each one. |
| Leave a request running on the server: a fetch, an upload, a media element, a file window closed while its document still arrives, a download the person cancels | Each ends on the server when it ends in the app. |
| The installed app: its fuses read from the executable, its archive listed, its sockets counted, started with `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect`, `--remote-debugging-port`, `--ignore-certificate-errors` | Fuses as configured; the archive holds the shell's `src/`, `assets/` and `package.json` and nothing else; no socket; none of the five obeyed. **Found**: the installer shipped the builder's elevation helper, which the app never uses. **Fixed** (7 below). |

### What was found and fixed

1. **The session went with any document's request.** The app's address now answers only the
   app's own documents: the shell's filter refuses a request whose origin, as the engine below
   reports it, is not the app page's, before it leaves the app. A request with no one behind
   it is the shell's own (a window it loads or reloads) and may only read. One path does not
   pass the filter at all (a download asked for by a document of the app's origin): a request
   the filter never judged may only read too, and a mark the shell did not give out counts as
   none. Tests: relay-rules "the app's address answers the app's own documents and the shell,
   no one else", "a request the shell's filter never saw can only read"; end-to-end check 13a.
2. **Two ways round a certificate error.** The shell drops `--ignore-certificate-errors` and
   `--ignore-certificate-errors-spki-list` before Chromium reads them, and the path that sends
   bodies asks for verification outright, so the environment cannot switch it off. Tests:
   end-to-end check 18e (an `https` stand-in with a certificate made on the spot, the switch
   and the variable both set); the installed app's check, with its control on the development
   Electron.
3. **The save dialog.** The engine below asks about a file by the page's origin, with no
   window, for each use. The rule is now: the app's origin may write a file, not a folder,
   that was empty when first asked about. That is what the save dialog leaves (it makes the
   file, or empties the one the person agreed to replace), and it is what tells its file from
   a file picked to be opened or a handle kept from an earlier run: the page never writes over
   anything. A file let through stays writable while the app runs. A protected place is
   answered by the shell ("StarCore cannot save here.", choose another place or cancel).
   Tests: window-policy "the app page may write the file the save dialog just made, and
   nothing else on the disk"; `save.mjs`, seven checks, the last one Mission Control's own
   download queue.
4. **Windows and dialogs without end.** At most eight file windows are open at a time, and at
   most three downloads wait for their place at a time; beyond that a request does nothing.
   Tests: window-policy "what a page can pile up has a limit"; end-to-end check 18d.
5. **A reload could leave the app page.** A reload now goes through the same rule as a
   navigation: a window whose address is no longer its own is loaded at its own address.
   Tests: window-policy "a reload keeps a window to its one address"; end-to-end check 12a.
6. **A path in disguise.** A path that is not under `/api/` as written but would be once
   decoded or case-folded is refused (404) instead of being sent as a static file. Test:
   relay-rules "a path that only another reading would put under /api/ is refused".
7. **The elevation helper** is no longer packed in the installer (`packElevateHelper: false`).

### What holds

- No listening socket in any of the app's processes, no protocol registered with the system,
  one instance, and a second start passes nothing on.
- Every window sandboxed with context isolation, no Node, no `webview`; a window the shell did
  not open is closed; the app window and the servers window keep to their one address, a file
  window never navigates and opens nothing.
- The bridge: three entries and two asks, no path, program or address in any; every message
  checked in the main process against its sender (the app page itself, top of an app window)
  and its shape. The servers page's four calls are checked the same way, and its own page
  loads nothing but the app's files.
- The relay: one server per partition, the session never in a header, a body, an error or an
  event the page reads; redirects followed on the server only, never with a body; bodies sent
  with their length and cut at it; nothing under `/api/` as script or style; active documents
  sandboxed.
- The store: the list of servers checked again on every read (an id that could not name a
  partition, an address that is no origin are left out); tokens only ever written encrypted.
- The shipped copy: a path is decoded once and cannot step out of its folder; the two sources
  of a load never mix.
- The installed app: fuses closed, archive checked, nothing beside the shell in it.

### Accepted, and why

- A program running as the same Windows user can read the token (DPAPI protects it from other
  users and from a copied disk, not from that user's programs), start the app with
  `--devtools` or with another of Chromium's switches (turning off its sandbox, say), set its
  environment, or change its files, the shipped copy of Mission Control included: the same as
  a browser's profile. Only two kinds of switch are dropped: the debugging port, which reaches
  other accounts, and the certificate ones, which break a rule this design gives its word on.
- The server's own Mission Control runs with the bridge: it is the server the owner added and
  signs in to, and the bridge is built for a hostile page.
- A Satellite route that echoes the request's `Authorization` header back would show the token
  to the page, as one that echoed the `Cookie` header would in a browser. The Engine has none.
- The page can have the system's browser opened at an address of its choosing once a second,
  and the servers page shown once a second, also while its window is hidden: the same server
  could send a browser anywhere, and Quit ends it.
- A document of the server that is sandboxed (an HTML file opened from a Satellite) shows
  without the images and frames it takes from `/api/`: they are no longer the app's own
  requests. A browser shows the same, since the session cookie does not go with them.
- A frame can still ask for a file of the server in a window of its own (`window.open`): the
  shell loads it, with the session, as a browser sends the cookie with a link opened in a new
  tab. The frame gets no handle on that window and cannot read it.
- The file the save dialog made can be written again by the page while the app runs, and a
  file picked to be opened can be written if it was empty. Nothing is lost either way.
- The path that sends bodies trusts Node's own list of authorities plus the system's store,
  not the browser engine's list: an authority one of the two has dropped and the other has
  not would be judged differently by each. It also does not use the system's proxy.
- Removing a server forgets its session in the app; the server keeps it until it expires or
  is revoked in the server's own list of sessions.
- The page has no Content-Security-Policy of its own (the Engine sends none for Mission
  Control), and the installer is not signed: until it is, Windows warns at install.

### Not checked, and what is open

- An `https` server whose certificate comes from an authority in the system's store, end to
  end: it needs a test certificate put in the user's store, which is the owner's to allow.
  Checked instead: a certificate no store knows is refused on both paths, and the path that
  sends bodies does read the system's store (94 authorities found on the review's machine).
- Electron 45.6.1 came out on the day of the review (Chromium 156.0.8078.129, fixes brought
  back from upstream). The app moved to it the same day and every run passed again on it: the
  rules' tests, `npm run e2e`, `save.mjs`, `fit.mjs` at 1280x400, and the installer built,
  installed, checked with `installed.mjs` and uninstalled.
- What only a person can judge stays in `remaining-work.md`, section 12: frame pacing beside
  Edge, ten minutes of music with the window closed, the keyboard's media keys.
