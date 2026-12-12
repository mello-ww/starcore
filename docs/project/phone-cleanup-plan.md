# Freeing space on the phone - implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Android app lists the phone's backed-up media, biggest first, and deletes the
ones the server holds; an add-on draws the phone's storage and keeps the rules.

**Architecture:** Contract change 22 adds `held` to `media.sync`, a `media.cleanup` Satellite
capability and a `device.media-cleanup` client capability opened by the existing `sync` action.
Photo answers `held`. The app (Kotlin package `com.starcore.mobile.cleanup`, screen in
`mobile/src/cleanup/`) owns the list, the deletion and the summary. A native add-on in its own
repository provides `media.cleanup`: rules, reports, history and a page of existing blocks.

**Tech Stack:** Python (Engine, Photo, the add-on; `unittest`), Kotlin (JUnit4 JVM tests),
React Native / TypeScript (Jest), the UI contract's vocabulary and fixtures.

**Spec:** [`phone-cleanup-design.md`](phone-cleanup-design.md)

## Global Constraints

- The Engine, Mission Control and the app name `media.sync` and `media.cleanup`, never Photo or
  the add-on, in code and in comments (`engine/tests/test_client_modularity.py`).
- A file is deleted from the phone only when all three hold: the `media.sync` provider answers
  `held` for its digest right before, the index still has it done and unchanged after a fresh
  scan, and Android's own confirmation (`MediaStore.createDeleteRequest`) is accepted.
- The summary and the rules never hold a file's name, URI or digest.
- `min_bytes` is at least 1 MiB (1048576), `keep_days` is 0 to 365, `kinds` is `video` or
  `video` and `image`, whatever a provider sends.
- `held` and `check` take at most 500 digests a call.
- Files are stored with LF. Check `git diff --stat` before each commit.
- Nothing personal in either repository: no phone model, host, path or domain. Folder names
  appear only as examples ("Camera").
- User-facing strings are plain English, inline, as everywhere in the app.
- One commit per task, in the repository the task names. Never push.
- StarCore repository: `D:\repo\starcore` in this plan's paths is the working copy; the add-on
  repository is a new sibling folder, `starcore-phone-cleanup`.

## Review Focus

1. A file in the server's recycle bin: `check` says known, `held` must not. Test in Task 2.
2. A file changed on the phone after it was hashed (same MediaStore id, new size or
   generation): it must leave the list and never be deleted. Tests in Tasks 3 and 4.
3. The `held` call fails or times out halfway through a deletion of several batches: nothing
   is deleted, not even the batches already answered. Test in Task 3 (`keep`), behaviour in
   Task 4.
4. A provider answering hostile rules (`min_bytes: 0`, `keep_days: -5`, `kinds: ["audio"]`):
   the app's bounds win. Test in Task 3.
5. A summary from another party: oversized, unknown keys, negative or huge numbers, 500
   folders, a name of 10 000 characters. The add-on refuses or trims it. Test in Task 8.

---

### Task 1: Contract change 22 (vocabulary, mirrors, fixtures)

**Files:**
- Modify: `contracts/ui/vocabulary.json`
- Modify: `mission_control/ui/contract.js` (`SYNC_CAPABILITIES`)
- Modify: `mobile/src/satellites/ui/sync.ts` (`SYNC_CAPABILITIES`, `SYNC_VERSIONS`)
- Modify: `contracts/ui/fixtures/documents.json`
- Modify: `engine/tests/test_ui_contract.py`, `contracts/ui/tests/web.test.mjs`,
  `mobile/__tests__/uiSync.test.ts`
- Create: `engine/tests/test_media_cleanup.py`
- Modify: `docs/reference/ui-contract.md`

**Interfaces:**
- Produces, in the vocabulary:
  - `sync_capabilities["media.cleanup"] = "device.media-cleanup"`; the note says the screen
    may be a clean-up screen, not only a sync.
  - `client_capabilities.reserved` gains `device.media-cleanup` (the note describes it: the
    client's own screen that deletes the device's backed-up media).
  - `satellite_capabilities["media.sync"].optional_operations.held`:
    `"POST {items: [sha256]} (at most 500) -> {held: [sha256]}: the digests the provider holds now - in its library with the file on its disk, or moved somewhere protected; never one in its bin, erased, unknown, or that a protected store can't answer for. What a client asks before it deletes its own copy"`
  - `satellite_capabilities["media.cleanup"]`: `versions: [1]`, `device_credentials: true`,
    `operations`:
    - `rules`: `"GET -> {kinds: [\"video\"] or [\"video\", \"image\"], min_bytes, keep_days}: which of a device's backed-up media its clean-up screen may list; a client keeps min_bytes at 1048576 or more and keep_days within 0 to 365 whatever is answered"`
    - `report`: `"POST {device, at, partial, storage: {total, free}, media: {video: {backed_up, not_backed_up}, image: {backed_up, not_backed_up}}, folders: [{name, bytes, backed_up_bytes}] (at most 21; name null for the folders kept out of the backup, together), reclaimable: {bytes, count}, freed: {bytes, count}} -> {}: a device's storage in sizes and counts, never a file's name"`
    - `optional_operations.history`: `"GET ?device= -> the provider's own shape, for its own page; refused to a device credential"`
  - `since["1.2"]._note` gains one sentence naming change 22.
