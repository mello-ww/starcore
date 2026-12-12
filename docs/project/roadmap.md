# Roadmap

The roadmap represents the long-term direction of StarCore, and the current state of what is
already built. Items may change as the project evolves.

`[x]` means implemented **and** covered by the automated tests or checked by hand. `[ ]` means
planned. What was implemented but not verified is under "Not verified yet".

## Current state

At 2026-12-02, release 0.2.0, after 0.1.1 (2026-11-29), 0.1.0 (2026-11-27, the first stable
release), the 0.1.0-alpha.1 Alpha and the stable checkpoint `checkpoint-2026-11-02` (the
StarCore design-language redesign). The test runs recorded at
each step until then are in this file's history (`git log -p docs/project/roadmap.md`).

- **UI contract 1.2** (`starcore.ui/1.2`) is complete and released with 0.1.0 (`docs/reference/ui-contract.md`). It added media
  blocks and the shared viewer, `search` and `map`, `play`, `pick`, `own`, `secure`, `download`
  and `share`, offline pages, the actions row, templates and capabilities. Its numbered changes, 1 to 22
  so far, are described there (19 came with 0.1.1, 20 and 21 with 0.2.0, 22 is not released yet).
- **Every Satellite is on its shared interface on both clients** (Status, File Explorer, Photos,
  the Locked Folder, Music): no Satellite has client code of its own, and the modularity guard's
  exception lists are empty (`docs/project/remaining-work.md`). Music plays through the shared audio
  host, with gapless playback on Android; Photos' phone backup, the Locked Folder's
  management and "Open with" / "Show in folder" between Satellites are done.
- **Add-on Satellites** (released with 0.2.0): a Satellite installed from elsewhere
  lives in the data dir's `addons/`, marked as an add-on whose code StarCore has not verified on
  both clients, installed or updated from a `.zip` (dropped there, or sent from the Satellites
  page by the administrator) at the next start, its settings and data apart from its code
  (`docs/satellites/README.md`, "Add-ons"; the design: `docs/project/addons-design.md`).
- **The desktop app** (since 0.2.0, not released yet): Mission Control in a native shell for
  Windows, `desktop/` (`docs/reference/desktop.md`). It holds the session, relays the API,
  streams uploads with their progress, runs no Satellite's own page, and keeps music playing
  with the window closed. Its Windows installer is built (`npm run dist`, not signed).
