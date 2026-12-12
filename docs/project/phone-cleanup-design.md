# Freeing space on the phone - design

Status: built, 2026-12-12 (contract change 22), checked on the emulator against an isolated
Engine. Plan: [`phone-cleanup-plan.md`](phone-cleanup-plan.md). What the build changed in this
design is in "What the build settled", at the end; the owner's phone and the production server
remain ([`remaining-work.md`](remaining-work.md), section 13).

## Intent

The phone fills up with media that is already safe on the server. The owner wants to free that
space from StarCore: see what takes room on the phone and how much of it is backed up, then
delete from the phone, biggest first, the media the server holds. The owner also wants charts
of the phone's storage over time, on every client.

The phone's backup (`media.sync`, `device.media-sync`) already knows, item by item and by
SHA-256, what the server confirmed. Nothing can delete anything yet.

## Goals

1. A new Satellite capability, **`media.cleanup`**: its provider receives a device's storage
   summary, keeps its history, and says which media a device may offer to delete (its
   **rules**).
2. Its first provider is an **add-on** in a repository of its own. The add-on adds a page
   with charts drawn from existing blocks and settings for the rules. It deletes nothing and
   sees no file name.
3. A new client capability, **`device.media-cleanup`**, held by the Android app alone: the
   app's own screen lists the phone's backed-up media that match the rules, biggest first.
   The person ticks items and Android's own confirmation deletes them.
4. Before deleting, the app asks the **`media.sync`** provider which of those media it
   **holds now**, through a new optional operation `held`. Only media it holds are deleted.
5. After each backup run, the app sends the provider a summary: no file name, only sizes,
   counts and the phone's own folder names.

## Non-goals

- Nothing is deleted in Google Photos or any other cloud: its own storage manager does that.
- No deletion on the server. This is the phone only.
- No automatic deletion. Every deletion is chosen by the person and confirmed by Android.
- No new chart kind: `metric`, `chart` and `table` draw everything below.
- No iOS, and no desktop or web deletion: those clients show the charts only.

## Anti-goals

- **A file deleted from the phone that the server does not hold.** This includes a file only
  in the server's recycle bin, one erased there, or one changed on the phone since it was
  hashed. This is the costliest mistake, and every rule below serves it.
- An add-on, or any Satellite, able to delete a file, choose one, or learn a file's name.
- A Satellite's name in the Engine, Mission Control or the app (`test_client_modularity.py`).
- Deletion without Android's own confirmation dialog.

## Approaches

- **A. Built into Photo**, as part of its Phone backup page: no new capability for the rules
  and the summary, and no add-on warning. This was set aside because the owner wants it kept
  apart, in an add-on.
- **B. An add-on that provides `media.cleanup`, with the deletion in the app (chosen).** The
  add-on owns the charts, the history and the rules. The app owns the list and the deletion.
  Photo owns the answer to "do you hold it?". Each one does only what it can be trusted with.
- **C. A one-off clean-up over USB from a computer.** This is quick, but it cannot be
  repeated and it touches the phone outside the app. It was set aside.

The list of files is the client's own screen, opened by an action, rather than a new block.
That way, file names never leave the phone, and the web needs no renderer for a list it could
never fill. This is the `sync` action and its client screen, used as it is.

## Contract change 22

### `media.sync`: optional operation `held`

`POST {items: [sha256]}` (at most 500) -> `{held: [sha256]}`. A digest counts as held only
when the provider has the media now, in its library. A digest is not held when it is in the
recycle bin, was erased, is unknown, or was moved into a protected store: the opposite of
`check`, because here a wrong "yes" loses a file. (As first designed, media a protected store
called `sealed` counted as held. The security review found that wrong: see "Security review".) The
operation is reachable with the `media.sync` device credential, like the other operations. A
provider without `held` means the app offers no deletion.

Photo: a photo's id is its digest's prefix. A digest is held when the photo is in `_photos`,
not in the bin, **and** its original file exists on disk with the size the library recorded.