- Consumes: `ui_contract.SYNC_CAPABILITIES`, `SATELLITE_CAPABILITIES`, `check_sync`,
  `_device_may_reach` as they are. No Engine code changes: all of it derives from the
  vocabulary.

- [ ] **Step 1: Write the failing tests**

`engine/tests/test_ui_contract.py`:
- In `test_every_sync_capability_opens_a_reserved_client_capability`, the expected dict gains
  `"media.cleanup": "device.media-cleanup"`.
- `test_a_cleanup_screen_opens_only_the_satellites_own_provider`: the valid fixture
  `sync-action-cleanup` validates with
  `{"media.cleanup": {"version": 1, "operations": {"rules": "rules", "report": "report"}}}`,
  and is refused (an error naming `media.cleanup`) with a `media.sync` provider only, and with
  `{}`.
- `test_media_cleanup_needs_rules_and_report_and_may_offer_history`: `normalise_provides` gives
  no problem for rules + report, none with `history` added, one when `report` is missing, one
  for an unknown operation `delete`.
- `test_media_sync_may_offer_held`: `normalise_provides` gives no problem for status, check,
  upload and `held`.

`engine/tests/test_media_cleanup.py`, class `MediaCleanupCredentialTest`, with an Engine that
loads one temporary native Satellite providing `media.cleanup` (rules = `"rules"`, report =
`"report"`, history = `"history"`; its `api.py` answers `{}` on each and on a fourth route,
`"other"`), built with the pattern of `engine/tests/test_addons.py` (`_engine(official=[...])`)
and Mission Control's API on:
- `test_a_device_credential_is_issued_for_media_cleanup`: `POST /api/auth/devices`
  `{"capability": "media.cleanup", "device_name": "Phone"}` with a session answers 200 with a
  `token`.
- `test_it_reaches_the_capabilitys_routes_only`: with that token, `GET .../rules` and
  `POST .../report` answer 200; `GET .../other`, `GET /api/catalog` and a route of another
  Satellite answer 403.

`contracts/ui/tests/web.test.mjs`, in "a sync action opens only a sync screen this client
has": `canOpenSync({sync: {capability: "media.cleanup"}})` is false.

`mobile/__tests__/uiSync.test.ts`: `SYNC_CAPABILITIES['media.cleanup']` is
`'device.media-cleanup'` and `SYNC_VERSIONS['media.cleanup']` is `[1]`.

`contracts/ui/fixtures/documents.json`, valid:
`{"name": "sync-action-cleanup", "_why": "1.2, change 22: opens the client's own clean-up screen for the document's own media.cleanup provider; the document names no file, route or rule.", "document": {"contract": "starcore.ui/1.2", "entry": "home", "pages": {"home": {"blocks": [{"type": "button", "label": "Choose what to delete", "action": {"sync": {"capability": "media.cleanup"}}}]}}}}`

- [ ] **Step 2: Run them and see them fail**

Run: `cd engine && .venv/Scripts/python -m unittest tests.test_ui_contract tests.test_media_cleanup`
Expected: FAIL - `media.cleanup` is not a sync capability; the device endpoint answers 400.

- [ ] **Step 3: Change the vocabulary and the two mirrors** as "Produces" says.

- [ ] **Step 4: Run the checks**

Run: `cd engine && .venv/Scripts/python -m unittest discover -s tests -t .`,
`node --test contracts/ui/tests/web.test.mjs`, `cd mobile && npm test -- uiSync uiContract`
Expected: all pass.

- [ ] **Step 5: Document it** in `docs/reference/ui-contract.md`: the `sync` action's bullet
(a third capability, its screen), the capabilities table (`media.sync`'s `held`, a row for
`media.cleanup`), the client capabilities (`device.media-cleanup`, Android only), and the
"Current implementation and target" rows.

- [ ] **Step 6: Commit** - `contract: change 22 - media.sync's held, media.cleanup, device.media-cleanup`.

---

### Task 2: Photo answers `held`

**Files:**
- Modify: `satellites/native/photo/library.py`, `satellites/native/photo/backup.py`,
  `satellites/native/photo/satellite.toml`
- Modify: `engine/tests/test_photo_backup.py`
- Modify: `docs/satellites/photo.md` ("Phone backup"), `docs/reference/api.md`

**Interfaces:**
- Produces:
  - `PhotoLibrary.holds(self, digest: str) -> bool`: the photo is in `_photos`, its
    `trashed_at` is empty, and `original_path(photo)` is a file whose size is `photo["size"]`.
    Any `OSError` or `PhotoImportError` is `False`.
  - `Backup.holds(self, engine, digest: str) -> bool`: `library.holds(digest)` or
    `policy(engine).sealed_state(digest) is True`. Never raises `CannotTell`.
  - `backup.held(request)`, route `("held",)`: POST only (405); body `{items: [sha256]}`, a
    list of at most `MAX_CHECK` strings matching `DIGEST` (400 otherwise); answers
    `{"held": [...]}` in the order asked, without duplicates. It records nothing.
  - `satellite.toml`: `held = "backup/held"` in `[provides."media.sync"]`.

- [ ] **Step 1: Write the failing tests** in `PhotoBackupTest`:
- `test_held_names_what_the_library_has_now`: two imported files and one unknown digest; `held`
  answers the two.
- `test_held_leaves_out_the_bin_and_what_was_erased`: one file moved to the recycle bin is not
  held while `check` still answers it `known`; erased from the bin, still not held, still
  `known`.
