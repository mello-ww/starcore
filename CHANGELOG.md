# Changelog

All notable changes to StarCore. Versions follow [semver](https://semver.org/); the version
itself lives in the `VERSION` file (see `docs/project/releasing.md`).

## Unreleased

### Added

- The desktop app (Windows), `desktop/`: Mission Control in a native shell
  (`docs/reference/desktop.md`). The page lives at an address of the app's own and its files
  come from the server, or from a copy shipped in the app while the server is away; the shell
  holds each server's session (encrypted on disk) and relays the API, so the page never sees
  it. Several servers, each with its own storage. Uploads stream with their length and their
  progress, whatever their size. No Satellite's own page runs in the app: one that has only its
  own page shows a notice with a button to the browser. Closing the window while music plays
  keeps it playing, with an icon in the notification area. A Windows installer, for the
  signed-in user without elevation (not signed yet), with Electron's fuses closed and no
  debugging port. Its security review is done (`docs/project/desktop-design.md`, "Security
  review"): the relay answers only the app's own documents, a certificate error has no way
  round it, and the page may write the file the system's save dialog made and nothing else.
- Mission Control: `ui/host.js`, how the web client finds a host that shows it; inert in a
  browser.
- Photos: **Add from this device** on Library sends photos and videos from the computer (the
  browser or the desktop app) or the phone straight into the library, several at once, through
  the shared `upload` action (`POST upload?name=`). No copy is kept beside the library's own; a
  file already there is answered as such, one in the recycle bin is brought back.

- Freeing space on the phone (contract change 22, `docs/project/phone-cleanup-design.md`). The
  Android app has a **Free up space** screen: the photos and videos already backed up and
  still on the phone, largest first, to tick and delete from the phone. A file goes only when
  it is unchanged since its backup, the server confirms it holds it now (in its library: not
  in its recycle bin, nor moved into a protected store), and Android's own confirmation is
  accepted (Android 11 or later). The contract gains
  `held`, an optional operation of `media.sync` that Photos answers, a `media.cleanup`
  Satellite capability (the rules of what may be listed, a device's storage summary) and the
  client capability `device.media-cleanup`, opened by the `sync` action. No official Satellite
  provides `media.cleanup`: an add-on in a repository of its own does, with the rules, the
  history and a page of charts. The storage summary (sizes and folder names, never a file's
  name) is off until the person turns it on.

### Fixed

- In a container, Mission Control's About showed the build, the commit and the build date as
  unknown: the image holds neither Git nor the history. The image's build now records them
  from the checkout it is built from (`docs/guide/docker.md`).
- The phone backup ran twice at once for a server (its periodic run beside the one asked for),
  sent the same files twice and could leave a file marked as backed up without its digest.
  One run at a time now, and such a file is hashed and asked about again; nothing is sent
  twice. A Satellite whose name holds a space can be a backup's provider.
- Mission Control fits a short window (under 560 pixels high, a 1280x400 display for one): the
  top bar, the sidebar's entries and the player's bar are slimmer, the sidebar scrolls as a
  whole, tiles take a narrow screen's sizes, covers keep to a share of the height, and the
  full-screen player sets its cover beside its controls, so every control can be reached. The
  sign-in form scrolls when it does not fit, and no longer shows the setup code field when
  signing in. The sidebar ends above the player's bar, and a Satellite's settings and the
  unlock prompt open above it. The desktop app's window fits the display it opens on and can
  be made as small as 380x360.
- Photo dates a video by its recording time (the MP4 `mvhd` box), so a camera's clips no
  longer show the day they were imported. A video imported from a folder on the server with
  no recording time takes its file's modification date; an uploaded one keeps the date its
  sender gives. `photo redate` now also dates the videos that have no date, and leaves a
  dated one as it is.
- Photo imports one folder at a time: an import asked while another runs (a second click
  while a long one was still copying) is refused, where it used to copy every file again
  beside the first.

## 0.2.0 - 2026-12-02

Add-on Satellites installed from a zip, home screen widgets on Android, Photos in justified rows
with a date bar, and lighter versions of its videos. The Android app needs the new APK; the
server updates with `install.sh --update`. See `docs/releases/v0.2.0.md`.

### Added

- **Home screen widgets on Android, a file of a Satellite's own.** A Satellite declares the
  widgets the phone's home screen offers in `android_widgets.json`, beside its `ui.json`: the
  contract's blocks (or a `ui.json` widget by `from`), a form - a card with metrics side by side
  or one per line, a round widget with a ring or a disc, a one-row pill - and a `dots` block for
  a contribution grid. The Engine checks it at load with the UI contract's own rules and serves
  it on `GET /api/android-widgets`. The app's "StarCore" widget reads it with a device
  credential of its own (`android-widgets`: that endpoint and the widgets' declared sources,
  GET only), asked for at sign-in and revoked at sign-out, so it no longer holds the app's
  session nor stops after 7 days without the app. Its text is drawn by the app in StarCore's
  fonts, which a launcher never loads in a widget. Status offers its server card, Music its
  tracks and library, Photo its photos and library, File Explorer the server's storage as a
  ring (`docs/reference/android-widgets.md`, `docs/project/android-widgets-design.md`). Needs a
  new APK.

- **Add-on Satellites, in a folder of their own.** A Satellite installed from elsewhere goes in
  the data dir's `addons/native/` or `addons/link/`, outside the Git checkout, which StarCore
  creates at start; it loads after the repository's own, and one named like a Satellite already
  loaded is never loaded. Every Satellite's catalog entry carries an `origin`
  (`"official"` or `"addon"`), as do rediscovery's pending entries and the status counts.
  Mission Control lists add-ons in a group of their own and the Android app marks each with a
  pill, both saying their code is not verified by StarCore (needs a new APK). The terminal's
  `satellites` and `engine status` show the origin and the add-on count too. A folder whose name
  is not a Python package name is skipped, and an official Satellite found with a loaded
  add-on's name is pending, said to replace it at the next restart. The Engine's tests always
  use a disposable data dir.
- **Installing an add-on from a zip.** Mission Control's Satellites page and the Android app's
  Satellites list have an **Install add-on** button (needs a new APK): the owner picks a `.zip`,
  reads the add-on warning and confirms, and `POST /api/catalog/addons` (an administrator's session only) checks it at once and
  leaves it waiting; a zip dropped in the data dir's `addons/` waits the same way. At the next
  start StarCore unpacks the one Satellite the zip holds (its manifest's `type` says native or
  link) into `addons/<type>/<folder>/` and keeps the zip intact in `addons/packages/`; a newer
  zip of the same add-on is an update. A zip with unsafe paths, links, too many or too large
  files, or a name already taken is refused with a sentence saying why.
- **An add-on's settings and data apart from its code.** Every Satellite has
  `satellite.data_path`: its own folder for an official one, as before, and
  `addons/data/<folder>/` for an add-on, where its `config.toml` now lives and against which it
  resolves relative paths, so an update never touches them.
- **Photos in justified rows, each at its own proportions.** A media-grid may take
  `shape: "natural"` with `item.ratio` (UI contract 1.2, change 20): its rows fill the width,
  every tile keeps its picture's width over height (clamped to 0.5-2.4), and the last row of a
  group stays at the usual height. Both clients lay the rows out with the same function, checked
  against a shared fixture. Photos' Library, Search and albums use it; Photos sends each item's
  `ratio`, turned for an EXIF orientation. The rows follow the thumbnail size on the web and the
  columns pinched to on Android (needs a new APK). Rows loaded above, after a jump, are laid
  upward, so a page put above never moves the rows on screen, and the web lays out only the
  last row of a month as more come in.
- **A date bar on Photos' Library.** A media-grid may take `timeline` and `more.previous`
  (UI contract 1.2, change 20): a bar on the grid's right edge, where every month takes the same
  share, names the month on screen; dragging or pressing it shows the month and the years, and
  scrolls there, or jumps to that month's page on release and pages both ways from it. It is a
  slider on the web (arrows by month, Page Up and Page Down by year) and an adjustable element
  on Android, where it ends above the floating player. Grouped by camera, it lists the cameras.
  Photos' Library answers its stops and each page's page before (needs a new APK).

- **Lighter versions of Photos' videos, and a choice of quality in the player.** A phone's
  video is far heavier than a mobile connection carries, so it started slowly and stalled away
  from Wi-Fi. Photos now prepares a 720p and a 480p version of each video in the background
  with FFmpeg (the sound copied unchanged, the picture upright, the index first so it starts at
  once), the most recent videos first, in a folder of their own under a disk limit. The shared
  viewer offers them (UI contract 1.2, change 21, `viewer.versions`): a pill reading what
  plays opens **Auto**, **Original** and each version; the choice is kept on the device. Auto
  plays the original, or a version on a metered connection (mobile data, a hotspot, a VPN over
  either on Android; a cellular connection or one asking to save data on the web). A switch
  keeps the position, and a source that fails gives way to the other kind before any error. A
  video released to a protected store loses its versions first, and is refused if one can't be
  deleted. Two new Photo settings: `video_versions` (on) and `video_versions_limit_gb` (100).
  Without FFmpeg nothing changes. Needs a new APK; the versions of an existing library are
  made over the hours after the update.

### Changed

- **The Android app's icon is black and white.** StarCore's mark, the ringed planet and its
  satellite, in white on true black, as an adaptive icon: it takes the launcher's shape, and
  its themed (monochrome) form where the launcher offers one (needs a new APK).

### Fixed

- **A request refused for want of a session gets its answer.** A POST sent after a sign-in had
  ended, or by a device credential outside its routes, was refused before its body was read,
  and closing on those unread bytes could reset the connection: now and then the client saw a
  network error instead of the refusal. The Engine reads and throws away such a body first, up
  to 1 MB and for 5 seconds at most. Found by the Engine's own tests failing now and then on
  Windows.
- **Connect on Android no longer abandons every quiet poll.** The app gave up on any request
  after 20 s while the server holds Connect's long poll for up to 25 s, so each empty poll was
  cut off, the app waited longer after each failure (up to 30 s), and a command sent from another
  device could arrive that much late. A long poll now waits 35 s (needs a new APK). The server
  no longer logs an error and a trace when a client leaves while its answer is being sent.
- **On the web, a portrait video ran off the screen in the viewer.** It kept its natural
  height instead of the viewer's; it now fits, as a landscape one does.
- **On Android, a large photo grid lost the item at the top on a pinch.** The page put a space
  between the grid's rows that its row layout did not count, so the further down the list, the
  further off every position computed from it; a pinch, a refresh or a jump now keep the item
  they meant at the top (needs a new APK).
- **The update reminder pointed at the previous release's APK right after an update.** The
  Engine's check is cached for a day, so an Engine updated to a release published since still
  reported the older one as the latest, with that release's APK link. An Engine whose version
  differs from the one that made the cached check now asks GitHub again at once.
- **Show in folder failed on a photo backed up from a phone** ("the path must be absolute").
  Its Folder was its physical album's path inside the library, which is no folder on the
  server. Folder and Show in folder now appear only for a photo imported from a server folder;
  a photo in a physical album offers **Show in album**, which opens that album in Photos (on
  Android, the viewer closes as the album opens: needs a new APK).
- **Videos were stretched to fill the player on Android.** react-native-video 6.16.0 plays into
  a surface outside the player's aspect-ratio frame; the app now patches it (`patch-package`)
  to keep the player's own surface, so a video keeps its proportions (needs a new APK).
- **A video filmed upright on a phone was recorded as landscape.** Its size ignored the track's
  rotation; it is now read, and the library measures again, once at start, the videos already
  in it.

### Security

From the audit before this release (`docs/project/roadmap.md`, "Pre-release audit (2026-12-02)")
and the home screen widgets' security review (`docs/project/android-widgets-design.md`):

- **A `ui.json` or an `android_widgets.json` never stops StarCore from starting.** A list or an
  object where a name is expected (a block's `type`, a widget's `id`) made the check itself
  fail, and with it the start, or a rediscovery. Such a file is now refused like any other
  and its Satellite loads without it.
- **A widget credential's requests are compared in a time that grows with their length.** With
  several bindings in one segment or one parameter of a declared source, a long request kept
  the Engine busy for a time growing with a power of its length. A binding no longer stands
  for a segment the Core itself answers (`ui`, `assets`, `enable`, `disable`, `reload`).
- **A server removed from the app is forgotten by the home screen widget**, which went on
  reading and showing it; signing out of one server never empties a widget that reads another
  (needs a new APK).
- **Dependencies.** The app builds with Guava 33.7.2; the Android project's build tooling is
  updated where an update existed (`cross-spawn`, `ws`, `terser`). Nothing to update on the
  server.

## 0.1.1 - 2026-11-29

Phone backup keeps the capture date, pending transfers, and an update reminder. The Android app
needs the new APK; the server updates with `install.sh --update`. See
`docs/releases/v0.1.1.md`.

### Added

- **Update reminder, on both clients.** The Engine reports the latest GitHub release in
  `/api/status` "updates", checked at most once a day, cached, off with `updates.check = false`
  (or `STARCORE_UPDATE_CHECK=0`) - an outgoing request from a self-hosted server, described in
  `docs/guide/deployment.md`. Mission Control and the Android app compare the app, the server and
  the latest release (the Engine's and the app's build number are the same `git rev-list --count`
  counter): About shows where each stands and one dismissible notice on Home says what is behind,
  linking the release page - and the APK itself on Android. Being ahead is information only. The
  comparison is shared (`mission_control/updates.js`, `mobile/src/platform/updates.ts`,
  `contracts/updates/cases.json`).

- **Transfers in File Explorer and Photos (UI contract 1.2 change 19).** A round download
  button at the top right of each one, on both clients, opens the list of its downloads,
  shares, opened files and uploads: what runs and waits, with its progress, then the last
  finished ones; Cancel, and Retry for one that failed or was cancelled. They run one at a time.
  Mission Control streams a download to the file picked (else the browser's own download);
  the Android app shows the running one in a notification with a progress bar, which goes on
  in the background and ends as done or failed. A document asks for it with
  `"transfers": true`; a protected one never does. The app needs a new APK.

- **File Explorer's home page lists every mounted disk on Linux**, each with its mount point,
  filesystem, device and free space, like a server's own storage page; before, it showed only
  "/" as a single drive. Browsing was never confined to those: they are shortcuts.
  The boot partitions (`/boot`, `/boot/efi`) are listed in Developer Mode only, and a folder
  inside them shows a "Sensitive location" warning.

- **A purple accent preset (#B76FFF), now StarCore's default** on both clients; red stays a
  preset. Anyone who picked an accent keeps it. Mission Control's list rows now draw their
  icons in the accent, as the Android app already did, which colours File Explorer's home.
  The app needs a new APK for the new default.

- **The repository's front door.** The documentation is sorted into guides, concepts,
  reference, Satellites, project and archive, with an index (`docs/README.md`) and a
  first-Satellite tutorial (`docs/guide/first-satellite.md`). The README is rewritten around
  new screenshots of 0.1.0, and the repository gains `CONTRIBUTING.md`, `SECURITY.md`, issue
  and pull request templates and the checks as a GitHub Actions workflow.

### Fixed

- **The phone backup no longer dates a photo or video when it was sent.** A file with neither
  EXIF nor MediaStore's `DATE_TAKEN` (one saved from a messaging app, a download, an edited
  copy) reached the server with no date, and the library fell back to the import moment. The
  app now sends the file's own date (`DATE_MODIFIED`) when there is no `DATE_TAKEN`; the
  library still prefers the file's EXIF (`DateTimeOriginal`, now `DateTimeDigitized`, then
  `DateTime`). The app's queue also sorts by that date again (seconds were compared with
  milliseconds).
  **Repairing what was already backed up**, in two parts that never delete, move or upload
  anything again, and change nothing more when run twice:
  - the new app version, on its next backup run, checks once more everything the server already
    has, with its date (`check`'s new optional `taken`); the server dates only items that have
    no date at all (needs the new APK);
  - `photo redate` on the server reads each stored photo's EXIF date again and lists what
    differs from the recorded date; `photo redate --apply` records it.
- `deploy/linux/install.sh` with `STARCORE_MEDIA` set to another folder: the service now
  starts. The unit's write list still named `/srv/starcore`, which systemd refuses to start
  with when that folder doesn't exist; the drop-in now replaces the list instead of adding to it.
- Android: the full-screen player's header no longer shows a raw playback context
  (`album:1128ce...`); it names the album, Radio or Downloads, else "Now playing".
- Android: confirmations (remove a server, remove downloads, sign in with a password, and every
  action that asks first) use the app's own dark dialog instead of the system's light one.
- `python -m starcore` started with its output redirected to a file no longer crashes on the
  banner's box characters under a Windows code page.
- **An upload that a route refuses before reading it now gets its answer.** A file uploaded
  under a name the folder already has came back as "Broken pipe" on Android and "Failed to
  fetch" in Mission Control, instead of the question whether to replace it. The route answered
  409 at once, and the Engine then closed the connection on the bytes it had not read, which
  resets it, so the client lost the answer. The Engine now reads and discards the rest of such
  a body (up to 4 GiB) before it answers. This covers every early refusal of a raw body: a
  conflict, a locked area, a write that failed. A client that waits for `100 Continue` before
  sending still gets the answer at once. Nothing changes in the apps.
- **A file or folder named with parentheses can be acted on.** Both clients now encode a route
  binding's `! ' ( ) *` too (`encodeRouteValue` in each contract module), since
  `encodeURIComponent` leaves them as they are and the route check refused them. The contract
  itself is unchanged.

## 0.1.0 - 2026-11-27

The first stable release. Every Satellite now has only its shared interface (UI contract 1.2)
on both clients, phone backup runs in the background on Android, and the pre-release audit's
fixes are in. See `docs/releases/v0.1.0.md` for what it contains and its known limitations.

### Added

- **Gapless playback on Android.** The AudioHost keeps a second player: 25 seconds before a
  track ends it loads the next one, paused, and starts it the moment the first ends; a skip to
  that track is instant too. Repeat one, the end of the queue, a stop at the end of the track,
  remote playback or turning Gapless off go back to loading tracks one after the other. The
  app now claims `media.audio-gapless`, so Music's Gapless setting shows on Android. The native
  registry follows both players (effects go to the one playing) and clears the media
  notification a released player leaves behind.
- **Show in folder from the player's menu and the viewer's details (UI contract 1.2 change
  18).** A player's menu entry may run `locate`, with a `route` of the Satellite's own that
  answers the path (the playing track keeps none); a viewer field may carry an `action`, a
  `locate`, which makes its value a link to that folder. Music's player menu offers Show in
  folder, and Photos' viewers make the Folder detail that link. On Android the player's
  session (its accent among it) is read again each time the app comes back to the front, so a
  choice made on the web shows without restarting the app.
- **Show in folder marks the file (UI contract 1.2 change 17).** A `list` item can map `selected`;
  both clients draw that row with the accent and scroll to it once. File Explorer's folder page
  marks the file `locate` named, so Show in folder from Photos or Music lands on it.
- **Opens with and Show in folder, run on both clients (O6).** On Android an opener or a
  Show in folder did nothing but "That isn't available in this app.": the screen fetched the
  list of Satellites only for a document with a section action. It now does for `openers` and
  `locate` too. On Mission Control an image block's picture took its height from the picture,
  so a portrait one was cut in a wide frame; it now fits its frame.
- **Music plays a sound by its path.** It declares `files.open` for audio, so File Explorer's
  "Opens with" offers it: a sound the library holds opens its page, any other becomes an
  external track, playable, queueable and addable to playlists but never part of the library,
  its tags read and kept in the database (migration 3). Music asks the browsing Satellite
  (`stat`) with the user's session before it opens a path, and again at each play and playlist
  load: a file moved, deleted or locked since shows as missing. Tracks nothing holds are dropped
  after 30 days. The track page gains **Add to playlist** and **Show in folder**.
- **Photos opens a file by its path.** It declares `files.open` for pictures and videos, so File
  Explorer's "Opens with" offers it: a `file` page shows the picture or the video, whether the
  library holds it, **Add to library** and **Show in folder**. Photos never reads the path itself;
  it asks the browsing Satellite (`stat`, then `content`, a new optional operation of
  `files.browse`) with the user's session. Its viewers gain **Show in folder** too.
- **File Explorer answers `stat` and `locate` and shows "Opens with".** Other Satellites can ask
  it, through `files.browse`, about one path the session may browse and which of its pages shows
  it, behind the same guard as its content (its roots and the Locked Folder). Its file page ends
  with the "Opens with" line, which fills in as Satellites declare `files.open`.
- **Opens with, Show in folder: the contract (UI contract 1.2 change 16).** A Satellite can say
  which files it opens: `[provides."files.open"]` with `types` (image, video, audio, from a
  shared table), optional `extensions` and a `label`, checked by the Engine and published in the
  catalog. A new `openers` block lists, for one file, the Satellites that open it, each a pill
  that asks that Satellite which of its pages shows the file and opens it there; the new
  `locate` action shows a path's folder through `files.browse`'s new optional `locate`. Neither
  is in a protected document, and a client opens only a page id with string params. Mission
  Control and the Android app both draw them; no Satellite uses them yet (O2 to O4 of
  `docs/archive/open-with-audit.md`).
- **A choice's accent really slides, and the thumbnail size slides too.** On Mission Control the
  picked segment of a choice (Photos' Month, Camera, All) painted its own fixed accent at once
  and faded it out while the sliding one was still on its way, which read as a stutter; it now
  paints nothing and the accent alone moves. The grid's thumbnail size pill slides its accent
  the same way.
- **File Explorer names media types like a desktop file manager, and a long path keeps its
  line.** A picture, a sound or a video reads as its extension and what it is ("MP4 video",
  "M4A audio", "BMP image"), with more video and audio extensions known. On both clients a
  field whose value is long (a file's folder) sits under its label across the whole width,
  instead of wrapping in a narrow column; on Mission Control the other values no longer drop to
  the bottom of a tall row. The plan for Open with and Show in folder between Satellites is in
  `docs/archive/open-with-audit.md`.
- **Photos' optional points.** Select all in a grid's selection, and Unfavorite on many
  photos at once; Remove from album on a selection (in an album of one's own); the recycle bin
  as a tile beside the folders, and a sentence when there are no phone folders or albums yet;
  the photo's details show Exposure (aperture, shutter, ISO, focal length) and a Location that
  opens OpenStreetMap; the library says when Pillow or FFmpeg is missing on the server; a
  cluster on the map shows its newest photos (a popup on the web, the viewer on Android); and
  adding picked photos to an album saves it once. UI contract 1.2 change 15 adds a viewer
  field's `href` and a map's `viewport.preview`; a selection action's `visible` is read against
  the page on both clients.
- **The Android player applies Normalize volume and Music's accent, and hides what it doesn't
  apply.** Normalize runs a compressor and limiter on the app's audio session (Android 9 and
  later); the floating and full players take StarCore's accent, a colour of one's own or the
  cover's. A block can now name the client capabilities it needs (`requires`, UI contract 1.2,
  contract change 14), so Music's gapless, crossfade, theme, density and visualizer settings
  show only on Mission Control, whose player carries them out.
- **Android forms show what was saved.** A form kept the values it had before its page's data
  arrived, so a select showed no choice, a text field stayed empty, and after a save the form
  went back to the old value. A form now follows its data until something in it is changed.
- **Status's interface is back, with its graphs.** Since the Satellite icons its document still
  declared UI contract 1.1, which icons need 1.2 for, so the Engine refused it and both clients
  showed no interface. It now declares 1.2, a test loads every shipped `ui.json` together with
  its manifest's icons and capabilities, and Mission Control's overview tiles draw their usage
  meters full width again (they were squeezed to nothing).
- **Music's "Transcodes at once" and density settings take effect.** The transcoder now runs as
  many conversions at once as the setting says (it always ran two), and Mission Control's
  player turns compact when Appearance says so (it set an attribute nothing read).
- **File Explorer says plainly when the server refuses a change.** Creating, renaming,
  deleting, uploading or replacing where StarCore's account has no permission answers "StarCore
  isn't allowed to … 'X'. Its account on the server needs permission there." instead of a raw
  "permission denied". On Mission Control a page's toast now rises above the floating player
  and wraps a long sentence instead of passing under it.
- **File Explorer names the well-known file types.** A file's Type reads "Windows application",
  "PDF document", "FLAC audio" and so on for about 150 common extensions, instead of "EXE file".
- **The main tabs slide like a launcher's home screens.** On Android the tabs are pages side by
  side (`navigation/PagerTabs.tsx`): a sideways swipe drags them with the finger and lets go
  onto the neighbour or back, and a press in the bar slides the next one in. On Mission Control
  a page opened from the sidebar slides in from the side it lies on. Both stay still under
  reduced motion.
- **A document can put its navigation in a sidebar (UI contract 1.2, contract change 13).**
  `layout: "sidebar"` draws a column beside every page on Mission Control, folded to its icons
  when the page gets narrow and back to tabs when narrower still; `"tabs"` stays the default and
  the Android app always draws tabs. Music uses the sidebar again, as its own page did.
- **Animations on Mission Control, as on Android.** The accent slides between a document's tabs,
  its sidebar's pages and a choice's segments, even though the page is drawn again for the new
  choice (`mission_control/ui/motion.js`), and stays still under reduced motion.
- **Animations on Android.** The accent slides between the options of a row instead of
  jumping: pill tabs, a document's page tabs, the segments of a choice and the options of a
  form's select, even when the page draws the row again for the new choice. A page action's
  drop-down panel fades in. All of it is shared (`mobile/src/components/motion.tsx`) and stays
  still when the system asks for reduced motion.
- **Swiping between the app's main tabs on Android.** A sideways swipe on a screen opens the
  neighbouring tab of the bar (Developer Mode's included), without wrapping past either end; a
  horizontal list, a slider or a pinch inside the screen keeps its own gesture.
- **The floating player steps aside for a full-screen viewer.** On both clients it sinks out
  of the way while a media viewer is open and rises again after, without motion when reduced
  motion is asked for; on the web the pickers do the same.
- **The accent on the shared controls' remaining selected and active states.** The
  breadcrumb's current place, on both clients; on Android a focused field's frame, caret and
  selection (`StarInput`, used by forms, the choose sheet and the secret prompt) and a selected
  option's label on a light or dark custom accent; on the web a field's caret and selection.
- **A page can say it carries its own way out (UI contract 1.2, contract change 12).** With
  `back: false`, Mission Control draws no Back beside a detail page's title; the Android app
  keeps its own back. File Explorer's folder page uses it, since its Up is in its actions row.
- **A page's actions on one row, with drop-downs (UI contract 1.2, contract change 11).** The
  `actions` block holds up to 8 buttons and `dropdown`s on one line that wraps; a dropdown opens
  a panel under its button with the fields or buttons it needs, one at a time, closed again by
  its button or by an action inside it that succeeded (and on the web by Escape or a press
  outside). File Explorer's folder and file pages and Photos' albums and album pages use it in
  place of their cards of actions; "All locations" at a drive's root is called "Up".
- **Music opens in its shared interface on both clients (A9).** Its `ui.json` is no longer a
  preview: Mission Control and the Android app draw it by default, after an end-to-end run on
  an isolated demo and the owner's validation. The own page and screens stay in Developer Mode
  until they are removed (A10).
- **The web player's keyboard shortcuts work on every Mission Control page** while something is
  loaded (space, arrows, `m`, `l`, `q`, `/`), not only on the audio provider's own page; they stay
  off while typing, over a menu or dialog, and while the media viewer is open (A8).
- **A page can play its own Satellite's tracks (UI contract 1.2, contract change 6).** The
  `play` action takes `tracks` (a list in the page's data, or a row's own track) or `route` (one
  of the Satellite's routes answering `tracks`), with `start`, `shuffle`, `queue` (`next` or
  `end`) and `context`. Only a Satellite that provides `audio.library` may use them, and only
  its own tracks play, while it is the player's library; streams still come from the track ids
  through the provider. Both clients' audio hosts take them.
- **Music's first shared pages (a preview, milestone A1).** Music has a `ui.json`, offered in
  Developer Mode beside its own interface: album, artist, mix, radio, mood, genre and track
  pages with Play, Shuffle, Radio and rows that play their list, plus temporary Recent,
  Discover and Genres tabs. Music's answers carry what they play from (`context`), a genre has
  its own page (`genres?name=`), and `artwork/mosaic/...` draws four album covers as one
  square picture.
- **Row and tile menus, shelves and paged track lists (UI contract 1.2, contract change 7).**
  A media-list takes `key`, `group`, `more`, `quick` and `menu`, like a media-grid. A row's
  or a tile's `menu` (up to 10 entries) opens from a More button, a right-click or a long press,
  and `then: "update"` merges the answer's `item` into that row in place, so a heart turns over
  without reloading a long list. `item.audio` marks the row the audio host is playing. A
  media-grid with `layout: "row"` is a shelf that scrolls sideways. A `play` route may answer a
  page (`{tracks, count, cursor}`): both hosts queue it page by page and shuffle 10,000 tracks by
  asking only for the positions they draw. Going back to a page restores its scroll position
  and the pages it had loaded.
- **Music's Home, Search and Your Library on the shared interface (a preview, milestone A2).**
  Home's sections as shelves and track rows; Search with recent searches, Browse all and
  results filtered by quality; Your Library's seven tabs, filtered and sorted on the server,
  with Liked Songs paged; folders with a breadcrumb; a read-only playlist page. Every track
  row has a heart and a menu (Play next, Add to queue, radio, album, artist, credits), and
  album, artist, mix and playlist tiles have their own. Music's own interface is unchanged.
- **Choose one of your lists, and move a list's rows (UI contract 1.2, contract change 8).**
  The `choose` action lists what one of the Satellite's own routes answers (with pictures),
  offers to create a new one, then sends the chosen row to its route; a `409` asks its
  `conflict.confirm` before sending again. A `media-list`'s `reorder` lets the rows be dragged
  by a handle (Alt+ArrowUp and Alt+ArrowDown on the web, Move up and Move down for TalkBack),
  moving them at once and back if the route fails.
- **Music's playlists on the shared interface (a preview, milestone A3).** Add to playlist in
  every track row's menu, warning before a song is added twice; New playlist and New smart
  playlist, with a smart playlist's rules as rows of field, operator and value; a playlist's
  details, cover (or the automatic one), M3U export, delete, its rows reordered and removed;
  Import a playlist file, which keeps the entries the library doesn't have for the playlist
  page to show. Music's answers gain `playlists?editable=1`, `playlists/<id>/picture`, an
  `ask` on `add` (the `409`) and a raw-body import.
- **What the player adds from the document (UI contract 1.2, contract change 9).** A document
  whose Satellite provides `audio.library` may declare `audio`: entries for the player's More
  menu, the title's and artist's links and a way to its pages, run with the playing track. Both
  hosts read it from the provider's document, and a navigate opens the shared page wherever
  the player is. A route action's `reloads: "audio.session"` has the client read its likes and
  preferences again, and a page that `follows` it reloads when the player changes them. While
  the player plays a radio, repeat cycles between off and repeat one only.
- **Music's player additions on the shared interface (a preview, milestone A4).** Add to
  playlist, Start radio, Go to album, Go to artist, Credits and Open Music in the player's
  menu; a heart on a page turns the player's over at once, and the reverse.
- **Music's Settings on the shared interface (a preview, milestone A5).** A Settings tab with
  the library's folders (as rows), scanning (in Developer Mode), playback, streaming quality,
  appearance, privacy and devices (Forget); an Equalizer page (presets, ten bands, preamp, bass
  boost); a Scan page that follows a running scan every 2 seconds and can cancel it, with the
  files it couldn't read; and a Duplicates page grouping likely copies, the best one marked.
  Each control saves at once and reaches the player (`reloads`). Music's `settings` route
  answers the whole page, takes the accent as a mode and a colour, and an equalizer change one
  part at a time (a preset, one band); its `configuration` route saves a form's `values`
  together, all checked before any is saved.
- **Music's Stats and Wrapped on the shared interface (a preview, milestone A6).** A Stats tab
  (with Music's own bar-chart icon): a range from 7 days to all time, minutes, plays and songs,
  plays by hour, top songs that play from the list, top artists, albums and genres, and the
  library's totals. Wrapped for a year: its tiles, rankings and new artists, Play your top
  songs, and the years before and after it that have one.
- **Offline downloads on the shared interface (UI contract 1.2, contract change 10, milestone
  A7).** A document's `offline` action keeps its own tracks on the phone (a list, a row's
  track, or a route's pages); the label is the app's (Download, Downloading 3 of 12,
  Downloaded, Remove download), kept rows show a mark, and `{"sync": {"capability":
  "audio.library"}}` opens the app's Downloads screen, now generic. Mission Control hides both.
  Music's preview has Download on its album, playlist, mix and Liked Songs pages and in its
  track menus, and Downloads in Your Library. The downloads already on a phone stay.

- **Satellites ship their own icons (UI contract 1.2, contract change 5).** A Satellite lists
  them in its `satellite.toml` (`[icons]`, each with a shared icon as fallback) and puts them
  in `icons/`. The Engine alone reads the SVG: it accepts a strict single-colour subset (no
  script, style, link, transform or colour) and turns every shape into plain path data, which
  `GET /api/satellites` and the served `ui.json` carry. A document may name an own icon
  wherever it names a shared one. Mission Control and the Android app (a new native view) draw
  the paths in their own colour, so the app now shows each Satellite's own mark too. Every
  Satellite's `mission_control/icon.svg` moved to `icons/logo.svg`, and Photo's Albums tab has
  its own icon.

### Changed

- **The Android Config tab takes StarCore's settings gear**, the one Mission Control's
  Configuration shows, and the app's Settings tab takes sliders, so the two tabs differ.
- **Mission Control drops the previous design's leftovers**: the hidden starfield markup of the
  sign-in overlay, the orbital map's rules and the starfield layers on the active nav item and
  primary buttons, none of which any page drew any more.
- **Music's player draws icons, not characters.** The Android player's chevron, menu, queue
  arrows, device kinds, liked and downloaded marks and the artwork and lyrics placeholders are
  Feather icons; Mission Control's empty lyric line draws a note icon.

### Security

- **Pillow 13.** The lock pinned Pillow 12.3.0, which has 42 known advisories in its image
  parsers; it now pins 13.0.0, which has none. Found by the pre-release audit
  (`docs/project/roadmap.md`), which also updated the Android project's build tooling where an update
  existed (`shell-quote`, `handlebars`, `joi`, `brace-expansion`).
- **The session cookie is `Secure` behind an HTTPS proxy.** The Engine marks it when a proxy on
  the same machine says the request came over HTTPS (`X-Forwarded-Proto`), instead of leaving
  it to the proxy's configuration.
- **Opening a file by its path keeps nothing of a protected area.** The review of "Opens with"
  (`docs/archive/open-with-audit.md`) found that a Locked Folder file, while the session had it open,
  could become a Music track (its tags and transcodes kept) or be copied into Photos' library.
  Both now refuse it (403); Photos still shows it. A Music track from outside the library whose
  file a protected area comes to hold is dropped with all it kept, one whose path comes to lead
  elsewhere is missing instead of playing the other file, lyrics beside it are read only where the
  session may browse them, and its transcodes and browser copy no longer outlive its file.
- **A phone is never told its photos are safe when nobody knows.** The phone's backup asks the
  server which files it already has. When a protected store (the Locked Folder) could not
  answer, every file the library didn't have was reported as already there, so the phone would
  have marked all of it as backed up and never sent it. The server now answers "ask again
  later" (`503`) and takes nothing in meanwhile; the app also ignores an answer that isn't the
  server's own (a Wi-Fi sign-in page). Free space is checked at every chunk of an upload, not
  once (`docs/archive/photos-parity-audit.md`, "Security review of S1 to S4").
- **Another name for the Locked Folder's folder is still the Locked Folder.** On a Windows
  server, a path such as `\\?\C:\...` or the drive's loopback share opened the vault's folder
  without being recognised as it, so File Explorer, Photo and Music let a session without the
  PIN in. The vault is now told by its identity on disk as well as by its name. Linux servers
  were not affected (`docs/satellites/locked_folder.md`, "Security review of L0 to L6").
- **Android: the Locked Folder's viewer and prompts can't be captured.** A Modal is a window of
  its own and didn't take the app's capture protection, so a vault photo full screen, a PIN
  prompt or a new recovery key could be in a screenshot or a recording. Each now protects its
  own window.
- **`files.protected`'s `check` answers the server alone:** a client that asks gets `403`.

- **The Locked Folder and Photo no longer reach into each other's code.** Moves between the
  vault and the library go through the Engine, as `media.gallery`'s new optional `original`,
  `release` and `adopt`, and Photo asks whether a file was moved into the vault through
  `media.vault`'s new optional `sealed`, of every provider, enabled or not; one that can't
  answer keeps the file out (before, a Locked Folder whose runtime didn't exist yet let it in).
  All four are for the server alone: a request through the Engine carries its `caller`, which a
  client's request never has, so a client gets `403` (`docs/satellites/locked_folder.md`, L6).

- **Disabling the Locked Folder no longer opens it to File Explorer.** Disabling a Satellite
  needs only a session, not the PIN, and File Explorer's guard used to skip a disabled Locked
  Folder: a session that never gave the PIN could then list, read, rename and delete what was in
  the vault, including the unencrypted backups an encryption run keeps. The guard now protects
  the vault whether the Satellite is enabled or not, and the owner can still unlock it while it
  is disabled (`docs/satellites/locked_folder.md`, audit finding A1).
- **A locked session is no longer told where the vault is**: the Locked Folder's `status`
  answers `"path": null` and its settings leave the location out, with a note to unlock first.
  Before a PIN is set the location is shown as before, for setup (A5).
- **No Satellite can reach the Locked Folder by its path any more.** Protection used to be
  asked only by File Explorer and Photo: Music's scan took any folder, so a signed-in session
  could index and stream the audio files of an unencrypted vault. Every Satellite that takes a
  path now asks the Engine, which asks the new `files.protected` capability of every provider,
  enabled or not, and keeps the path closed if one can't answer. Music refuses to scan the vault
  and skips it inside a parent folder. File Explorer and Photo name no other Satellite for it
  (A2). The `files stat` command's `contains_locked_folder` is now `contains_protected`.
- **After a reload of the Locked Folder, File Explorer guards its current location.** The
  shared runtime kept reading the configuration from before the reload, so a location set after
  it was not the one guarded. The unlock table is also changed only under its lock now (A9).
- **An unlock of the Locked Folder ends after 90 seconds without use**, as well as after
  `session_timeout_seconds` as before. Its own page and screens, and any protected document,
  call the new `keep` every 30 seconds while they show the vault, and only then: a crashed tab,
  a lost connection or a killed app leaves the vault open 90 seconds at most, not 15 minutes.
  `status` never extends an unlock and reports `idle_seconds` (A3).
- **A biometric signature buys only what its challenge was asked for.** The purpose (a grant
  for one move, or a full unlock) is given with `biometric/challenge` and kept with the challenge
  on the server; a `for` sent beside the signature is refused before anything counts (A6). On
  Android, biometric unlock of the Locked Folder has to be turned on again once.

### Removed

- **Music's own page and screens (A10).** Its `ui.json` is its only interface on both clients:
  `satellites/native/music/mission_control/` and `mobile/src/music/` are gone, with
  `builtins.tsx`, the app's dedicated-screen table and its Developer Mode pills, and the hooks an
  own page gave the shared player (`setExtensions`, `AudioHostExtensions`). The modularity guard's
  exception lists are all empty.

- **Photos' own Mission Control page and Android screens** (`photo/mission_control/page.js` and
  `page.css`, `mobile/src/photo/`, their routes and tests): its shared interface is now the only
  one on both clients, its settings being forms (P1). The Satellite publishes no page, and the
  app's dedicated-screen table keeps only Music's (`docs/project/remaining-work.md`, P3).
- **File Explorer's own Mission Control page** (`page.js`, `page.css` and its four storage themes):
  its shared interface is now the only one, on the web as on Android, and the storage is shown
  by the shared `metric` bars. The "own page" switch in Developer Mode no longer appears for it
  (`docs/archive/file-explorer-migration.md`, F7).
- **The Locked Folder's own web page and Android screens** (`locked_folder/mission_control/page.js`
  and `page.css`, `mobile/src/lockedFolder/`), with Photos' Locked Folder tab and its own Lock
  move on both clients (`lockedMove.js`, the viewer's Lock button). Its shared interface is now
  its only one, opened from Photos' tile, and a photo moves in through Photos' shared
  interface (`docs/satellites/locked_folder.md`, L8).
- **The old phone sync**, before its new form: Photo's standalone listener (its own port, one
  shared token, its upload page), the `sync` and `sync_upload` routes, the `sync_enabled`,
  `sync_host`, `sync_port`, `sync_token` and `sync_max_bytes` settings, `photo sync` and the
  sync line of `photo stats`, the "Phone sync" panel on Photo's own page and the button on
  Settings; in the app the background task, its section in Photo configuration, the
  `react-native-background-fetch` and camera roll libraries, and the media, boot and wake lock
  permissions. The app removes what the task kept on the phone at its next start. Photo's
  settings now take effect at once, with nothing left to restart. `source_paths` and
  `sync_default_path` stay for the new sync (`docs/archive/photos-parity-audit.md`, S0).

### Added

- **The `sync` action (UI contract 1.2, contract change 4):** `{"sync": {"capability": "media.sync"}}`
  opens the client's own sync screen for the document's own provider; the document supplies
  nothing of it, and a client without the screen hides the control. `media.sync` opens the
  client capability `device.media-sync`, which replaces the reserved `device.background-tasks`.
- **Android: the phone backs itself up** (`device.media-sync`). A sync screen, opened from
  Photo's Phone backup page or Settings' "Phone backup", turns on a background backup of the
  phone's photos and videos to the server's `media.sync` provider: a new photo is sent within
  a minute, a run every six hours and when the app opens catches the rest, and a cut upload
  resumes where it stopped. Every folder by default, each can be turned off; Wi-Fi only unless
  "Use mobile data" is on; "Only while charging" if chosen; never on a low battery. It shows
  where it stands and what failed, with "Try again". It uses a device credential limited to
  the backup, kept under an Android Keystore key, and revoked when you sign out
  (`docs/archive/photos-parity-audit.md`, S3). Tried on the emulator (S4): an item that failed is tried
  again when its backoff is over, not at the next six-hour run, and a photo taken while the
  app's process was dead is caught when the process starts.
- **The Engine ends an upload that goes silent:** a raw request body (an upload's chunk) that
  sends nothing for 60 seconds is ended there, its connection closed; what arrived is kept, so
  a phone that lost its network resumes from it instead of finding the file still being sent.
- **Photo's Phone backup page** (Albums' Phone backup button): each device that backs up to
  Photo, when it was last seen and how many files it sent, and a "Back up this phone" button
  that opens the app's sync screen; Mission Control hides it (`docs/archive/photos-parity-audit.md`,
  S2).
- **Photo's phone backup, server side (`media.sync` v1):** `status`, `check` (what the server
  already has, erased and protected media included, without saying which), a resumable
  `upload` written straight to disk in chunks of 8 MiB and checked against its SHA-256, and
  `devices`. Media erased from the recycle bin is remembered by its digest and never taken back
  by a backup. The app's side comes next (`docs/archive/photos-parity-audit.md`, S1).
- **Device credentials:** `POST /api/auth/devices` issues, to a signed-in session, a credential
  limited to one capability that allows it (so far `media.sync`): it reaches only that
  provider's routes for it, never expires, is stored hashed, and is listed and revoked with the
  sessions (`docs/reference/api.md`, "Device credentials").

- **Biometric unlock turned on from the Android app's unlock card:** a full unlock offers "Use
  biometrics next time", and the PIN that unlocks then enrols the phone; an enrolled phone's
  card offers "Stop using biometrics on this phone". A move's prompt offers neither. This was
  only in the Locked Folder's old screens.

- **"Forgot your PIN?" in a protected document (UI contract 1.2):** a protected document may
  name a `forgot` page (`protected.forgot`, a page without params that the server serves
  without an unlock). Both clients' unlock cards then offer "Forgot your PIN?", which shows that
  page in place of the card; its way back, or its action, asks the store's status again. The
  Locked Folder's offers a new PIN with the recovery key, or says what else can be done
  (`docs/reference/ui-contract.md`, "Protected documents").
- **Protected documents (UI contract 1.2):** a document can declare
  `"protected": {"capability": "media.vault", "setup": "<page>"}`, and both clients then ask
  the store's status before any page. They show the setup page when it isn't set up, their own
  unlock card when it is locked (PIN, and biometrics on Android) and the page once it is open.
  A `403` asks again, `keep` runs while it shows, and it locks when it closes or stays hidden
  for 10 seconds. It keeps nothing: no offline page, widget or share; on Android images only in
  memory, a window that can't be captured, and no "open in another app". The Engine accepts it
  only from the store's own Satellite (`docs/reference/ui-contract.md`, "Protected documents").
- **The Locked Folder's shared interface, a preview** (`locked_folder/ui.json`, a protected
  document): a grid of everything in the vault in month groups, paged, with the picture or the
  video in a viewer, Move to Photos, Download and Delete forever, a selection, and Add files; a
  setup page that says what is missing without giving the location. Its own page and screens
  stay the default until it is validated; Developer Mode opens it (the top bar's switch on the
  web, a pill on Photos' card in the app's Satellites list). It reads two new views, `gallery`
  and `setup`, and changes the vault only through its existing routes
  (`docs/satellites/locked_folder.md`, "Shared interface").
- **Secrets, reveal and repeatable rows (UI contract 1.2, contract change 2).** An action of a
  protected document may ask for a PIN or a recovery key (`secrets`): the client asks in its own
  prompt, a new PIN twice, and puts the value only in that request's body, never in a form, the
  page's state, storage or a log. It may show a field of the answer once (`reveal`), in the
  client's own dialog until the person says it is stored. A form field of kind `rows` holds a
  list the person adds to and removes from. After every action of a protected document both
  clients ask the store's status again (`docs/reference/ui-contract.md`, "Secrets and reveal",
  "Repeatable rows").
- **The Locked Folder's setup and settings in its shared interface:** the setup page chooses
  the folder, creates the PIN and sets a new one with the recovery key; a settings page changes
  the PIN, encrypts (showing the recovery key once), resumes or undoes a run, replaces or
  removes the recovery key, restores or deletes a backup, and delinks. It reads a new
  `settings` view, served only while unlocked, and every route still needs what it did. Enrolling
  a phone for biometric unlock stays in the app's own screens (`docs/satellites/locked_folder.md`).
- **Photos' settings in its shared interface:** Settings on Albums edits the phone folders as
  repeatable rows (each keeping its album), the default album for synced photos, the recycle
  bin's retention and the default import folder, through the existing `configuration` route,
  whose answer now carries a `message`. It reads a new `gallery/settings` view. Phone sync
  stayed Photo's own screen, opened from Settings (`{"own": "sync"}`, which replaced
  `{"own": "settings"}`), until S0 removed it (`docs/satellites/photo.md`).
- **A host lists the Satellites it hosts from the Engine** (`starcore.sections`): Photo's
  albums show each as a tile, with its title and icon, that opens through the `section` action.
  Photo's document no longer names the Locked Folder, and in the app a hosted Satellite's own
  screen is its host's, opened at its section.
- **The `section` action (UI contract 1.2)** opens a Satellite whose manifest says it is a
  section of this one, over it, on both clients, and nothing else. A control for one the client
  can't open is hidden.
- **A generic unlock prompt on Android** (`mobile/src/vault/`): the unlock card, the grant prompt
  of the `secure` action and biometric unlock work for whichever Satellite provides
  `media.vault`. The Locked Folder's own screens use it too.
- `media.vault` gains the optional `keep` operation, and its `biometric` challenge takes `for`.
- **A clickable breadcrumb in File Explorer's folder page**, on both clients: each level of the
  path is a pill that opens that folder, the current one is shown and not pressable, and the
  row scrolls to the end when the path is long. It is **UI contract 1.2's `breadcrumb` block**,
  for any Satellite (`docs/reference/ui-contract.md`).
- **File Explorer opens in its shared interface by default** in Mission Control, as it
  already did in the Android app: browsing, a file's page, management and upload now come from
  its `ui.json` on both clients. Its previous web page stays one switch away in Developer Mode
  until it is retired (`docs/satellites/file_explorer.md`, F6).
- **Uploading files in File Explorer's shared interface**, on both clients: a folder's
  **Upload files** picks one or more files (the browser's file dialog, the phone's document
  picker) and sends them one after another, asking before replacing a file already there and
  reporting each one ("Uploaded 2 of 3 files. Kept the existing notes.txt."). It is **UI
  contract 1.2's `upload` action**, for any Satellite: each file is streamed as the raw body of
  a POST to one of the Satellite's routes, with a `conflict` route for a `409`
  (`docs/reference/ui-contract.md`, `docs/archive/file-explorer-migration.md`, F5).
- **Managing files in File Explorer's shared interface**, on both clients: a folder's page
  creates a folder, renames it and deletes it; a file's page renames and deletes it. A delete
  asks first, and a rename or delete returns to the folder, which reloads. They use the same
  routes and Locked Folder guard as the web page, and a drive's root can be neither renamed nor
  deleted (`docs/archive/file-explorer-migration.md`, F4). The rename route now also answers with the
  renamed entry's folder.
- **A file's page in File Explorer's shared interface**, on both clients: a file's row opens its
  size, date, type and folder, a preview for a picture, and **Open**, **Download** and **Share**.
  Open is **UI contract 1.2's `open` on a download**, for any Satellite: Mission Control opens
  the file in a new tab, the app hands it to whichever app on the phone views that kind of file
  (`docs/archive/file-explorer-migration.md`, F3).
- **Large folders in File Explorer's shared interface**, on both clients: a folder's folders and
  files arrive 200 at a time as you scroll (or with "Show more"), with the folder's totals
  ("250 folders, 10,000 files"); the server reads only the rows it sends. Through **UI contract
  1.2's `more` on a list**, the same paging as a media-grid's: any Satellite's long list can use
  it (docs/archive/file-explorer-migration.md, F2). On Android such a page is a virtualized list, so
  scrolling through 10,000 files no longer stalls it (F2b).
- **File Explorer on Android**, read-only for now: the locations with their free space and the
  machine's total, then each folder's folders and files, with Up and back. It is File Explorer's
  first shared interface (`ui.json`, UI contract 1.2), drawn by the app's shared screen with no
  app change. Mission Control keeps File Explorer's own page by default and offers the shared one
  in Developer Mode while it catches up (`docs/archive/file-explorer-migration.md`, F1).
- **Group Photos' Library by camera, or not at all**, on both clients, as Photo's own web page
  did: a "Group by" choice (Month, Camera, All) above the grid. Only Photo changed (its
  `gallery?group=` and `ui.json`). **UI contract 1.2's offline pages** may now depend on a
  choice's state - the app keeps one copy per value, so the Library stays available offline in
  every grouping - but still never on a search's text.
- **Swipe between photos in the shared web viewer** on a touch screen (a phone's or a tablet's
  browser), as Photo's own page did: a deliberate one-finger sideways swipe; a tap, a scroll or
  a pinch moves nothing, and a swipe on a video stays the player's.
- **Download and share a photo or video** from every viewer of Photos' shared interface, on
  both clients: the file itself, fetched with your session. The web saves it, and shares it
  where the browser can share files; the app saves it to Downloads (Android 10 and later) or
  opens the share sheet with the file. Photo's own Android viewer now shares the file too,
  instead of a link nobody else could open. Through **UI contract 1.2's `download` and `share`
  actions** (one file at a time) and a viewer limit of 8 actions instead of 6.
- **A heart on each photo in Photos' shared interface** (Library, Search, an album), on both
  clients: tap it to add a favourite, and the filled heart shows and removes one, as Photo's
  own screens did. Through **UI contract 1.2's tile quick actions** (`quick`): up to 2 entries
  shaped like the viewer's actions, the first visible one drawn in the tile's corner.
- **The Locked Folder is a folder in Photos' Albums**, with a lock for its cover, right after
  Favorites, on both clients; it replaces the button below the albums and still opens the
  Locked Folder's own screens behind its PIN. Photo adds the tile only while a `media.vault`
  provider is there, and says nothing about what it holds.
- **UI contract 1.2: tile icons and per-item tile actions.** A media-grid item's `icon` (from
  the shared set) is drawn when it has no image, and `open` gives a tile the first of up to 4
  `{action, visible}` entries that holds for its item, skipping one the client can't run there.
- **UI contract 1.0** (`docs/reference/ui-contract.md`). A Satellite can describe its interface in a
  `ui.json`, using pages, navigation and 11 blocks bound to its own routes' data, and get a
  page in Mission Control and a screen in the Android app with no client code of its own.
  Each client renders it with its own components; neither runs code it receives.
- **Satellite capabilities.** A Satellite declares what it offers others under `[provides]`.
  File Explorer provides `files.browse`, used by the shared `file-browser` block and by
  Mission Control's folder picker, which no longer looks for File Explorer by name.
- **Catalog and rediscovery.**
  - `GET /api/catalog` lists every capability's providers.
  - `GET /api/satellites` adds `catalog_revision` and, for each Satellite, `icon_name`,
    `provides` and `ui`.
  - `GET /api/satellites/<name>/ui` serves the document with an ETag.
  - A **Rediscover** button (`POST /api/catalog/rediscover`) re-reads that metadata from disk
    without loading code; a new Satellite folder is reported and loads at the next restart.
- **Icons on Android** come from each Satellite's `icon_name` (shared icon set).
- **Shared contract tests** (`contracts/ui/`): the Engine, Mission Control and the Android app
  check the same vocabulary and fixtures. `test_client_modularity.py` fails when generic
  client code names a Satellite.
- **Showcase** example Satellite (`examples/satellites/native/showcase/`), using every block.
- **UI contract 1.1** - only additions, so every 1.0 document still works:
  - blocks `chart` (time series, or bars), `table`, `choice` (a segmented control over page
    state), `status` (a dot and a word) and `code` (JSON, with Copy);
  - `detail` on fields and metrics, `trend` (a sparkline) and `action` on metrics, `tone` on
    list items, the `eyebrow` text style;
  - page `state`, named `sources` and the `dashboard` template; a document `header`;
    developer-only navigation;
  - `widgets`, summaries a client shows on Home;
  - formats `bitrate`, `byterate`, `time`, `date`, `datetime` and `relative`, and the same
    formatting in the Engine (`format_value`) for Satellites that build text;
  - a 1.0 document that uses a 1.1 feature is refused, so it always declares what it needs.
- **Status is drawn by the shared renderers.** Its interface is now `ui.json` (with a `view`
  route that shapes its snapshot for display) on Mission Control and Android, at parity with
  its previous screens - see "Status's migration" in `docs/satellites/status.md`. Its previous
  page and screen remain for one release: in Developer Mode on the web, and for servers older
  than this one on Android.
- **`audio.library` capability (v1).** Music provides it from its existing routes, so any client
  or Satellite can find an audio library through `GET /api/catalog` without naming Music. A
  capability may now have optional operations, and an operation its version doesn't define is
  refused. The reserved client capability `media.audio-playback` is now `media.audio`. See
  `docs/reference/media-audio.md`.
- **Android: one shared audio player.** The player, its queue, effects, downloads, Connect and
  the floating player UI moved to `mobile/src/media/` (the AudioHost). It plays from the
  catalog's `audio.library` provider, with Music's routes as the fallback on older servers.
  Music also declares `audio.session`, its queue, history, radio, preferences, likes and
  Connect. Nothing about playback changes for listeners.
- **`audio.session` capability (v1).** The playback session beside an audio library is now in
  the shared vocabulary: `queue` is required; `history`, `radio`, `preferences`, `favorites`,
  `stream` and `connect` are optional, and the Engine checks declarations like any other.
  The Android player sends nothing for an operation a provider doesn't offer.
- **Mission Control: one shared audio player.** The player, its queue, effects, Media Session,
  Connect, the floating bar and the top-bar disc moved to `mission_control/media/`, started by the
  shell after sign-in. It plays from the catalog's `audio.library` provider, so the bar, disc and
  saved queue are there on every page and after a reload, before Music's page is opened. Music's
  page keeps its library views and adds its track menu and links to the player.
- **UI contract 1.2: the `play` action.** `{"play": {"search": ...}}` plays what the catalog's
  `audio.library` provider finds, through the client's audio host. Both clients now offer the
  `media.audio` client capability, so any Satellite can play audio without naming the one that
  provides it.
- **Scalable media gallery: server paging and Android virtualization.** A media-grid can page
  through its provider (`more`, with the provider's own cursor): one page at a time, stale pages
  dropped, loading and error states with retry, a refresh that reloads as many pages as were
  loaded, and a selection and viewer that work across pages. On Android a grid that is a page's
  main content is now a virtualized list (memory measured flat at about 130-200 MB while
  scrolling through thousands of items on the emulator); the web draws the grid in chunks the
  browser skips off screen. A map can load what is on screen (`viewport`), with the provider's
  own clusters. Photo's lists take `limit` and `cursor` (stable keyset paging; without them they
  answer everything, as before), its map answers by area with bounded clusters, and its
  `media.gallery` list pages for the picker.
- **UI contract 1.2: `search` and `map` blocks.** A search field bound to page state (results
  reload as the person types, and the field keeps its focus), and located items on an
  interactive map with clusters that stay a handful of markers for thousands of items, opening
  the shared viewer. Each client draws the map it already had (Leaflet and OpenStreetMap on the
  web, react-native-maps on Android): no new map service or key.
- **Photo's shared Search and Map (preview).** Photo's `ui.json` adds Search (file name, camera,
  lens, date and album names, with a Photos/Videos filter) and Map pages, bound to new
  read-only `gallery/search` and `gallery/map` routes. Photo's own page and screens remain the
  default.
- **A reusable media picker (UI contract 1.2's `pick` action).** Any interface can let a
  person choose images or videos, one or several, from whichever Satellite provides the new
  `media.gallery` capability, through the client's picker (`media.picker`, on both clients:
  the shared media-grid with confirm and cancel). The route gets references with the
  provider's identity, never paths. Photo provides `media.gallery` (its active library only,
  never the recycle bin or the Locked Folder), and its shared Album page's "Add photos" uses
  the picker.
- **UI contract 1.2: the `media-grid` block and a shared media viewer.** A grid of images and
  videos from a Satellite's own routes: groups, responsive columns, 60 tiles at a time as it
  scrolls, video badges, loading and error states, a selection with the document's actions,
  and a full-screen viewer (image, video playback, details, actions). Drawn by both clients'
  shared renderers; nothing in it is specific to Photo.
- **UI contract 1.2: preview documents.** `"preview": true` keeps a Satellite's own page or
  screen as the default and offers the shared interface in Developer Mode, while a migration
  reaches parity.
- **Photo's shared Library and Albums (preview).** Photo's new `ui.json` draws its library,
  albums, album pages and recycle bin with the shared gallery, bound to new read-only
  `gallery` routes. Photo's own page and screens remain the default; search, map, import,
  sync, settings and the Locked Folder stay there.
- **UI contract 1.2: `image` and `media-list` blocks.** Images from a Satellite's own routes,
  loaded with the client's session, with sizes, shapes, a loading placeholder and an error
  state; and rows with a thumbnail, title, subtitle, metadata and any action. Drawn by both
  clients' shared renderers; no Satellite uses them yet.
- **Home widgets.** Home on both clients draws every Satellite's widgets; neither names Status
  any more (the Android app keeps its Status card for older servers).
- Mission Control's charts, meters and sparklines, and the app's column chart, meter, bars and
  sparkline, are shared components now (`mission_control/ui/charts.js`,
  `mobile/src/components/charts.tsx`).

### Changed

- **Older interfaces removed.** StarCore now runs only on the latest version, so the code kept
  for older servers and the Alpha app is gone: the `mobile` Satellite route and its
  `mobile_ui` flag, the app's fallback icons and assumed audio provider, and Status's own web
  page, Android screen and Home card (its `ui.json` is its only interface, on both clients).
  An older app no longer works with this server, and this app no longer works with an older one.
- **Favorites is pinned at the top of Folders** in Photos' shared Albums page, on both clients,
  instead of sitting in a group of its own. Only Photo's server changed (`gallery/albums`).
- **UI contract 1.2: offline pages.** A page with `"offline": true` is kept by the Android app
  to show while StarCore can't be reached: its data and the first pages its media-grid loaded,
  per server, session, Satellite and collection, with the usual offline notice, and live again
  as soon as StarCore answers. Bounded (12 collections per server, 512 KB each, 7 days), never
  holding a token, URL or image, and forgotten after any action on the Satellite, on a 401/403,
  on sign-in, sign-out and server removal. Photos' shared Library, Albums and album pages use
  it; Photo's own screens forget it when they delete a photo or move one to the Locked Folder.
  Mission Control keeps nothing.
- **UI contract 1.2: the `secure` action.** In a media viewer's or selection's actions,
  `{"secure": {"capability": "media.vault", "operation": "move_in"}, "item": "$.id"}` runs one
  protected operation on the items, behind the client's own unlock prompt, as one request for a
  whole selection. Only the operations the vocabulary's `secure_operations` lists are allowed
  (so far `media.vault` / `move_in`), only on the document Satellite's own `media.gallery`
  items (the Engine now validates a document against its Satellite's `[provides]`), and with no
  route, prompt or PIN field of the document's own. Contract fixtures cover each rule.
  Mission Control draws it (`mission_control/ui/secure.js`): its own PIN prompt asks for a
  single-use grant for exactly the items, one prompt and one request for a whole selection,
  partial results reported as partial, and the control hidden when no provider can run it.
  The Android app draws it too (`mobile/src/satellites/ui/secure.ts`): the composition root
  registers the Locked Folder's own unlock screen as the prompt for `media.vault`, so the PIN and
  fingerprint unlock ask for a grant instead of opening the vault; what moved is forgotten from
  every session's offline copies and evicted from the image cache. Photos' shared interface
  offers "Move to Locked Folder" in the viewer (Library, Search, Map, an album) and on a
  selection (Library, an album).
- **Photos opens in its shared interface by default** (M6 of the Photos parity audit). Its
  `ui.json` is no longer a preview, so Mission Control and the Android app draw Photos with the
  shared blocks. Photo's own page and screens stay until it is validated: in Developer Mode on
  the web (the button beside the title) and in the app ("Own screen (previous)" on Photo's card in
  Satellites, the reverse of the preview's pill), and for the released Alpha app, which ignores
  the document. `#/satellite/Photo/LockedFolder` keeps opening Photo's own page.
- **Moving into the Locked Folder without opening it (server).** An unlock can ask for a
  single-use grant for one move instead (`for: {operation: "move_in", items}`): bound to the
  session, the exact items and 60 seconds, used up by the first `move_in` whatever its outcome,
  and never an unlock, so the vault stays locked and nothing needs locking again. `move_in`
  takes references (`{provider, capability, id}`), which the Engine resolves through the
  `media.gallery` provider it knows (`starcore/capabilities.py`) and checks again at the moment
  of each move. Photo's `media.gallery` gains an optional `resolve` operation, and the Locked
  Folder provides `media.vault`, with no operation that lists or reads the vault. Photo's library
  now refuses to remove a binned photo for a move, under one lock with binning and restoring.
- **Offline pages keep only what they show.** The app keeps only the fields a page's blocks
  bind, and never a field the page names in `"offline": {"omit": [...]}`, at any depth. Photo
  omits each item's GPS location and its folder on the server, which the first version kept in
  the phone's unencrypted app storage. That store (`starcore_ui_offline:v1`) is removed when the
  app starts, for every server; the new one is `v2`.
- **The shared media viewer zooms, and media-grids take the person's own size.** On Android an
  image in the viewer pinches to zoom and, zoomed, pans with one finger or zooms back on a
  double tap, without taking the swipe between items; it is Photo's own zoomable image, now
  shared (Photo's viewer keeps its two-finger pan). A media-grid's thumbnail size changes with a
  pinch on Android (Photo's own pinch, now shared) and a small, medium and large pill on the
  web, remembered per server, Satellite and grid, keeping the scroll position, selection and
  paging. No contract change. On Android a grid that reaches its end while a page is arriving
  now asks for the next one at once, instead of waiting for the next scroll.
- **UI contract 1.2: the `own` action** opens a Satellite's own interface (its `page.js`, its
  native screens) at a section it names, from the shared interface - the bridge to what stays
  native during a migration. It reaches no route; a client without an own interface hides it,
  and Back returns to the shared interface. Photos' shared Albums page used it for "Settings
  and phone sync" and "Locked Folder", which opened Photo's own screens with their PIN and
  permissions unchanged, until P1, L8 and S0 replaced or removed them. `#/satellite/Photo/LockedFolder` keeps opening Photo's own page while
  Developer Mode shows the shared interface.
- **Photos' shared interface (preview) moves closer to parity**: an "Import from a folder" page
  (check a server folder, then import it, through the existing `scan` and `import` routes, which
  now also answer with a readable `message`), the days each item has left in the recycle bin,
  and albums in their own order instead of newest first. Photo's own page and screens are
  unchanged and remain the default.
- The shared renderers no longer call a page "offline" or "not answering" when StarCore answered
  with an error: the Android notice says "Not refreshed" and the web one "This page could not be
  refreshed", keeping "Offline" for when StarCore can't be reached.
- Mission Control's files and Satellite assets are served `no-cache` with an ETag (revalidated)
  instead of `no-store`.
- The Android Satellites list refreshes when you return to it.
- A Satellite with both a `ui.json` and a `page.js` gets the shared interface on the web; its
  `page.js` is the fallback, and Developer Mode can switch between them.
- The shared renderers pause while a browser tab is hidden or the app is in the background,
  keep the last data (dimmed, with its age) when a refresh fails, and offer a retry when the
  first one does.

### Fixed

- **The Android player opens on a track from a Liked Songs page, and a long choice scrolls.**
  Music's shared track rows left out their quality, so the full player closed the app when it
  opened on one of them; the rows keep it, and the player and its Info panel no longer need a
  track's quality, format or artists. A choice with more options than fit (Your Library's seven
  tabs) scrolls sideways, like Mission Control's, instead of shrinking its labels. Needs a new
  APK.
- **The Android sleep timer stops playback with the screen locked.** React Native suspends
  its JS timers while the app is in the background, so a sleep timer set for some minutes
  never fired with the screen off, and a resume made from the lock screen, or the stream's
  retry after an error, waited for the app to come back. The player's timers now run on a
  native one-shot timer (`StarCoreTimer`) that keeps running in the background; Jest and other
  platforms keep `setTimeout`. Needs a new APK.

- **The Android player plays on into the next track, and a new list plays.** Since it began
  following pauses made outside the app, it stopped at 0:00 when the queue moved on, or when a
  list was played while it sat paused. The native player reports that it stopped before the
  end or the loading that explains it, so the app took the end of a track (or the switch to a
  new one) for a pause; pausing an ended native player then made it report the end twice
  more, which skipped a track. A stop now counts as a pause only when the native player then
  reports it is still ready, which works with the screen locked too, and a repeated end is
  ignored.

- **The Android player follows a pause or a resume made outside the app.** The lock screen,
  the media notification and a headset button drive the native player directly, and the app
  kept showing it as playing (and saved it so) after such a pause. The AudioHost now listens
  to the native player's own playing state and takes a stop during steady playback as a
  pause, never one while a track loads, seeks or ends. The lock-screen position reading 0:00
  after a pause did not reproduce: it was the end of the queue, where the player rightly goes
  back to the start.

- **A web page or drawing opened from a Satellite can no longer act as you.** An HTML, SVG or
  XML file opened in a browser tab (File Explorer's Open) ran on Mission Control's own origin,
  with the session. The Engine now sends such files sandboxed, and never lets a browser guess a
  file's type (`docs/reference/api.md`).
- **File Explorer lists large folders about 13 times faster.** A folder of 10,000 entries took
  about 6 seconds on Windows: each entry was read from disk three times and the Locked
  Folder's path resolved again for it. It now reads the folder once (`os.scandir`) and resolves
  that path once per listing (about 0.4 s); what a listing returns is unchanged.
- **Shared pages of photos or a map use the screen's width on the web.** Every shared page
  except a dashboard was held to 880 px, so Photos filled half of a 16:9 screen. A page with a
  media grid or a map now spreads it across the page, as wide as Photo's own page; its text,
  forms and buttons keep the reading width. No document needs to change.
- **The shared viewer on the web shows the whole photo.** A photo taller than the screen
  (a phone's portrait shot on a 16:9 monitor, say) kept its own height and was cropped by the
  viewer's frame; it is now fitted inside it, whatever its shape.
- **A media-grid selection on the web no longer acts on items from a cancelled selection.**
  Cancelling kept the cancelled items in the selection's memory, so the next selection's action
  (Move to bin, say) also ran on them. A selection's action now acts only on what is selected.
- **The Locked Folder locks again after a failed move from Photos on the web.** A move that
  failed after the PIN (encryption running, a full disk) left that browser session unlocked
  until the time limit; it now locks again whatever the outcome, and a lock that can't be sent
  says when the vault locks by itself instead of reporting success.
- On Android, a Satellite screen's notices now appear above the floating player instead of
  behind it.
- Mission Control's "Sleep timer: end of this track" now stops playback when the track ends,
  also with gapless playback or a crossfade, which used to move straight into the next track.
  While it is set, no next track is lined up.

## 0.1.0-alpha.1 - 2026-11-04

The first Alpha: a stable, reproducible checkpoint of the Engine, Mission Control, the native
Satellites and the Android app, deployed on a Linux server behind HTTPS. It is for testing by
the people running it, not a feature-complete 1.0 - see "Known limitations" in
`docs/releases/v0.1.0-alpha.1.md`.

### Included

- **Engine** - Satellite discovery and lifecycle, TOML configuration with automatic defaults,
  the typed CLI (interactive, and one-shot against a running StarCore), Mission Control's API,
  single-administrator authentication with 7-day sessions.
- **Mission Control** - the StarCore design language across Home, Satellites, Configuration
  and every Satellite page; Developer Mode as a visibility preference.
- **Satellites** - Music (library, playback, queue, playlists, Connect between devices),
  Photo (library, albums, favorites, map, thumbnails, phone backup), Locked Folder (PIN,
  encryption at rest, persistent lockouts, recovery key), File Explorer, Status (health and
  history) and the Docker link Satellite.
- **Android app** - multiple servers, sign-in with optional biometric unlock, Home, Satellites,
  Music, Photos with Locked Folder, Status, Developer Mode.
- **Linux deployment** - `deploy/linux/install.sh`, a hardened systemd unit and the nginx
  HTTPS site (`docs/guide/deployment.md`, "Linux server (systemd)").

### Added in this release

- One version source: the top-level `VERSION` file, read by the Engine at runtime and by the
  Android build. Build number, commit and date come from Git; nothing is hard-coded.
- About sections with version, channel, build, commit and build date: Mission Control
  (Configuration > About, plus a version label at the bottom of the sidebar) and Android
  (Settings > About, showing the app and the connected Engine separately, plus a version line
  at the bottom of Settings). Both have **Copy build info** for bug reports.
- The Engine logs its version at startup: `StarCore 0.1.0-alpha.1 (alpha, build N, <sha>)`.
- Signed, standalone release APK (`mobile/scripts/build-release.ps1`): JS bundle embedded,
  signed with a release key kept outside the repository, verified with `apksigner`,
  `versionCode` derived from the version so updates install in order.
- Release, signing, backup and rollback documentation (`docs/project/releasing.md`).

### Security

- **A fresh install can no longer be claimed through a reverse proxy or from the LAN.**
  Before the administrator exists, the API answers only a direct client on the server itself;
  everyone else sees just the setup screen, which requires a one-time setup code printed in
  StarCore's startup output. Guesses are throttled.
- **Sign-in throttling is per real client behind the proxy.** It uses the `X-Real-IP` nginx
  sets (believed only from the same machine), so one client's failed guesses can no longer
  lock everyone out.
- The CLI bridge (`/api/cli/run`) refuses any request a proxy forwarded, in addition to nginx
  blocking every `/api/cli` path variant.
- nginx site: 2 GB uploads, unbuffered streaming, `Secure` session cookie, HSTS.

### Changed

- The Android app assumes `https://` for a public host name typed without a scheme (a LAN
  address, `localhost` or `host:port` still defaults to `http://`).
