# Design: the desktop app, Mission Control in a native shell

Status: **approved** by the owner (2026-12-02), **built** (2026-12-03), the installer
included; its full security review is still to do. The plan is `docs/project/desktop-plan.md`; the reference is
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
  round it. A plain `http://` server is allowed, as in the Android app.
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
- A download asks where to save in the system's dialog. The page never names a path.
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
| Another program or user on the computer | call the relay, read the token | no port; the token is encrypted for the signed-in user. A program running as that same user is not defended against, as with a browser |
| A web page in a browser | reach the app | no port, no system-wide scheme |
| The network | read or change traffic | TLS checked on every path the relay uses when the server has it; no bypass |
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

## Security review (2026-12-03, first pass)

A first pass, made on Opus 5.5 at the end of the build, against the security table above; the
review the plan asks for (on Fable 5.2, as every security review of this project) is still to
do, and should read this section as a list of what to check again, not as its result. It covers
the development build; the installed app's checks are at the end.

**What was tried**, each from the page of a hostile stand-in server in the end-to-end run
(`desktop/tests/e2e/run.mjs`, checks 3, 6, 12 to 14, 18d) and by reading the code:

| Attack | Outcome |
| --- | --- |
| Reach the bridge from a document under `/api/`: in a file window, in an iframe of the page | No bridge in a file window; a document under `/api/` that could run script is sandboxed, so it has no script and an opaque origin; the iframe cannot reach the page. |
| Run script or style from `/api/`: a module, a classic script, a worker, a style sheet, every script type (`text/jscript`, `text/livescript`, odd case, two `Content-Type` headers) | Refused by resource type before the request leaves; code types come back as plain text anyway. |
| Make a document under `/api/` run script by its type: `text/plain, text/html`, a type given twice, `multipart/x-mixed-replace`, no type, SVG | **Found**: a list of types, or a type given twice (which the engine below joins into one list), or a multipart stream escaped the sandbox, whose check read only the first type. **Fixed**: every type named counts, a list is always sandboxed, and anything with `html`, `xml`, `xsl`, `svg`, `wml` or `multipart` in it is too (relay-rules tests "a type the engine below could read as a document is sandboxed, however it is written", "a Content-Type given twice counts as both"). |
| Make the relay talk to another origin: a redirect elsewhere, a `//host` path, an absolute URL as the path, a `Host` header, another host on the scheme | Redirects followed only on the server; the path is appended to the server's origin and refused if the address parser would rewrite it; `Host` is dropped; any host but `app` is a 404. |
| Read the token: response headers, `document.cookie`, error text, progress events, `tokens.json` | Not found anywhere the page reads; on disk it is encrypted with DPAPI. |
| Leave `starcore://app/`: a navigation to a file, to another site, to the servers page, a redirect of the page | Refused; the page's own requests never see a redirect. |
| Malformed bridge messages: wrong types, 100,000-character strings, routes that are addresses or other schemes | Dropped or cleaned; **found**: a route that was not text was sent as `""`, which opened the server's home in the browser. **Fixed** in the preload: nothing is sent. |
| A flood: 3,000 playback reports, 50 asks for the servers page, 20 links to another site at once | **Found**: each link and each ask acted (a desktop full of browser tabs, a window taking the focus again and again), and every report rebuilt the icon's menu. **Fixed**: a link to another site opens the browser at most once a second per window, the servers page shows at most once a second and the browser button once every two seconds per page, and the icon is only redrawn for a change (bridge-rules tests "an action a page can repeat passes once per interval", "a report that says the same as the last one is the same"; end-to-end check 18d). |
| Open `file:`, `ms-settings:`, `javascript:`, `data:` or `starcore://shell/` through `window.open` or the browser button | Nothing opens. |

**What holds** besides: no listening socket in any of the app's processes; no protocol
registered with the system; every window sandboxed with context isolation, no Node, no
`webview`; a window the shell did not open is closed; permissions refused but the clipboard
write, full screen and writing the one file chosen in the save dialog; certificates checked on
every path with no way round; no client certificate offered on its own; the shell's pages under
a strict Content-Security-Policy.

**Accepted, and why:**

- A program running as the same Windows user can read the token (DPAPI protects it from other
  users and from a copied disk, not from that user's programs), start the app with
  `--devtools`, or change its files: the same as a browser's profile.
- The server's own Mission Control runs with the bridge: it is the server the owner added and
  signs in to, and the bridge is built for a hostile page (no path, program or address, every
  message checked).
- A Satellite route that echoes the request's `Authorization` header back would show the token
  to the page, as one that echoed the `Cookie` header would in a browser. The Engine has none.
- The installer is not signed; until it is, Windows warns at install.
- Uploads do not use the system's proxy.

**The installed app** (2026-12-03, `desktop/tests/e2e/installed.mjs`, each probe first shown to
work on the development Electron): it never runs as plain Node, ignores `NODE_OPTIONS` and
`--inspect`, and listens on no port; by hand, a changed byte in its archive's header stops it at
start, and an `app` folder put in place of the archive does not run. **Found**: started with
`--remote-debugging-port`, it opened Chromium's debugging port on the loopback address, which
no fuse closes and which drives every page of the app, bridge included, for any account of the
machine that connects. **Fixed**: the shell drops that switch and `--remote-debugging-pipe`
before Chromium reads them (the same script's port check, which failed before the fix).

**Still to check** in the full review: the save dialog's file permission end to end, an `https`
server with a certificate from the system's store, and the shell's requests to the server while
the page is a file window.