- `test_held_leaves_out_a_file_missing_or_cut_short_on_disk`: the original deleted from disk,
  then another truncated by one byte; neither is held.
- `test_held_counts_what_a_protected_store_holds_and_not_what_it_cannot_tell`: with
  `private_media.sealed_state` patched as the existing tests do, a digest it answers `True` for
  is held; with `None`, the answer is 200 and the digest is absent.
- `test_held_refuses_what_is_not_a_list_of_digests`: 400 for 501 items, a non-list, a short
  digest; 405 for GET.
- `test_a_device_credential_reaches_held`: a `media.sync` device token gets 200.
- `test_the_manifest_provides_media_sync` gains the `held` operation.

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_backup`
Expected: FAIL - `unknown endpoint 'backup/held'`.

- [ ] **Step 3: Implement** `PhotoLibrary.holds`, `Backup.holds`, `held`, the route and the
manifest line.

- [ ] **Step 4: Run** the whole Engine suite. Expected: PASS.

- [ ] **Step 5: Document** `held` in `docs/satellites/photo.md` and `docs/reference/api.md`.

- [ ] **Step 6: Commit** - `photo: held - what the library holds now, for a device about to delete its copy`.

---

### Task 3: The app's rules (Kotlin, pure)

**Files:**
- Create: `mobile/android/app/src/main/java/com/starcore/mobile/cleanup/CleanupRules.kt`
- Create: `mobile/android/app/src/test/java/com/starcore/mobile/cleanup/CleanupRulesTest.kt`
- Modify: `mobile/android/app/src/main/java/com/starcore/mobile/sync/SyncIndex.kt`
  (`IndexedItem` gains `modified: Long`, seconds, read from the `modified` column)

**Interfaces:**
- Consumes: `IndexedItem`, `ItemState`, `MediaEntry` from the `sync` package.
- Produces:

```kotlin
data class Rules(val kinds: Set<String>, val minBytes: Long, val keepDays: Int)
data class Kept(val delete: List<IndexedItem>, val changed: Int, val notHeld: Int)
data class Totals(val backedUp: Long, val notBackedUp: Long)
data class FolderTotal(val name: String?, val bytes: Long, val backedUpBytes: Long)
data class Summary(val video: Totals, val image: Totals, val folders: List<FolderTotal>,
                   val reclaimableBytes: Long, val reclaimableCount: Int)

object CleanupRules {
    const val MIN_BYTES = 1L shl 20
    const val MAX_KEEP_DAYS = 365
    const val MAX_FOLDERS = 20
    const val HELD_BATCH = 500
    const val REPORT_EVERY = 3_600_000L
    /** The provider's answer, bounded: unknown kinds dropped, none left means video. */
    fun rules(body: JSONObject?): Rules
    /** Done, hashed, of a listed kind, large enough, and older than keepDays by
     *  `taken ?: modified`. */
    fun eligible(item: IndexedItem, rules: Rules, nowSeconds: Long): Boolean
    /** The eligible items, largest first, then newest id first. */
    fun candidates(items: List<IndexedItem>, rules: Rules, nowSeconds: Long): List<IndexedItem>
    /** What may be deleted of `ticked`: still done in `current` (the index after a fresh scan)
     *  under the same sha256, and its digest in `held`. `held` null (a call failed) keeps nothing. */
    fun keep(ticked: List<IndexedItem>, current: Map<Long, IndexedItem>, held: Set<String>?): Kept
    /** `all` is the whole phone; `done` the ids the index marks done; `excluded` bucket ids. */
    fun summary(all: List<MediaEntry>, done: Set<Long>, excluded: Set<String>,
                candidates: List<IndexedItem>): Summary
    fun reportBody(device: String, atSeconds: Long, partial: Boolean, total: Long, free: Long,
                   summary: Summary, freedBytes: Long, freedCount: Int): JSONObject
    fun due(lastSent: Long, now: Long): Boolean
}
```

- [ ] **Step 1: Write the failing tests** (`CleanupRulesTest`, JUnit4):
- `rulesAreBounded`: `{"kinds":["audio"],"min_bytes":0,"keep_days":-5}` gives
  `Rules(setOf("video"), 1048576, 0)`; `keep_days: 9999` gives 365; `null` gives
  `Rules(setOf("video"), 1048576, 0)`; `{"kinds":["video","image"],"min_bytes":104857600,"keep_days":30}`
  is kept as is.
- `onlyDoneHashedLargeOldItemsOfAListedKindAreEligible`: one item per failing condition
  (pending; done without sha256; an image when kinds is video; one byte under `minBytes`; taken
  29 days ago with `keepDays` 30) is not eligible; one meeting all is. An item with `taken`
  null uses `modified`.
- `candidatesAreLargestFirst`: sizes 5, 9, 7 come back 9, 7, 5.
- `aChangedOrGoneItemIsNeverKept`: ticked A, B, C; `current` has A unchanged, B under another
  sha256, no C; `held` holds all three digests: `Kept(delete = [A], changed = 2, notHeld = 0)`.
- `anItemTheServerDoesNotHoldIsNeverKept`: A and B current, `held` has A only:
  `Kept([A], 0, 1)`.
- `aFailedHeldCallKeepsNothing`: `held = null` gives `Kept([], 0, ticked.size)`.
- `theSummarySplitsByKindAndNamesOnlyChosenFolders`: entries in buckets "Camera" (chosen, two
  done videos of 10 and one image of 3 not done) and "Private" (excluded, one video of 7):
  `video = Totals(20, 7)`, `image = Totals(0, 3)`, folders
  `[FolderTotal("Camera", 23, 20), FolderTotal(null, 7, 0)]`.
- `atMostTwentyNamedFolders`: 25 chosen buckets give 20 named rows, the largest, and no row
  for the rest.
- `theReportHoldsNoNameUriOrDigest`: `reportBody(...).toString()` contains none of the
  entries' names, URIs or digests, and has exactly the keys the vocabulary's `report` lists.
- `aReportIsDueOnceAnHour`: `due(0, now)` true; `due(now - 3_599_999, now)` false.

- [ ] **Step 2: Run** `cd mobile/android && ./gradlew :app:testReleaseUnitTest --tests "*CleanupRulesTest"` (with `JAVA_HOME` on a JDK 17)
Expected: FAIL - unresolved reference `CleanupRules`.

- [ ] **Step 3: Implement** `CleanupRules` and `IndexedItem.modified`.

- [ ] **Step 4: Run** `./gradlew :app:testReleaseUnitTest`. Expected: PASS, `SyncRulesTest` included.

- [ ] **Step 5: Commit** - `android: the clean-up's rules - what may be listed, what may be deleted, the summary`.