- **Freeing space on the phone** (since 0.2.0, not released yet; contract change 22): the
  Android app's Free up space screen deletes from the phone the backed-up media the person
  ticks, once the server confirms it holds each one and Android asks; an add-on in its own
  repository provides `media.cleanup` (the rules, a storage summary's history, charts). Checked
  on the emulator against an isolated Engine (`docs/project/remaining-work.md`, section 13).
- 0.2.0 was released after its own pre-release audit (2026-12-02, below), as 0.1.0 was. What is still open is in
  `docs/project/remaining-work.md` and the sections below: verification on a physical phone and on
  Linux.

### Not verified yet

- The Python tests skipped on Windows (5 at `347d7dd` with both extras installed, 51 without
  them, since Pillow's and cryptography's tests skip too: permission denials, symlink cases - among
  them the Locked Folder check that a symlink into the vault stays blocked while locked - and
  FFmpeg video thumbnails): run them on Linux before relying on those behaviours.
- A physical Android phone: biometric unlock and grants, background playback, the
  notification and lock-screen controls, audio focus, Android's handling of a changed
  fingerprint enrollment (unit tests only).
- Real audio output, music and video streaming and uploads over 1 MB through the production
  HTTPS proxy.
- Linux and macOS hosts for Locked Folder encryption; a real power cut, full disk or Windows
  password reset (simulated only).
- iOS, which doesn't exist yet.
- The desktop app (`docs/reference/desktop.md`), checked on the development build and, from
  outside, installed (fuses, ports, loading and falling back), and security-reviewed: frame
  pacing beside Edge, ten minutes of music with the window closed and media keys are still to
  check by hand, and an `https` server with a certificate from the system's store.
- Freeing space on the phone, checked on the emulator only: a physical phone (the real
  library's size, the space Android reports as gained), and the add-on on the Linux service.
- Add-ons, checked on Windows only (tests, an isolated demo on the web and the emulator):
  installing one on the Linux service (the service account's rights on `addons/`, a link at an
  add-on's folder there), "Install add-on" on a physical phone, and an add-on installed from a
  zip running with its services on.

### Implemented

- **Design language**: shared tokens (`mission_control/tokens.css`, mirrored in
  `mobile/src/theme/tokens.ts`), five accent presets that apply live on web and Android,
  one shared switch and one shared Settings gear on both, and a personalised Home
  ("Welcome back, <username>").
- **Mission Control**: every page and dialog on the tokens; every Satellite is drawn by the
  shared renderer (Music with its sidebar layout), with a persistent shared player.
- **Android app**: multiple servers, sign-in, per-server biometric app lock, Home, Satellites,
  Console, Config and Settings tabs, swiping between tabs, and every Satellite on the shared
  renderer.
- **Locked Folder**: its own shared interface on both clients (browse, view, move out, setup,
  recovery, PIN, encryption, location); Photos lists it among its folders. Verified moves to
  and from Photos; private media kept out of Photos' imports,
  sync, albums and caches; optional, server-verified biometric unlock on Android. See
  `docs/satellites/locked_folder.md`.
- **Locked Folder encryption at rest** (opt-in, with the `encryption` extra): AES-256-GCM in
  authenticated 1 MiB segments with per-file keys, a random vault key wrapped by a
  DPAPI-protected (Windows) server key and an optional recovery key, an explicit, resumable
  migration that keeps the originals as a backup until the owner deletes it, PIN records and
  biometric devices bound to the vault, and PIN lockouts that survive restarts.
- **Add-on Satellites**: discovered from `addons/native` and `addons/link` after the
  repository's own, never named like a Satellite already loaded; an `origin` on every
  Satellite; the add-on pill and warning on both clients and in the terminal. Installed from a
  `.zip` at the next start, checked first (no path outside its folder, no links, size limits,
  names already taken refused), the zip kept in `addons/packages/`, updates by a newer zip,
  settings and data in `addons/data/<folder>/` (`satellite.data_path`). Security-reviewed at the
  end of each of its two steps.

### Known limitations

- The Android app has no light theme (web Music has one).
- Locked Folder encryption is server-side: it protects copies of the vault, backups and (on
  Windows) a stolen disk, not a compromised server. On Linux/macOS the server key is a plain
  0600 file, so a disk holding both the vault and StarCore's data directory needs full-disk
  encryption. File sizes and counts stay visible. See "Encryption at rest" in
  `docs/satellites/locked_folder.md` for the full threat model.
- An unencrypted Locked Folder (the default until the owner turns encryption on) has no PIN
  recovery and no protection against someone who can edit StarCore's files.
- An encrypted Locked Folder without a recovery key is lost for good if the server key is
  lost (reinstall, new machine, Windows password reset by an administrator).
- Unlocks are in memory, so a restart locks every session (deliberately).
- Without Pillow on the server, Locked Folder (like Photos) shows originals as thumbnails.
- The Signal Bus is not implemented yet (`engine/starcore/signals.py` is empty).
- Space Mode does not exist yet. Developer Mode is a visibility preference only (see
  docs/satellites/README.md).
- An add-on's code is not verified and runs with the server's rights: the warning says so, and
  nothing sandboxes it (permissions and a process of its own were set aside,
  `docs/project/addons-design.md`). An add-on is removed by hand (its folder, its zip in
  `addons/packages/`, its data folder), and a zip only takes effect at a restart.

### Security review (2026-11-02)

Non-destructive review. The two confirmed weaknesses it found have since been fixed:

- **Unbounded JSON request bodies (fixed).** `_read_json_body()` read the whole
  `Content-Length` into memory, including on `/api/auth/login`, which needs no session. It
  now checks the declared size before reading: 64 KB for the sign-in endpoints, 16 MB for
  everything else, `413` above that, and `400` for an invalid `Content-Length`. File
  uploads are streamed and unaffected.
- **No sign-in throttling (fixed).** `/api/auth/login` had no attempt limit. Now, after 5
  failed sign-ins in a row from one client address, that address gets `429` with
  `Retry-After` for 30 seconds, doubling on each further lockout up to 15 minutes; a
  successful sign-in resets it. The record is in memory only. Behind a reverse proxy all
  clients share the proxy's address, and so share one lockout.

Potential risks, as they stand after the audit below:

- Before the first administrator is created the API is open only to a client on the server
  itself that doesn't come through a proxy; anyone else reaches only the setup screen, which
  asks for the one-time code StarCore prints at startup (guesses are throttled).
- The Android app allows cleartext HTTP for any host (deliberate, for LAN servers), so
  without HTTPS the session token crosses the network in the clear.

### Pre-release audit (2026-12-02)

Before 0.2.0: the home screen widgets' security review, the dependencies, and
what changed on the server since 0.1.1 that no review had read.

- **Home screen widgets (four defects fixed).** A widgets file, or a `ui.json`, with a list or
  an object where a name is expected no longer stops the Engine from starting; comparing a
  request with a declared source no longer takes a time that grows with a power of its length;
  a binding in a declared route no longer stands for the Core's own segments; and a server
  removed from the app is forgotten by the widget. What holds and what is accepted is in
  `docs/project/android-widgets-design.md`, "Security review".
- **Python: nothing.** OSV lists no advisory against the locked `pillow` 13.0.0,
  `cryptography` 50.0.2, `cffi` 2.1.1 or `pycparser` 3.12.
- **npm (Android project): 25 advisories, 22 after `npm audit fix`.** Three had appeared since
  the last audit, in build tooling only, and are updated in the lock: `cross-spawn` (the one
  rated critical: commands built for Windows batch files), `ws` (Metro's development server)
  and `terser`. The 22 left are those of the last audit, unchanged: the React Native CLI,
  Metro's `image-size`, `fast-xml-parser`, the TypeScript ESLint packages, and React
  Navigation 6's `query-string`/`decode-uri-component`, which nothing outside the app reaches
  (no deep link). `patch-package`, added since, runs at install on the project's own patch.
- **Guava in the app (updated).** Guava 33.0.0 has an advisory rated high (reading a
  serialized `CompactHashMap` allocates what the stream says); the app reads no serialized
  Java objects, so nothing reached it, and it now builds with 33.7.2, which has the fix.
  `org.json` 20240303, used by the JVM tests only and never in the APK, has one on huge
  numbers in a body: the tests read the project's own fixtures.
- **Since 0.1.1, on the server:** the page before and the timeline (change 20) only add a
  third form of the cursor a signed-in session sends back, read as the others are; a photo's
  `folder` is now its `origin` only when that is an absolute path, and its physical album is
  an id. No new route outside the reviews already written: the lighter video versions
  (`docs/project/video-versions-design.md`), add-ons (`docs/project/addons-design.md`) and
  the widgets. The web's new code (the date bar, the versions' pill, Install add-on) writes
  what the server sends as text, never as markup.
- **Accepted, unchanged:** as on 2026-11-27, plus the widgets' three noted limits.

### Pre-release audit (2026-11-27)

Dependencies, the risks accepted so far, and the server-side changes made since the last
review ("Opens with", O5).

- **Pillow (fixed).** The lock pinned Pillow 12.3.0, which the Linux server and the Docker
  image install as it is (`uv sync --frozen`); `pip-audit` lists 42 advisories against it,
  all fixed in 13.0.0. Pillow parses every picture the library takes in, including what a
  phone's backup credential uploads, so this was the audit's one finding on the server. The
  lock now pins 13.0.0, with no known advisory; `cryptography` 50.0.2 has none. The server
  takes it at its next `install.sh --update`.
- **The session cookie behind an HTTPS proxy (fixed).** The Engine marked it `Secure` only
  when it served HTTPS itself; behind a proxy that was left to the proxy's configuration
  (the shipped nginx file appends it). The Engine now also marks it when a proxy on the same
  machine says it took the request over HTTPS (`X-Forwarded-Proto`, believed only from
  loopback, like the other forwarding headers). This closes the last open part of the
  Locked Folder audit's A4.
- **npm (Android project): 26 advisories, 22 after `npm audit fix`.** The two critical ones
  (`shell-quote`, `handlebars`) and `joi` and `brace-expansion` are updated in the lock. All
  of these, and what is left of the React Native CLI, Metro (`image-size`),
  `fast-xml-parser` and the TypeScript ESLint packages, are build and test tooling: they run
  on the machine that builds the APK, on the project's own files, and are not in the app.
  The only flagged code in the app is still React Navigation 6's
  `query-string`/`decode-uri-component` (a denial of service on a crafted link): the app
  registers no deep link and passes no `linking` configuration, so nothing outside the app
  reaches it. Clearing these needs React Navigation 7 and a newer React Native, both major
  upgrades left for after the release.
- **Since the last review:** a list row's `selected`, `locate` from the player and the
  viewer's details, File Explorer's `select` and Photos' `origin` add no route and no
  authority: `select` is only compared with the names of the page, and `origin` is a folder
  path shown to the signed-in owner, as a physical album's already was. The Docker image
  runs as its own user, and a request through its published port is not "this machine", so
  a fresh container asks for the setup code. It copies `uv` from an unpinned `latest` tag:
  pin it if the image is ever published.
- **Accepted, unchanged:** cleartext HTTP in the app for LAN servers (the screens say so);
  an unencrypted Locked Folder against someone who can edit StarCore's files; device
  credentials that never expire, revoked from the sessions list.

Found and fixed while moving the Locked Folder into Photos (each covered by
`engine/tests/test_locked_folder_security.py`):

- Anyone signed in could repoint or delink the Locked Folder without the PIN, then read the
  old vault through File Explorer - and reset a PIN lockout the same way. These settings now
  need the vault unlocked.
- Signing in again for a fresh session reset the per-session PIN limit. An account-wide
  limit now backs it up, and parallel guesses can no longer exceed either.
- A damaged `pin.json` read as "no PIN", letting anyone set a new one. It now keeps the
  vault locked.
- Right after a restart, File Explorer's guard let the vault through until something else
  had touched the Locked Folder. It now creates the runtime itself.
- Renaming or deleting a folder *containing* the vault was not guarded.
- Photos could import the vault (or a folder containing it) into the public library, and a
  photo moved into the vault could come back through phone sync.

Found and fixed while adding encryption (covered by
`engine/tests/test_locked_folder_encryption.py`):

- The account-wide PIN limit was in memory, so a restart reset it. It is now persisted and
  written before each PIN check; damaged or unsaveable counters lock rather than open.
- Deleting or replacing `pin.json` let anyone signed in set a new PIN. For an encrypted vault,
  the PIN record and device list are now bound to the vault key and fail closed. (An
  unencrypted vault still can't defend against someone who can edit StarCore's files.)
- On Windows, a source file left open by an interrupted encryption blocked moving the
  original afterwards; the source is now always closed.

Checked and fine: PBKDF2-SHA256 (260,000 iterations, per-secret salt) and constant-time
comparison for the password and Locked Folder PIN; `HttpOnly; SameSite=Lax` session cookies
(`Secure` over HTTPS); path traversal refused for Mission Control and satellite assets;
Locked Folder unlocks kept in memory only; Android tokens in the Keychain with app backup
disabled; no shell commands built from user input; the engine has no required third-party
Python dependencies (`cryptography` is an optional extra, for Locked Folder encryption).

## Engine

- [x] Bootstrap
- [x] Configuration (TOML, defaults merged on upgrade, edits from Mission Control)
- [x] API (sessions, satellites, commands, configuration, restart and shutdown)
- [x] Authentication (single administrator, sessions per device, revocation)
- [x] HTTPS with a provided certificate
- [ ] Storage (satellites keep their own SQLite and JSON stores today)
- [ ] Signal Bus
- [x] UI contract 1.0: validated `ui.json`, revisions and ETags, the capability catalog, metadata-only rediscovery (`docs/reference/ui-contract.md`)
- [x] UI contract 1.1: `chart`, `table`, `choice`, `status`, `code`, the `dashboard` template, page state and sources, Home widgets, dates in formats
- [x] UI contract 1.2 (released with 0.1.0): media blocks and the shared viewer, `search` and `map`, `play`, `pick`, `own`, `secure`, `download` and `share`, offline pages, `preview`
- [x] UI contract next: templates, discovered sections
- [x] Retire every Satellite-specific interface (`docs/project/remaining-work.md`)
- [x] Add-on Satellites: a folder of their own, installed and updated from a zip, settings and data apart
- [ ] Add-ons: permissions declared and granted, then a process of their own
- [ ] Add-ons: removal from the Satellites page

## Mission Control

- [x] Dashboard (Home)
- [x] Authentication
- [x] StarCore design language and accent presets
- [x] Satellite pages, configuration dialogs and lifecycle controls
- [x] Developer Mode
- [x] Shared renderer for UI contract documents, Rediscover button, folder picker through `files.browse`
- [ ] Space Mode

## Android app

- [x] Multiple servers, sign-in and per-server biometric app lock
- [x] StarCore design language with live accent
- [x] Native Music, declarative screens for every other satellite
- [x] Shared renderer for UI contract documents; icons from `icon_name`
- [ ] Rediscover and cache controls in the app
- [x] Move Status onto shared blocks, at parity - UI contract 1.1 (`docs/satellites/status.md`, "Status's migration")
- [x] Retire Status's previous page and screen
- [x] Specify `media.audio` and `audio.library` from Music's player (`docs/reference/media-audio.md`)
- [x] Audio contract groundwork: `audio.library` v1 in the vocabulary, provided by Music; `media.audio` reserved
- [x] Audio: the Android AudioHost (`mobile/src/media/`), playing from the catalog's `audio.library` provider
- [x] Audio: `audio.session` v1 in the shared vocabulary (`queue` required, the rest optional)
- [x] Audio: the lock-screen pause on Android (the 0:00 was the end of the queue; the app now follows a pause or resume made outside it)
- [x] Audio: the web AudioHost (`mission_control/media/`), started by the shell, playing from the catalog's `audio.library` provider
- [x] Audio: any Satellite can play through both clients with the UI contract's `play` action (1.2)
- [x] Remove `mobile/src/satellites/builtins.tsx` once Music's declarative interface replaces its native screens (A10)
- [x] Move Photos, the Locked Folder and Music onto shared blocks and capabilities, at parity (`docs/reference/ui-contract.md`, "Migration")
    - [x] Photos opens in its shared interface by default on both clients (M1-M6 of `docs/archive/photos-parity-audit.md`)
    - [x] Photos' shared interface after the owner's review: whole photo in the viewer, full width, Favorites and the Locked Folder among the folders, tile hearts, download and share, web swipe, Library grouping (M7-M14)
    - [x] Retire Photo's own page and screens once the shared interface is validated
    - [x] Move File Explorer onto its `ui.json`, giving Android a file browser (`docs/archive/file-explorer-migration.md`)
        - [x] F1: read-only browsing, as a preview (Android opens it; the web keeps its own page)
        - [x] F2-F5: list paging, the file page (download, share, open), management, upload
        - [x] F6-F7: shared by default, then retire its own page
    - [x] The Locked Folder through `media.vault`, its only interface on both clients (R3 of `docs/project/remaining-work.md`)
    - [x] Music on `ui.json` (R4 of `docs/project/remaining-work.md`)
- [ ] Light theme (after the stable release)
- [x] Icons instead of text glyphs for the remaining Music controls
- [ ] Audio playback validated on a real device (release 1)
- [x] Home screen widgets: a Satellite's `android_widgets.json`, the mockups' forms, a credential limited to them (`docs/reference/android-widgets.md`); seen on a physical phone in its first form, the forms not yet

## Native Satellites

- [x] Status
    - [x] Real CPU, memory, swap, storage, disk I/O, network, system and service readings on Linux
          and Windows, standard library only; unavailable readings say why
    - [x] Background sampler with a bounded history (1h, 24h, 7d, 30d) and downsampling
    - [x] Warnings and an overall health state
    - [x] Mission Control dashboard (Overview, Hardware, Network, Services, History, Diagnostics)
          and a Home summary that adds no polling
    - [x] Native Android screens and a Home summary
    - [x] CLI: `status`, `status hardware`, `status network`, `status services`, `status history`
    - [ ] GPU, fan, battery and power readings
    - [ ] CPU temperature on Windows (needs vendor tools or administrator WMI access)
    - [ ] Monitoring other machines (the Ollama/Open WebUI server, Wings nodes) - the snapshot and
          history formats already carry a node name
    - [ ] Verified on a real Linux host (Linux readings are tested against a fake /proc and /sys)
- [x] Files (File Explorer)
- [x] Locked Folder (PIN, lockout, isolation from File Explorer)
    - [x] Move Locked Folder into Photos (a Photos tab on web and Android)
    - [x] Biometric unlock on Android, verified by the server
    - [x] Encryption at rest (opt-in), with a recovery key and backups kept until deleted
    - [x] PIN lockouts that survive restarts
- [x] Photos
    - [x] Library indexing, thumbnails, albums, favorites, map, recycle bin
    - [x] Source-path mapping into physical albums
    - [x] Phone sync: the old one is removed (S0), its new form is S1 to S5 of `remaining-work.md` (only the owner's phone, S4, is left)
- [x] Music
    - [x] SQLite catalog with migrations, stable track identities, incremental and scheduled scans
    - [x] FLAC, MP3, WAV, M4A (AAC/ALAC), Ogg Vorbis and Opus metadata, credits, ReplayGain, quality
    - [x] Authenticated range streaming, optional FFmpeg transcoding to a bounded cache
    - [x] Playlists (smart, M3U import/export), likes, pins, history, stats, Wrapped
    - [x] Local, explainable discovery: Home, Daily Mixes, radio, moods
    - [x] Lyrics from sidecar LRC/TXT and tags (synced, word timing, translations)
    - [x] StarCore Connect devices, remote commands and handoff over long-poll
    - [ ] Playlist and import integration with other sources
    - [ ] Metadata enrichment providers (MusicBrainz, Cover Art Archive), opt-in and rate limited
    - [ ] Optional external lyric lookup that respects provider terms
    - [ ] Scrobbling Links (Last.fm, ListenBrainz) fed from play history
    - [ ] OpenSubsonic API compatibility Link, and the Riff Link built on it
    - [ ] Collaborative playlists, once StarCore has more than one account and a sharing model
    - [ ] Audio analysis (BPM, key, loudness) for discovery and automatic normalisation

## Link Satellites

- [ ] Docker (loads and reports status; not otherwise tested)
- [ ] Home Assistant
- [ ] Jellyfin
- [ ] Links
- [ ] Wings
- [ ] AI integration with Open WebUI

## Security

- [x] Request body size limit and sign-in throttling (see the review above)
- [x] Hashed session tokens at rest
- [x] The auth store locked against concurrent writes (requests run on threads), and a "last
  used" kept for device credentials, so a stale one can be told apart
  (`photos-parity-audit.md`, "Security review of S1 to S4")
- [ ] Periodic security audits, including dependency audits (the last: 2026-12-02, above)
- [x] Locked Folder encryption at rest (server-side; see its threat model)
- [ ] End-to-end encryption for the Locked Folder (keys never on the server)
