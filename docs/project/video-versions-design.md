# Design: lighter versions of Photos' videos, and a quality choice in the player

Status: **implemented** (2026-11-30), on both clients, after the owner's approval the same day;
the plan was `docs/project/video-versions-plan.md`. What is left is in
`docs/project/remaining-work.md` ("Lighter video versions"). Contract change 21 of UI contract 1.2
(`docs/reference/ui-contract.md`).

## Intent

On mobile data, a video from the Photos library takes a long time to start, often stops in the
middle, and uses a lot of data. On Wi-Fi it starts a little slowly but plays through. The
original file is too heavy for a mobile connection: a phone records 1080p at about 17 Mbit/s and
4K at about 45 Mbit/s, while a mobile link often holds a few Mbit/s, so playback catches up with
what has been downloaded and stalls.

The fix the owner chose: the server prepares lighter copies of each video in advance, and the
player offers a choice of quality, with an **Auto** setting that picks a light copy on mobile
data and the original on Wi-Fi. This is for the owner's own library, on Mission Control and on
the Android app, with the same behaviour on each (parity).

## Goals

- Every video in the Photos library gets two lighter **versions**, 720p and 480p, made in the
  background by FFmpeg after the video enters the library, and for the videos already there.
- A version starts quickly (its index at the start of the file), plays at a steady, capped
  bit rate and seeks like the original (served with Range, as every file is).
- The viewer offers **Auto, Original, 720p, 480p** in a pill-shaped control while a video is
  shown. The choice is remembered on that device. Auto is the default.
- Auto plays the 720p version on mobile data, and the original on Wi-Fi or a wired link.
- A video whose versions are not ready yet plays its original, says so in the control, and
  moves to the front of the queue.
- Switching quality keeps the position and whether it was playing.
- On a server without FFmpeg nothing changes: no versions, no control.

## Non-goals

- Adaptive streaming (HLS or DASH) that changes quality during playback (approach C below).
- Transcoding when a video is played (approach B below).
- Versions for the Locked Folder, for File Explorer, or for any viewer that does not declare
  them. Their videos keep playing the original only.
- Versions for downloads, sharing, "Open" or the phone backup: those keep the original.
- Offline copies of videos on the phone.
- A server-wide or per-user quality setting: the choice belongs to the device, whose network it
  is about.

## Anti-goals

- **No readable copy of a protected video, ever.** A video moved into the Locked Folder must
  not leave a version behind in Photos' storage, and nothing in the Locked Folder is
  transcoded. A version left behind would be a plain-text copy of a sealed video.
- The server must stay usable while it catches up on a large library: transcoding runs one at a
  time at a lowered priority, and never delays a page, a thumbnail or a playback.
- A version never looks worse than it must: never upscaled, never made when the original is
  already as light, never stretched or turned sideways.

## Approaches

- **A. Versions prepared in advance (chosen by the owner).** FFmpeg makes a 720p and a 480p MP4
  of each video in the background, stored next to the library and served like the original.
  Simple, works with both players as they are, and solves the stall on mobile data with a
  fixed, low bit rate. Costs disk space (about a fifth of the originals) and some days of
  background work for an existing library.
- **B. Transcoding live when a video is played.** Nothing stored, but seeking past what has
  been transcoded is hard, the server must keep up in real time for every viewer, and the web
  would need HLS and a library to play it.
- **C. Adaptive streaming prepared in advance (HLS, as video sites do).** Quality follows the
  network during playback. The most comfortable, and the heaviest: segmented versions, hls.js
  on the web, a different player setup on both clients. A can grow into C later if Auto proves
  too coarse.

## The versions

| Name | Short side | Video | Peak (video) | Audio |
| --- | --- | --- | --- | --- |
| `720p` | 720 px | H.264 High, about 2.5 Mbit/s | 3 Mbit/s | the original's, unchanged |
| `480p` | 480 px | H.264 Main, about 1 Mbit/s | 1.2 Mbit/s | the original's, unchanged |