---

### Task 4: The app's native module: list, thumbnail, delete

**Files:**
- Create: `mobile/android/app/src/main/java/com/starcore/mobile/cleanup/StarCoreCleanupModule.kt`
  (module `StarCoreCleanup`, and `CleanupPackage`)
- Modify: `.../sync/SyncClient.kt`, `.../sync/SyncStore.kt`,
  `.../MainApplication.kt` (register `CleanupPackage`), `AndroidManifest.xml` (the comment
  that says nothing is deleted)

**Interfaces:**
- Consumes: `CleanupRules` (Task 3); `SyncStore.config(server)`, `SyncStore.token(server)`,
  `SyncIndex`, `MediaScanner.scan`, `SyncRules.operationUrl`; the `held` operation (Task 2).
- Produces:
  - `SyncClient.held(route: String, digests: List<String>): SyncResponse` - POST
    `{"items": [...]}` to the provider's route.
  - `SyncStore.freed(server): Pair<Long, Int>`, `addFreed(server, bytes, count)`,
    `takeFreed(server, bytes, count)` (subtracts what a report carried).
  - `StarCoreCleanup` constants: `canDelete` (`SDK_INT >= 30`).
  - `candidates(server: String, rules: ReadableMap)` resolves
    `{access, items: [{id: String, name, folder, kind, size: Double, taken: Double?}], bytes: Double}`.
    It scans, reconciles the index, then lists `CleanupRules.candidates`. Rejects `"setup"`
    when the server has no backup configured.
  - `thumbnail(server: String, id: String)` resolves a `file://` URI or null:
    `ContentResolver.loadThumbnail(uri, Size(256, 256), null)` (API 29+) written as JPEG under
    `cacheDir/cleanup/`. `clearThumbnails()` empties that folder.
  - `delete(server: String, ids: ReadableArray, heldRoute: String)` resolves
    `{deleted: Int, bytes: Double, changed: Int, notHeld: Int, cancelled: Boolean}`:
    1. Scan and reconcile again; `current` is the index now.
    2. Ask `held` for the ticked items' digests in batches of `HELD_BATCH`. Any answer that is
       not 200 with a `held` array makes `held = null`: reject `"server"`, delete nothing.
    3. `CleanupRules.keep`. Nothing to delete resolves with the counts.
    4. `MediaStore.createDeleteRequest(resolver, uris)`, then
       `activity.startIntentSenderForResult` (request code `4711`), the result read through an
       `ActivityEventListener` as the files module does.
    5. On `RESULT_OK`: scan and reconcile; `deleted` and `bytes` count the kept items the
       index no longer has; `addFreed`. Otherwise `cancelled = true`, nothing counted.
    One deletion at a time: a second call while one waits rejects `"busy"`. Below API 30 it
    rejects `"unsupported"`.

- [ ] **Step 1: Write** the module and the three small additions as "Produces" says. Its
decisions are `CleanupRules`' (tested in Task 3); the module only wires Android to them, and
is checked on the emulator in Task 10.

- [ ] **Step 2: Build** `cd mobile/android && ./gradlew :app:testReleaseUnitTest assembleRelease`
(with `JAVA_HOME` on a JDK 17). Expected: BUILD SUCCESSFUL.

- [ ] **Step 3: Commit** - `android: the clean-up module - lists the backed-up media, asks held, deletes through the system's confirmation`.

---

### Task 5: The app's summary

**Files:**
- Create: `mobile/android/app/src/main/java/com/starcore/mobile/cleanup/CleanupReport.kt`
- Modify: `.../sync/SyncStore.kt`, `.../sync/SyncRun.kt`, `.../sync/SyncClient.kt`,
  `.../cleanup/StarCoreCleanupModule.kt`, `.../sync/StarCoreSyncModule.kt` (`forget`)