The file check is a `stat`, not a re-hash: hashing 500 videos per call would cost too much, and
the library hashed each file when it took it in. A disk that is not mounted, or a file that is
missing or the wrong size, means the digest is not held. (A design call, made after the builder
check.)

### Satellite capability `media.cleanup` v1

It allows device credentials (`device_credentials: true`), limited to these routes:

- `rules`: `GET -> {kinds: ["video"] | ["video", "image"], min_bytes, keep_days}`. This
  controls what the app's screen lists. `min_bytes` is at least 1 MiB (1048576) and
  `keep_days` is from 0 to 365. The app applies these bounds whatever the provider sends.
- `report`: `POST` a device's summary (below) -> `{}`. The provider treats it as input from
  another party: it enforces a size limit and accepts only known keys, each with its type and
  range.

Optional:

- `history`: `GET ?device= -> {devices: [{id, name, last_report}], ...}` holds what the page's
  charts bind to, and the devices for its dropdown. It is the provider's own shape, since only
  its own `ui.json` reads it, and it is refused to a device credential.

A provider keys each device by the opaque id of the credential that sent the report
(`AuthStore.caller`), never by the name the device gives, which is only a label. This is how
Photo keys its backups. StarCore has one account, so there is no per-person filter. A provider
stamps a report with its own clock, never the device's. (Design calls, made after the builder
check and while planning.)

The summary:

```json
{"device": "<the device's name>", "at": 1797000000,
 "storage": {"total": 128000000000, "free": 30000000000},
 "media": {"video": {"backed_up": 41200000000, "not_backed_up": 2100000000},
           "image": {"backed_up": 12800000000, "not_backed_up": 300000000}},
 "folders": [{"name": "Camera", "bytes": 38000000000, "backed_up_bytes": 38000000000}],
 "reclaimable": {"bytes": 23400000000, "count": 61},
 "freed": {"bytes": 0, "count": 0}}
```

- `storage` and `media` cover the whole phone. `not_backed_up` includes the folders kept out
  of the backup. The app needs a sum by kind across MediaStore for this, a single query with no
  file name kept.
- `folders`: the 20 largest of the folders **chosen for backup**, by their display name. The
  folders kept out of the backup appear as one row, `{"name": null, ...}`, which the page
  names "Other folders (not backed up)". A folder the person chose to keep out never has its
  name sent. (A design call, made after the builder check.)
- With partial media access, Android shows only the media the person picked, so every figure
  covers only those. The page says so when the app reports `"partial": true`.
- `reclaimable`: what matches the rules among the items the index marks as done, as an
  estimate (the screen checks `held` again).
- `freed`: what this app deleted since its last report.
- "Backed up" means the index's done state. The summary never holds a file name, URI or
  digest.

### Client capability `device.media-cleanup`, opened by the `sync` action

- **The action.** `{sync: {capability: "media.cleanup"}}` opens the client's own clean-up
  screen, for the document's own Satellite, which must provide `media.cleanup`. No new action:
  the `sync` action already opens "the client's own screen for a capability" (the backup, the
  tracks kept on the phone), with the checks this needs - the document supplies no list, route
  or text, and it is refused in a selection. The vocabulary's `sync_capabilities` gains
  `media.cleanup -> device.media-cleanup`. (A design call, made while planning.)
- **On clients without the capability.** A client without `device.media-cleanup` hides the
  control. Mission Control and the desktop app say nothing more, and the page's text says the
  list is in the Android app.
- **What changes together.** The vocabulary, the Engine's validator, both clients' contracts
  and the shared fixtures change together, as for every contract change. The register gets
  row 22.

## The app (Android)

**The summary.** It is **off by default**. The first time the clean-up screen opens, it offers
a switch, "Send a storage summary to the server (sizes and folder names, never file names)",
which stays on the screen afterwards. Turning it on creates the app's device credential for
`media.cleanup` (`POST /api/auth/devices`). Turning it off deletes that credential.

While it is on, the app builds the summary at the end of each backup run (`SyncRun`) from its
index, one MediaStore sum and `StatFs`, and sends it with that credential, at most one an hour.
`freed` is kept until a report succeeds. Any other failure is dropped, and the next run sends a
fresh summary.