- **The sound is kept identical** (the owner's decision): the original's audio track is copied
  into the version as it is, never encoded again, when it is AAC or MP3, which is what phones
  and cameras record and what every browser and phone plays from an MP4. Any other sound
  (uncompressed in a MOV, the speech codec of an old 3GP, AC-3, Opus) is encoded to AAC, at
  192 kbit/s: a recent FFmpeg would copy some of these into an MP4 that players then can't
  read. *That exception is my call, widened during the build.* A video without sound gets a
  version without sound.

- **Short side, not height**: a portrait phone video's 720p version is 720 px wide. The size
  comes from the displayed size (`videos.probe`, which already applies the track's rotation).
- **Upright**: FFmpeg applies the rotation, so a version carries no rotation tag and both
  players show it as the library's thumbnail does.
- **Capped**: a quality target with a peak (`-maxrate`, `-bufsize` about two seconds), so a
  busy scene cannot exceed what a mobile link holds. The exact encoder settings are the
  builder's, within these figures.
- **Fast start**: the MP4 index goes at the start (`-movflags +faststart`).
- **Not made, and not listed**, when the original's short side is no larger than the
  version's: there is nothing lighter to make. A video that is small enough for neither version
  has none, and the control is not shown.
- **Not made, but listed and ready**, when the original's short side is larger but its own bit
  rate is already within 1.2 times the version's: the version's route then serves the original
  itself. The client needs no special case, and Auto or a fixed "720p" plays the original
  rather than dropping to 480p. *My call, from the builder check.*
- **8-bit 4:2:0**, so every phone and browser plays it. An HDR original (10-bit HEVC, HLG or
  PQ) is tone-mapped to SDR when the server's FFmpeg can (`zscale` and `tonemap`), and
  converted plainly otherwise (colours look flatter). Builder's call how to detect that.
- A side effect worth having: an HEVC original that a browser cannot play gets H.264 versions
  it can.

## Making them (Engine, Photo Satellite)

- **Where**: a folder of their own in the library's storage (the owner's decision), never
  among the originals: `<library root>/versions/<first two hex of id>/<id>-<name>.mp4`, beside
  `thumbnails/`. The file existing is what "ready" means. A version is written to a `.part`
  file and moved into place, as thumbnails are.
- **When**: a video added by any path (import, scan, phone backup) is queued. At start, the
  Satellite queues every video without its versions, **newest first** (by date taken), so
  recent videos are ready first. Opening a video whose versions are missing moves it to the
  front of the queue.
- **How**: one background worker thread, started and stopped with the Satellite (the start and
  stop hooks of `docs/satellites/README.md`). FFmpeg runs with an argument list, never a shell,
  only on a path the index knows, at a lowered priority (`nice` on Linux; below-normal on
  Windows) and with a timeout scaled to the video's duration. One video's two versions are
  made one after the other.
- **Failures**: a video FFmpeg cannot convert is remembered, and tried again after a while or
  when FFmpeg changes, as video thumbnails are (`_thumbnail_failures`). It never blocks the
  queue.
- **Settings** (Photo's configuration, generic defaults):
  - `video_versions` (default on): turns the work and the control off;
  - `video_versions_limit_gb` (default 100, the owner's figure): disk space the versions may use. When it is
    reached, the versions of the videos taken longest ago are removed first, and versions are
    not made for videos older than the oldest one kept. *My call: the newest videos are the
    ones watched.*
  - A video outside the limit lists **no** versions (no control, never "preparing"), and opening
    it does not queue it, so the limit cannot thrash. The status counts only the videos inside
    the limit that need versions ("120 of 340 ready"), and says when the limit is reached.
- **Lifecycle**, under the lock every state change already takes (`_changing`):
  - moving a video to the bin keeps its versions, and restoring it finds them again;
  - erasing it (by hand or past the bin's retention) deletes them;
  - **moving it to the Locked Folder (`remove_moved`) deletes them first**, before the index
    is saved. If one cannot be deleted (on Windows, a file being streamed cannot be), the move
    is refused the way `remove_moved` already refuses a photo binned meanwhile, so the caller
    undoes the vault's copy and the person can try again. *My call, from the builder check: a
    strict rule, since the existing refusal path makes it cheap. The original's own leftover
    keeps today's behaviour.*
  - the worker checks, under that same lock, that the video is still in the library before it
    moves a finished `.part` into place, and deletes the `.part` otherwise, so a version being
    made during a move cannot land after it;
  - at start, the Satellite deletes any version whose id the library no longer has (an earlier
    crash between the two steps).
- **Status**: Photo's status says how many videos have their versions ("Video versions: 120 of
  340 ready"), and keeps its existing note when FFmpeg is missing.

## Serving them

- A new Photo route, `GET versions/{id}/{name}`, with the same checks as `originals/{id}`: only
  an id the index knows, only a known version name, a 404 when the version is not ready. It is
  served with `file_response` (Range, `private, max-age=604800`), as the original is.
- Each video item of the gallery (every listing that already carries `kind` and `duration`)
  gains `versions`: one entry per version that applies to this video, ready or not:
  `{"name": "720p", "label": "720p", "short": 720, "ready": true}`. A video with none has an
  empty list. An image has no `versions`.

## Contract change 21: a viewer's video versions

A media-grid's `viewer` may declare `versions`:

```json
"viewer": {
  "image": "originals/{$.id}",
  "video": "originals/{$.id}",
  "versions": {"items": "$.versions", "video": "versions/{$.id}/{$version.name}"}
}
```

- `items` binds to the shown item's list of `{name, label, short, ready}`; `video` is the route
  of one version, with that version in scope. The exact scope name follows the contract's
  binding rules; `$version` is a placeholder for the builder.
- `video` stays the original. A viewer without `versions`, or an item whose list is empty,
  shows no control: the Locked Folder, File Explorer and every Satellite that does not declare
  it keep today's behaviour.
- The Engine's validator, both clients' validators and the shared fixtures change together, as
  every contract change does.

## The player (both clients)

- **The control**: a pill in the viewer's chrome while a video is shown, reading the current
  choice ("Auto · 720p", "Original", "480p"). Tapping it opens a short list: Auto, Original, and
  each version in the item's list. A version not ready yet is shown but cannot be chosen, with
  "preparing" beside it. The selected entry uses the global accent colour. On Android it sits in
  the viewer's top bar; on the web in `.ui-viewer-top`. Same tokens, no new decoration.
- **Auto**:
  - Android: on a **metered** network, the 720p version if ready, else 480p if ready, else the
    original; on an unmetered one, the original. Metered rather than "cellular", so a VPN over
    mobile data and a phone's hotspot count as mobile data (Android reports a VPN as metered
    when its underlying network is). The app already reads the network for backups
    (`StarCoreSyncModule.kt`, `NOT_METERED`). *My call, from the builder check.*
  - Web: the same rule when the browser says it is on a mobile network or asks to save data
    (`navigator.connection`, where it exists); otherwise the original.
  - The control names what Auto picked ("Auto · 720p"). Auto decides when a video starts, not
    during playback.
- **The choice** (Auto, Original, 720p, 480p) is stored on the device: the app's own storage on
  Android, `localStorage` on the web. A fixed choice that this video lacks falls back to the
  nearest lighter version, then the original.
- **When the original cannot play** (a browser without HEVC, say), the player switches to the
  best ready version instead of showing "This video can't be played here", and the control
  says so. No codec is recorded on the server for this. *My call, from the builder check.*
- **Switching** keeps the position and the play state, and shows the poster frame until the new
  source can play.
- **Accessibility**: the control is a button with its choice in its label; the list is a menu.

## Related: the slow start on Wi-Fi

Measured on the owner's real library (read only, box headers and the index's own figures, a
random sample of 250 of about 3,200 videos), 2026-11-30:

- **Bit rate**: four videos in five have a short side above 720 px (mostly 1080p, some 4K), at a
  median of about 17 Mbit/s and up to 70 Mbit/s. That is the stall on mobile data.
- **Index at the end**: about **three videos in ten** keep their MP4 index (`moov`) after the
  media data, so a player must first fetch the end of the file before it can start. That is the
  likely slow start on Wi-Fi for those videos; the others start with their index first.
- **Size of the work**: the videos above 720 px hold about 18.5 hours in all. Their two
  versions would take about 30 GB (well within the 100 GB default) and roughly a day of
  background work on one worker. Most videos are short (median 12 s, nine in ten under 45 s).

The versions always carry their index first, so Auto on mobile data fixes both. On Wi-Fi Auto
plays the original, and the originals cannot be rewritten (a stored file's name is its content
hash). Whether to do something for the Wi-Fi start (a larger start buffer, or Auto preferring
the 720p version for an original whose index is at the end) is left as a follow-up once the
versions exist, measured then on the device.

## Constraints

- UI contract 1.2 only adds; this is change 21. Shared code and its comments name no Satellite.
- Parity: the same control and the same Auto rule on both clients.
- Nothing personal in the repository: limits and paths are settings with generic defaults.
- No backward compatibility: the owner runs the latest server with the latest app. The Android
  side needs a new APK.
- FFmpeg stays optional, as for thumbnails.

## Left to the builder

- FFmpeg's exact arguments within the figures above, HDR detection, the timeout formula.
- The worker's queue structure, and how the status counts are kept without walking the disk on
  every request.
- The binding scope name for one version in `viewer.versions.video`.
- How the web and Android viewers swap the source while keeping the position.
- The tests: Engine (queue order, skip rules, lifecycle including the Locked Folder move, the
  route's checks), contract fixtures, both clients' choice logic.

## Model and effort

Plan on Fable 5.2, high. Implementation on Opus 5.5, xhigh (Engine worker, contract change
across three validators, two players). The security review of the Locked Folder move and the
orphan sweep on Fable 5.2, high.

## Security review (2026-12-01)

Read: `photo/versions.py`, the FFmpeg calls in `photo/videos.py`, the route in `photo/api.py`,
`remove_moved` and the erase paths in `photo/library.py`, `photo/handover.py` and the protected
store's side of a move, the Engine's check of `viewer.versions` and of a device credential's
routes, and how both clients build a version's address. No vulnerability was found, and nothing
was changed.

**What holds:**

- **The route.** `versions/{id}/{name}` turns into a path only an id the index holds, out of
  the recycle bin, and a name that video gets (`720p`, `480p`): nothing a caller writes reaches
  the file system. It sits behind the same session check as every route of its Satellite, and
  a device credential can't reach it (its routes are an allow-list of its capability's own).
  Answers are `private`, as the original's are.
- **A release to a protected store.** Under the lock every change of state takes, the versions
  go before the record does: those the store knows, any other file of that video in its folder,
  and every half-written one; the FFmpeg at work on it is stopped and waited for. One file that
  can't be deleted refuses the release (`409`), and the store that asked undoes its own copy
  and its seal, so the video is never in both places and never in neither.
- **A version being made.** A finished encode lands under the same lock, and only if its video
  is still in the library and it was not cancelled. An encode that starts in the moment between
  the versions' removal and the record's (a request for the video arriving just then) is stopped
  by the second removal that follows the original's deletion, and could not land anyway. Every
  order of the two threads was followed: none leaves a file.
- **The sweep at start.** It deletes every half-written file, every name that isn't a version's
  and every version of a video the index no longer holds, so a server stopped in the middle of
  a release or an encode leaves nothing past its next start. A file left meanwhile is never
  served: the route needs the record.
- **FFmpeg.** Never a shell. The only input is the library's own stored file, named by its
  digest, read through the `file` protocol alone; the filter and every other argument are
  constants. Only what the library's own reader recognised as an MP4-family video with a size
  ever gets a version, so a playlist or a text file under a video's name is never handed over.
  The process is the same one thumbnails already run on the same files.
- **The clients.** A version's address is built like the original's: each binding URL-encoded,
  the result kept beneath the Satellite (`isSafeRoute` on the web, its twin on Android), the
  session sent as for the original. A choice kept on the device is only ever compared with the
  names the server listed. Labels are drawn as text.

**Known and left as they are:**

- A browser that played a version keeps it in its own cache for up to a week after the video
  left the library, as it does the original and its thumbnail (`private, max-age`). Only that
  browser profile can read it.
- With the Engine's services turned off the worker never starts, so the sweep doesn't run
  either. Nothing left on the disk is served, and a release still deletes its own video's
  files itself.
- On a Windows server, a file still held open by a reader can't be deleted: a version in use
  refuses the release, and an original in use is left as an orphan no listing reaches, as
  before this change. Linux, which production runs, deletes both.
- The thumbnail's FFmpeg call, older than this change, names its input without the `file`
  protocol restriction the new calls have. The library's reader lets only MP4-family files
  through to it, so nothing was found to exploit; aligning it is a small hardening.