**Interfaces:**
- Consumes: `CleanupRules.summary`, `reportBody`, `due` (Task 3); `SyncStore.freed` (Task 4).
- Produces:
  - `data class CleanupConfig(satellite: String, rulesRoute: String, reportRoute: String, sessionId: String?)`.
  - `SyncStore.cleanup(server): CleanupConfig?`, `saveCleanup(server, config, token)` (the
    token sealed as the backup's is, under `"$server.cleanup.token"`), `cleanupToken(server)`,
    `forgetCleanup(server): String?` (returns the session id), `cleanupSentAt(server)`,
    `saveCleanupSentAt(server, at)`. `SyncStore.forget(server)` forgets these too.
  - `SyncClient.rules(route): SyncResponse` (GET) and `report(route, body: JSONObject): SyncResponse`
    (POST), used with a client built for the cleanup Satellite and token.
  - `CleanupReport(context, store, config: SyncConfig).sendIfDue(now: Long)`: nothing without
    a `CleanupConfig`, or before `CleanupRules.due`. Otherwise it reads `rules`, scans the
    whole phone (`MediaScanner.scan(context, emptySet())`), reads `StatFs` of the data
    directory, posts `reportBody` with `partial = (access == PARTIAL)`, and on 200 saves the
    time and calls `takeFreed` with what it sent. It never throws.
  - `SyncRun.run()` calls `sendIfDue` after its last `saveRun(IDLE, finished = true)`.
  - `StarCoreCleanup.enableReport(server, options{satellite, routes{rules, report}, token, sessionId})`,
    `disableReport(server)` (resolves the session id to revoke), `reportState(server)`
    (resolves `{enabled, sentAt}`).

- [ ] **Step 1: Write** `CleanupReport`, the store's keys, the two client calls and the three
module methods.

- [ ] **Step 2: Build** as in Task 4. Expected: BUILD SUCCESSFUL, tests pass.

- [ ] **Step 3: Commit** - `android: the storage summary - sent to a media.cleanup provider after a backup run, at most once an hour`.

---

### Task 6: The app's screen

**Files:**
- Create: `mobile/src/cleanup/native.ts`, `mobile/src/cleanup/setup.ts`,
  `mobile/src/cleanup/MediaCleanupScreen.tsx`
- Modify: `mobile/src/satellites/ui/sync.ts` (`SYNC_SCREENS['media.cleanup'] = 'MediaCleanup'`),
  `mobile/src/satellites/ui/contract.ts` (`CLIENT_CAPABILITIES` gains `device.media-cleanup`),
  `mobile/src/navigation/MainTabs.tsx` (route `MediaCleanup`, title "Free up space", in the
  Satellites stack), `mobile/src/sync/MediaSyncScreen.tsx` (its caption becomes "The backup
  never deletes anything from this phone."), `mobile/src/sync/setup.ts` (`forgetSync` also
  revokes the cleanup credential)
- Create: `mobile/__tests__/mediaCleanup.test.tsx`; modify `mobile/__tests__/uiSync.test.ts`
- Modify: `mobile/README.md`

**Interfaces:**
- Consumes: `StarCoreCleanup` (Tasks 4 and 5); `syncProvider(providers, capability, satellite?)`;
  `client.post('/api/auth/devices', {capability, device_name})`; `bytes()` from
  `mobile/src/media/format.ts`.
- Produces:
  - `nativeCleanup(): CleanupNative | null`, with `CleanupNative` mirroring the module:
    `canDelete`, `candidates`, `thumbnail`, `clearThumbnails`, `delete`, `enableReport`,
    `disableReport`, `reportState`.
  - `enableReport({client, native, serverId, provider})` and
    `disableReport({client, native, serverId})`, as `setUpSync` and `forgetSync` do for the
    backup.
  - `MediaCleanupScreen({route: {params: {satellite, capability}}})`.

What the screen does:
- **Not ready.** No backup configured for this server: a notice and a button to `MediaSync`.
  The `media.sync` provider has no `held` operation: "This server can't confirm what it
  holds. Update it to free up space." and no list.
- **The list.** It reads `rules` (the cleanup provider's route, with the session), calls
  `candidates`, and draws rows, largest first: thumbnail, name, folder, date, size, a tick.
  Nothing is ticked. "Tick all" and "Untick all". A line above says what the rules list
  ("Videos over 100 MB, older than 30 days").
- **The bar.** The ticked count and size, and **Delete from this phone**, disabled with
  nothing ticked. Below Android 11 the button is replaced by "Deleting needs Android 11."
- **After.** "Freed 12.4 GB (8 files)." plus, when not zero, "3 skipped: not on the server any
  more." and "1 skipped: changed since it was backed up." A cancelled confirmation changes
  nothing and says nothing. A server error says "The server couldn't be asked. Nothing was
  deleted."
- **The summary switch**, off at first: "Send a storage summary to the server", with the
  detail "Sizes and folder names, never file names." On calls `enableReport`; off calls
  `disableReport` and revokes the session.
- It ends with `FloatingPlayerSpacer`, and uses the tokens and `StarSwitch` as the backup
  screen does. Empty list: "Nothing to free up under these rules." Leaving the screen calls
  `clearThumbnails`.

- [ ] **Step 1: Write the failing tests** (`mediaCleanup.test.tsx`, the mocks of
`mediaSync.test.tsx`):
- `it('says to set up the backup first')`; `it('offers no list when the server has no held')`.
- `it('lists the candidates largest first with nothing ticked')`.
- `it('deletes only what is ticked, through held')`: `native.delete` is called with the ticked
  ids and the provider's `held` route.
- `it('says what was freed and what was skipped')`: for
  `{deleted: 8, bytes: 12.4e9, changed: 1, notHeld: 3, cancelled: false}`.
- `it('says nothing was deleted when the server could not be asked')`.
- `it('hides Delete below Android 11')`.
- `it('creates a media.cleanup credential when the summary is turned on')`: asserts the POST
  to `/api/auth/devices` with `capability: 'media.cleanup'`, then `enableReport`.
- `it('revokes it when turned off')`.
- `uiSync.test.ts`: a `sync` action for `media.cleanup` targets the `MediaCleanup` screen for
  the document's own Satellite.

- [ ] **Step 2: Run** `cd mobile && npm test -- mediaCleanup uiSync`. Expected: FAIL - the
module `../src/cleanup/native` does not exist.

- [ ] **Step 3: Implement** the three files and the modifications.

- [ ] **Step 4: Run** `cd mobile && npm test && npm run typecheck && npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit** - `android: Free up space - the app's own screen behind the sync action for media.cleanup`.

---

### Task 7: The add-on: repository, settings, `rules`

**Files (new repository `starcore-phone-cleanup`, beside StarCore's; `git init`, no remote):**
- Create: `satellite/satellite.toml`, `satellite/api.py`, `satellite/configuration.py`,
  `satellite/config.default.toml`
- Create: `tests/__init__.py`, `tests/support.py`, `tests/test_configuration.py`,
  `tests/test_rules.py`
- Create: `scripts/test.ps1`, `README.md`, `.gitignore`

**Interfaces:**
- Consumes: the Engine's `starcore.api.response` (`Request`, `json_response`,
  `error_response`) and `starcore.satellite_config.SatelliteConfig`, from a StarCore checkout
  named by `STARCORE_ENGINE`, by default the sibling `..\starcore\engine`.
- Produces:
  - `satellite.toml`: `name = "Phone Cleanup"`, `version = "0.1.0"`, `type = "native"`,
    `icon_name` from the shared set, and
    `[provides."media.cleanup"]` `version = 1`,
    `operations = { rules = "rules", report = "report", history = "history" }`.
  - Settings: `include_photos` (bool, default `false`), `min_megabytes` (int 1 to 100000,
    default `100`), `keep_days` (int 0 to 365, default `30`).
    `configuration.describe(satellite)`, `configuration.update(satellite, key, value)`,
    `configuration.rules(satellite) -> {"kinds": [...], "min_bytes": int, "keep_days": int}`.
  - `api.routes()` returns `rules`, `report`, `history`, `configuration` (the last as
    `docs/satellites/README.md`, "Exposing configuration", says).
  - `tests/support.py`: `satellite(tmp, **settings)` (a `SimpleNamespace` with a
    `SatelliteConfig` and `data_path`), `call(satellite, route, method="GET", body=None, query=None, caller=None)`
    which builds a `Request` whose `engine.auth.caller(token)` answers `caller`.
  - `scripts/test.ps1`: sets `PYTHONPATH` to the Engine and the repository, then runs
    `python -m unittest discover -s tests` with the Engine's venv.

- [ ] **Step 1: Write the failing tests:**
- `test_the_defaults_list_videos_over_100_mb_older_than_30_days`: `rules` answers
  `{"kinds": ["video"], "min_bytes": 104857600, "keep_days": 30}`.
- `test_photos_are_listed_once_asked`: `include_photos` true gives `["video", "image"]`.
- `test_a_setting_out_of_range_is_refused`: `min_megabytes` 0, `keep_days` 366, a string for
  either, each answer 400 and change nothing.
- `test_rules_is_read_only`: POST answers 405.
- `test_the_manifest_provides_media_cleanup`: the manifest parses and
  `ui_contract.normalise_provides` reports no problem.

- [ ] **Step 2: Run** `scripts\test.ps1`. Expected: FAIL - no module `satellite.api`.

- [ ] **Step 3: Implement** the manifest, the settings and `rules`.

- [ ] **Step 4: Run** `scripts\test.ps1`. Expected: PASS.

- [ ] **Step 5: Commit** (in the add-on's repository) - `the add-on: settings and rules`.

---

### Task 8: The add-on: `report` and `history`

**Files:**
- Create: `satellite/reports.py`, `tests/test_reports.py`, `tests/test_history.py`
- Modify: `satellite/api.py`

**Interfaces:**
- Consumes: `configuration.rules` (Task 7); `request.engine.auth.caller(request.token)` (its
  `id`, `kind`, `name`); `satellite.data_path`.
- Produces:
  - `reports.MAX_BYTES = 16384`, `MAX_DEVICES = 8`, `KEEP_DAYS = 90`, `HOURLY_DAYS = 7`.
  - `reports.clean(body) -> dict`, raising `reports.Refused(message)`: exactly the keys of the
    vocabulary's `report`; every size and count an int from 0 to 2**53; `free <= total`; at
    most 21 folders, at most one with `name` null; a name is a string of 1 to 80 characters,
    control characters refused; `device` 1 to 64 characters; `partial` a bool.
  - `reports.Store(data_path)`: `add(caller_id, cleaned, now)` (kept under the caller's id,
    stamped with the server's `now`, never the device's `at`), `devices()`,
    `view(device_id, rules, now) -> dict`. It writes `reports.json` whole (a temporary file,
    then a rename). It keeps the last report of each hour for 7 days and of each day up to 90
    days, and the 8 most recently seen devices.
  - `report` route: POST only; the caller must be a device credential (403 otherwise); a raw
    body over `MAX_BYTES` or a refused summary answers 400.
  - `history` route: GET only; refused to a device credential (403). `?device=` empty or
    unknown means the device that reported last. It answers:

```json
{"device": {"id": "...", "name": "Phone", "last_report": 1797000000},
 "devices": [{"id": "...", "name": "Phone", "last_report": 1797000000}],
 "empty": null, "partial_note": null,
 "storage": {"used": 98000000000, "total": 128000000000, "tone": "warn"},
 "reclaimable": {"bytes": 23400000000, "detail": "61 files · videos over 100 MB, older than 30 days"},
 "media": {"max": 41200000000, "rows": [{"label": "Videos, backed up", "bytes": 41200000000}]},
 "folders": {"max": 38000000000, "rows": [{"name": "Camera", "bytes": 38000000000, "share": 100, "tone": "ok"}]},
 "free": {"from": 0, "to": 0, "resolution": 86400, "points": [[1796913600, 30000000000]]},
 "freed": {"from": 0, "to": 0, "resolution": 604800, "points": [[1796601600, 12400000000]]}}
```

    `storage.tone` is `warn` from 85 % used and `danger` from 95 %. `media.rows` are four, in
    the order videos backed up, videos not, photos backed up, photos not. A folder's `name`
    null is shown as "Other folders (not backed up)"; its `tone` is `ok` at 100 %, `warn`
    below, `neutral` for that row. `free` is the last report of each of the last 30 days;
    `freed` sums each report's `freed.bytes` per week, 12 weeks. With no report, `device` is
    null and `empty` is "No phone has sent a summary yet. Turn it on in the Android app's Free
    up space screen." When the last report says `partial`, `partial_note` is "Android shows
    StarCore only the media you picked on this phone, so these figures cover only those."

- [ ] **Step 1: Write the failing tests:**
- `test_reports.py`: `test_a_summary_is_kept_under_the_callers_id`;
  `test_only_a_device_credential_reports` (a session gets 403);
  `test_a_summary_with_an_unknown_key_is_refused`; `..._a_negative_or_huge_size_...`;
  `..._more_than_21_folders_...`; `..._a_name_of_81_characters_or_with_a_control_character_...`;
  `..._free_above_total_...`; `test_a_body_over_16_kib_is_refused`;
  `test_the_devices_clock_is_not_trusted` (an `at` in 2099 is stored under the server's time);
  `test_reports_thin_out_with_age` (40 reports in one hour 8 days ago leave one);
  `test_the_ninth_device_pushes_out_the_one_seen_longest_ago`;
  `test_the_file_is_written_whole` (a failing write leaves the previous file).
- `test_history.py`: `test_no_report_says_how_to_turn_it_on`;
  `test_the_latest_device_is_shown_by_default`; `test_a_named_device_is_shown`;
  `test_storage_warns_from_85_percent_and_is_danger_from_95`;
  `test_free_space_is_one_point_a_day`; `test_a_partial_report_says_so`; `test_freed_space_is_summed_by_week`;
  `test_the_unnamed_folder_row_is_the_folders_kept_out`;
  `test_history_is_refused_to_a_device_credential`.

- [ ] **Step 2: Run** `scripts\test.ps1`. Expected: FAIL - no module `satellite.reports`.

- [ ] **Step 3: Implement** `reports.py` and the two routes.

- [ ] **Step 4: Run** `scripts\test.ps1`. Expected: PASS.

- [ ] **Step 5: Commit** - `the add-on: reports and their history`.

---

### Task 9: The add-on: its page and its zip

**Files:**
- Create: `satellite/ui.json`, `scripts/build_zip.py`, `tests/test_ui.py`,
  `tests/test_package.py`
- Modify: `README.md`

**Interfaces:**
- Consumes: the `history` shape (Task 8); `starcore.ui_contract.validate(document, provides)`;
  `starcore.addon_packages.inspect(path)`.
- Produces:
  - `ui.json`, `"contract": "starcore.ui/1.2"`, `entry: "home"`, pages:
    - `home`, `params: ["device"]`, `source: {"route": "history?device={$params.device}", "refresh": 60}`,
      template `dashboard`. Blocks, in order: a `text` bound to `$.empty` and one to
      `$.partial_note`; a `metric` "Phone
      storage" (`$.storage.used`, `max` `$.storage.total`, `format` `bytes`, `tone`
      `$.storage.tone`); a `metric` "Can be freed" (`$.reclaimable.bytes`, `detail`
      `$.reclaimable.detail`); a `button` "Choose what to delete", primary, action
      `{"sync": {"capability": "media.cleanup"}}`; a `text` "The list is in the Android app:
      this page only shows the figures."; a `table` over `$.media.rows` (label; bytes with
      `max` `$.media.max`); a `chart` "Free space, last 30 days" (`columns`, `bytes`, one
      series from `$.free.points`, with `from`, `to`, `resolution`); a `chart` "Freed per
      week" from `$.freed`; a `table` over `$.folders.rows` (name; bytes with `max`; share as
      `percent` with `tone`); a `list` of `$.devices` whose rows navigate to `home` with
      `params: {"device": "$.id"}`; a `button` "Settings" that navigates to `settings`.
    - `settings`: the three settings as forms posting to `configuration`, as Photo's settings
      page does.
  - `scripts/build_zip.py`: writes `dist/phone-cleanup-<version>.zip` with `satellite/` under
    the folder `phonecleanup/`, LF, without `config.toml`, `reports.json` or caches.
  - `README.md`: what it does, install (the zip, restart), the three settings, what the
    summary holds, how to turn it on in the app, uninstall.

- [ ] **Step 1: Write the failing tests:**
- `test_ui.py`: `test_the_document_is_valid_for_what_the_manifest_provides`
  (`ui_contract.validate(document, provides) == []`);
  `test_every_binding_names_a_key_history_answers` (each `$.a.b` path of the `home` page
  exists in a `view` built from one report).
- `test_package.py`: `test_the_zip_is_one_the_engine_installs` (`inspect` gives name
  `Phone Cleanup`, type `native`, folder `phonecleanup`);
  `test_the_zip_holds_no_settings_or_reports`.

- [ ] **Step 2: Run** `scripts\test.ps1`. Expected: FAIL - `ui.json` not found.

- [ ] **Step 3: Write** `ui.json`, `build_zip.py` and the README.

- [ ] **Step 4: Run** `scripts\test.ps1`, then `python scripts\build_zip.py`. Expected: PASS,
and a zip in `dist/`.

- [ ] **Step 5: Commit** - `the add-on: its page, its zip, its README`.

---

### Task 10: The whole thing on the emulator, and the docs

**Files:**
- Modify: `CHANGELOG.md`, `docs/project/remaining-work.md` (a section for this work, with the
  owner's phone as what remains), `docs/project/roadmap.md`, `CLAUDE.md` ("Current state": change 22, the next is 23)
- Local only (never committed): `docs/_vault/registers/contract-changes.md` (row 22),
  `capabilities.md` (`media.cleanup`, `held`, `device.media-cleanup`), `milestones.md`

- [ ] **Step 1: An isolated Engine** with its own data directory and a test account, Photo
pointed at a temporary library, the add-on's zip installed through `POST /api/catalog/addons`
and a restart. Never the real configuration.

- [ ] **Step 2: The emulator** (`adb -s emulator-5554` everywhere; never open or remove the
server already in its list): install the release APK, add the isolated server, push six test
videos (generated, 2 MB to 40 MB) and two photos, set the add-on's `min_megabytes` to 1 and
`keep_days` to 0, run the backup to the end.

- [ ] **Step 3: Check, and note each result in `remaining-work.md`:**
1. Mission Control shows the add-on's page with no list and no Delete control; the app shows
   the same figures and the button.
2. The screen lists the six videos, largest first, with thumbnails; nothing is ticked.
3. One video moved to the server's recycle bin: ticking it and deleting says "1 skipped: not
   on the server any more" and the file is still on the emulator.
4. One video replaced on the emulator by another file of the same name: it is gone from the
   list after the screen reloads.
5. Deleting two others shows Android's dialog; refusing changes nothing; accepting removes
   both files (`adb shell ls`), and the screen says what was freed.
6. With the Engine stopped, Delete says the server couldn't be asked, and no file is gone.
7. The summary switch on, then a backup run: the add-on's page shows the storage, the folders
   and a first point on each chart; `reports.json` holds no file name.
8. The switch off: the device credential is gone from `GET /api/auth/sessions`.

- [ ] **Step 4: Fix** what the run finds, each fix with its failing test first where a JVM,
Jest or Python test can show it.

- [ ] **Step 5: Run every check** of `CLAUDE.md` that the work touches: the Engine suite,
`node --test contracts/ui/tests/web.test.mjs`, `cd mobile && npm test && npm run typecheck && npm run lint`,
`./gradlew :app:testReleaseUnitTest assembleRelease`, the add-on's `scripts\test.ps1`.

- [ ] **Step 6: Write the docs and the registers, then commit** -
`docs: freeing space on the phone is built - contract change 22, what the emulator run found`.

---

### Task 11: Security review (Fable 5.2, high)

Written into the design as "Security review", findings by severity, each fixed with a test or
ruled on. What it must answer:

- Can any path delete a file the server does not hold: a race between `held` and Android's
  dialog, a digest collision across kinds, an index row whose `sha256` is stale, a `held`
  answer forged by something other than the `media.sync` provider (the origin and Satellite
  the app asks, redirects)?
- Can a `media.cleanup` provider, a hostile add-on, do more than choose the rules: reach the
  list, a name, a digest, the `held` route, or make the screen delete without a tick?
- Does the `media.cleanup` device credential reach anything but `rules` and `report`? Does
  `history` or `configuration` answer it?
- Can a report grow the add-on's data without bound, or put markup or control characters on
  the page?
- Does `held` tell a caller more than `check` already does, and is it refused without a
  credential?
- Do the app's logs, the notification or the add-on's file hold a file name?

- [ ] **Step 1: Review** the diff of both repositories since this plan's first commit.
- [ ] **Step 2: Fix** each finding of importance with a failing test first; rule on the rest
in the design.
- [ ] **Step 3: Commit** - `docs: security review of freeing space on the phone`.

## Model and effort

| Tasks | Model | Effort |
| --- | --- | --- |
| 1, 2 (contract, Photo) | Opus 5.5 | high |
| 3 to 6 (the app) | Opus 5.5 | high |
| 7 to 9 (the add-on) | Opus 5.5 | medium |
| 10 (emulator, docs) | Opus 5.5 | high |
| 11 (security review) | Fable 5.2 | high |

After Task 11: a new APK on the owner's phone, the server updated and the add-on installed
there, only when the owner says so.