The clean-up screen works without the summary: the list and the deletion need only `rules`,
read with the person's session, and `held`.

**Android version.** Deletion is offered from Android 11 (API 30, `createDeleteRequest`). On an
older phone, the screen says that deletion needs Android 11, and the summary still works.

**The screen** (opened by the `sync` action):

1. It reads `rules` and lists the index's done items, under these conditions:
   - their kind is in `kinds`;
   - their size is at least `min_bytes`;
   - they were taken more than `keep_days` ago;
   - their MediaStore version (size, modified, generation) is still the one they were
     hashed at.

   Items are sorted by size, with name, size, date and a thumbnail. The total of what is
   ticked shows at the bottom. Nothing is ticked at first, and "Tick all" is offered.
2. On **Delete from this phone**, the app asks `held` for the ticked digests and drops every
   item not in `held`. It says how many were dropped and why: "not on the server any more", or
   "changed since it was backed up".
3. It calls `MediaStore.createDeleteRequest` for what is left, so Android shows its own
   confirmation. It does not use `createTrashRequest`: Android's bin keeps the space for 30
   days, which defeats the purpose.
4. On confirmation, the app removes the deleted items from its index, adds them to `freed`, and
   shows the space gained. On refusal, nothing changes.

A deleted item that MediaStore no longer lists is already handled by `reconcile`. It must not
be sent again: the index forgets it, and the server keeps it.

The screen uses the shared layout: `FloatingPlayerInset`, the tokens, and pill controls.

## The add-on (its own repository)

It lives in a new local repository beside StarCore's, `starcore-phone-cleanup` (name "Phone
Cleanup", installed as `phone_cleanup`: the Engine names an add-on's folder from its name), with
no remote. Its layout and its tests follow
MusicOrganizer's: the Satellite in `satellite/`, unit tests with stubs for the Engine's request
and caller, and a zip built from `git archive HEAD:satellite`. StarCore's own tests do not need
it: they use a small `media.cleanup` provider in the shared fixtures, for the contract and for
`_device_may_reach`. The plan covers both repositories. (Design calls, made after the builder
check.)

This is a native add-on that provides `media.cleanup`. It is installed from a `.zip`
(`docs/satellites/README.md`, "Add-ons"). Its data, kept in `addons/data/<folder>/`:

- the summaries per device for 90 days: the last one of each hour, and the last one of each
  day after 7 days;
- the rules, as settings: `kinds` (default `["video"]`), `min_bytes` (default 100 MB) and
  `keep_days` (default 30).

Its page, from existing blocks, for the device that reported last, or the one picked in a
list of the devices under the charts (a `choice` takes fixed options only, so the list opens
the same page with the device as a param):

| What | Block |
| --- | --- |
| Phone storage, used of total, warn above 85 % and danger above 95 % | `metric` with `max` and `tone` |
| Reclaimable: bytes and count, under the rules | `metric` |
| What takes room: video and image, each split into backed up and not | `table`, a bar per row |
| Free space, last 30 days | `chart`, `columns` |
| Space freed per week, last 12 weeks | `chart`, `columns` |
| By folder: size and the share backed up | `table`, a bar for size, a `tone` for the share |
| Choose what to delete | `button` with the `sync` action for `media.cleanup` (Android only) |

## Security

- **Deletion has three locks:**
  - the server says `held` right before (in its library now: not its bin, and not a protected
    store, see "Security review");
  - the item is unchanged since it was hashed;
  - Android asks.

  The add-on controls none of them. Its rules only narrow or widen a list the person still
  ticks.
- **The summary.** It holds sizes, counts and folder names, never a file's name. The provider
  checks it as untrusted input.
- **The credential.** The `media.cleanup` device credential reaches `rules` and `report`
  only, like every device credential (`_device_may_reach`).
- **`held` answers little more than `check` already does**, to the same caller: for a digest
  the caller already has, whether the media is still in the library.
- **The add-on warning.** The page carries the add-on warning as any add-on does. A hostile
  add-on could at worst lie in its charts or set rules that list more. It still could not
  delete anything.

A security review came after the build, as for every change that deletes: "Security review",
at the end.

## Constraints

- Satellite-agnostic: the Engine, the app and Mission Control name `media.cleanup` and
  `media.sync`, never Photo or the add-on.
- Nothing personal in either repository: no phone model, folder names only as examples.
- Needs a new APK. The server must have Photo with `held` and the add-on installed.

## Left to the builder

- Batch sizes for `createDeleteRequest` and `held` (within the 500 limit).
- The screen's exact layout within the tokens, and its empty and error states.
- How the add-on stores its history (one JSON file is enough at this size).
- The page's wording.

## What the build settled

Calls made while building, where the design said otherwise or said nothing.

**The app.**

- **The list never writes to the backup's index.** The screen scans MediaStore and keeps the
  index's done items whose size, date and generation are the ones they were indexed at
  (`CleanupRules.current`, tested on the JVM). Reconciling the index from the screen, as the
  design implied, could mark an item done after a running backup had reset its digest.
- **Only what was listed can be deleted.** The module remembers the last list it gave the
  screen, with each item's digest; `delete` takes ids of that list and nothing else. The
  screen itself never holds a digest.
- **`held` is asked with the backup's own credential, on the backup's own origin and
  Satellite.** The screen passes only the route. An answer counts only for the digests that
  were asked, and one failed call deletes nothing.
- **Limits.** A list holds the 2000 largest files (its count and size are of all); one
  confirmation deletes at most 500; the screen ticks no more.
- **After an accepted deletion** the module scans again: what the phone no longer has is what
  counts as freed, and those rows leave the index.
- **The summary** goes after a backup run, when it is turned on, and after a deletion, at most
  once an hour. "Backed up" in it means done and unchanged. Its switch shows once a backup is
  set up; a credential the phone could not keep is revoked at once; signing out revokes it.
- **A run that is turned away never replaces another** (after the final review): it comes back
  as a work of its own, since replacing a unique work stops it, and the run it waits for could
  be that very work.
- **Rules are videos, and photos when the provider lists them**: never photos alone, as the
  vocabulary says. An answer that is not an object lists nothing.
- **One backup run at a time for a server** (`RunGate`). The emulator run found the periodic
  run and the one asked for starting together and sending the same files; an item one of them
  had to hash again was marked done by the other, without its digest, and such an item is
  never offered. A run that finds another going comes back a minute later, and an item done
  without a digest is hashed and asked about again.
- **A Satellite's name may hold spaces** in the app's sync rules: it is encoded in the path.

**The add-on.**

- **Its page.** The entry page can't take params, so the list of phones opens a second page,
  `device`, with the same blocks (a test keeps them equal). A table's bar binds its `max`
  inside the row, so each row carries the largest value. Settings is a tab.
- **What it keeps.** Per device: its last summary whole, and one point per report (free space,
  what was freed) for the charts; a thinned-out point takes over what the ones it replaces
  freed. Not every summary whole, which could have reached tens of megabytes.
- **A phone listed twice.** Turning the summary off and on gives the phone a new credential,
  so the add-on sees a new device. A phone's page has **Forget this phone** (a session's
  `POST forget`), and a device silent for 90 days leaves the list. Merging by name was not
  done: a name is a label, and two phones may share one.

## Security review

2026-12-12, on both repositories as built, after the emulator run. Each finding was fixed with
a test that failed first, or ruled on here.

### Found and fixed

1. **Critical: media moved into a protected store counted as held.** The design took the
   store's `sealed` as "the server has it". It is not: a store records the digest of every
   file moved in so that the library never takes it back, and keeps that record when the file
   is deleted there. A phone could then have been told the server holds a file nobody has any
   more, and deleted the last copy. `held` now answers only for the library (`Backup.holds`,
   `test_held_never_counts_what_was_moved_somewhere_protected`); the vocabulary and the docs
   say so. Media in a protected store stays on the phone until the person deletes it there
   themselves. A store that could say "I hold this now" would need an operation of its own.
2. **Important: one odd character in a folder's name cost a phone every summary.** The app
   stripped control characters only; the add-on refused any name that was not printable (an
   invisible joiner inside an emoji, a no-break space, a direction mark), and with it the whole
   summary, each time. The app now cleans names by code point, and the add-on drops what
   can't be shown instead of refusing, so a page still draws plain text only.
3. **Important: a server reached over plain HTTP.** What is deleted rests on the server's
   answer, which anyone on the network could forge there. The screen says so, as the backup's
   does. It does not refuse: a server on the person's own network is a common setup.
4. **Hardening: unchanged, checked last.** The fresh scan that says an item is as it was
   backed up is now read after the server's answer, right before Android is asked, not before.
5. From the emulator run, security-relevant: a credential asked for the summary stayed on the
   server when the phone could not keep it (revoked at once now).

### Asked, and what holds

- **Can a path delete a file the server does not hold?**
  - Only ids of the last list the module gave the screen are taken, under the digest they were
    listed with; the URIs are the module's own.
  - `held` goes to the backup's own origin and Satellite with the backup's own credential;
    redirects are never followed; only digests that were asked count in an answer; one call
    that is not `held`'s own answer deletes nothing.
  - Between `held` and Android's dialog being accepted, the server could still bin the file.
    Android deletes on "Allow", before the app hears of it, so nothing can be checked after.
    Accepted: the window is the time the dialog stays open.
  - A file whose content changed while MediaStore kept its size, date and generation would
    pass as unchanged. Android bumps the generation on every change it sees; hashing every
    ticked file again before deleting would close this at the cost of minutes on large videos.
    Not done.
  - Photo answers by the first 16 hex digits of the digest (its ids), with the file on disk at
    its recorded size. Two different files sharing them is not something that happens by
    accident.
  - A backup made without the permission to read positions holds the files without their
    position: deleting the phone's copy then loses it, for those files. The screen says so
    while the permission is missing (added after the final review); it can't tell for files
    backed up earlier, under another answer.
- **Can a `media.cleanup` provider do more than choose the rules?** Through the contract, no:
  it gets no list, name or digest; its rules are bounded in the app (1 MiB, 0 to 365 days,
  photos and videos); the `held` route comes from the catalog's `media.sync` provider, never
  from it; nothing is ticked for the person. An add-on is still code that runs with the
  server's rights (the warning every add-on carries): a hostile one could change what Photo
  answers from inside the Engine. The contract bounds a faulty provider, not hostile code in
  the same process.
- **What does the `media.cleanup` credential reach?** The provider's `rules`, `report` and, at
  the Engine, `history` (it is one of the capability's operations); the add-on refuses
  `history` to a device itself (tested). Its `forget`, `settings` and `configuration`, and
  everything else, answer 403 at the Engine (`test_media_cleanup.py`).
- **Can a report grow the add-on's data, or put markup on the page?** No: 16 KiB a summary,
  known keys, whole numbers, 21 folders, 80 characters a name, shown as plain text; per device
  one last summary and at most a few hundred small points; 8 devices, each a credential a
  signed-in person made.
- **Does `held` tell more than `check`?** A little: for a digest the caller already has,
  whether the media is still in the library or was binned or erased. It needs a session or
  the backup's credential (401 without).
- **Do logs, the notification or the add-on's file hold a file's name?** No. The app logs
  nothing of it, the backup's notification is unchanged, `reports.json` holds sizes and the
  chosen folders' names. Thumbnails are written to the app's private cache and removed when
  the screen closes.

### Left open

- With two `media.sync` providers on a server, the screen takes the first one's `held` route
  while the backup may be the other's: the call fails and nothing is deleted.
- A protected store that can answer "I hold this now", so that media moved there can be freed
  from the phone too.

## Model and effort

- Plan and security review: Fable 5.2, high.
- Contract change, Photo's `held`, the app: Opus 5.5, high.
- The add-on: Opus 5.5, medium.
