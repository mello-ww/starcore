# Lighter video versions and the viewer's quality choice: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Photos' server prepares a 720p and a 480p copy of each video in the background, and the shared viewer on both clients offers Auto, Original, 720p and 480p.

**Architecture:** A new module of the Photo Satellite, `versions.py`, owns the rules (which versions a video gets, what fits under the disk limit), the files under `<library root>/versions/`, and a one-thread worker that runs FFmpeg. The library calls it at every state change of a video. A media-grid's `viewer` gains `versions` (contract change 21); each client picks what plays with one pure function checked against a shared fixture.

**Tech Stack:** Python 3 standard library and FFmpeg (optional) on the Engine; ES modules and `node --test` on Mission Control; React Native 0.73, `react-native-video` 6.16, Jest and one Kotlin method on Android.

**Spec:** `docs/project/video-versions-design.md` (approved 2026-11-30). Read it first: the plan argues from it.

## Global Constraints

- UI contract 1.2 only adds: this is **change 21**. A contract change updates `contracts/ui/vocabulary.json`, the Engine's validator, the fixtures, `docs/reference/ui-contract.md`, every `ui.json` that uses it and both clients together.
- Shared code (Engine, `mission_control/ui/`, `mobile/src/`, Kotlin) and its comments name **no Satellite**. `engine/tests/test_client_modularity.py` guards this.
- **No readable copy of a protected video**: a video released to a protected store leaves no version and no `.part` behind, and nothing outside Photos' own library is ever transcoded.
- The sound is copied unchanged (`-c:a copy`); it is encoded (AAC, 192 kbit/s) only when FFmpeg refuses the copy.
- Versions: `720p` = short side 720, H.264 High, about 2.5 Mbit/s, peak 3 Mbit/s; `480p` = short side 480, H.264 Main, about 1 Mbit/s, peak 1.2 Mbit/s; 8-bit 4:2:0; upright with no rotation tag; `+faststart`; never upscaled.
- Settings and defaults: `video_versions` = true, `video_versions_limit_gb` = 100.
- FFmpeg stays optional: without it, no versions and no control. It runs with an argument list, never a shell, only on a path the index knows.
- Parity: the same control and the same Auto rule on both clients. Tokens only, pill-shaped, the global accent for the selected entry, no gradient or glow.
- Files are stored with LF. Nothing personal (hosts, paths, domains) in the repository. No backward compatibility is kept.
- One commit per task, on `main`, never pushed. Never add `.LINUX-SETUP.md.kate-swp` or `docs/project/phase-2-audit.md`.
- Local demos use an isolated engine with generated media and test accounts. The emulator is `adb -s emulator-5554`; never open or remove the app's existing server entries.
- Engine tests: `cd engine && .venv/Scripts/python -m unittest <module> -v`. One Engine test (`test_rediscover_requires_a_session_once_bootstrapped`) fails about one run in three on Windows (WinError 10053); rerun it alone before treating it as a failure.

## Review Focus

1. A video released to a protected store while its version is being encoded or streamed: no version, no `.part`, and no encode still running for it afterwards (Task 4).
2. A portrait phone video (a rotation tag on a landscape frame): its version is upright and 720 px **wide**, not 720 px high and not sideways (Task 2).
3. A video with no sound, or with sound an MP4 cannot hold as it is: a version is still made (Task 2).
4. The disk limit lowered below what is already stored, or smaller than one video's versions: the oldest videos lose theirs, nothing is made and removed in a loop (Tasks 1 and 3).
5. A version that the page data calls ready but the server no longer has (evicted, or the limit changed): the player plays the original, never "This video can't be played here" (Tasks 7 and 8).

---

### Task 1: The rules and the settings

**Files:**
- Create: `satellites/native/photo/versions.py`
- Modify: `satellites/native/photo/configuration.py` (`DEFAULTS`, `SETTINGS`), `satellites/native/photo/config.default.toml`
- Test: `engine/tests/test_photo_versions.py`

**Interfaces:**
- Produces, in `versions.py`:
  - `PROFILES = {"720p": {"short": 720, "video_kbps": 2500, "peak_kbps": 3000, "h264": "high"}, "480p": {"short": 480, "video_kbps": 1000, "peak_kbps": 1200, "h264": "main"}}`, `NAMES = ("720p", "480p")`, `LIGHT_FACTOR = 1.2`, `AUDIO_ESTIMATE_KBPS = 160`
  - `short_side(photo: dict) -> int | None`: the smaller of `width` and `height`, None without both
  - `names_for(photo: dict) -> list[str]`: the names whose `short` is **smaller** than the video's short side, in `NAMES` order; `[]` for an image or an unknown size
  - `is_light(photo: dict, name: str) -> bool`: `size * 8 / duration <= LIGHT_FACTOR * video_kbps * 1000`; False without a positive duration
  - `estimate_bytes(photo: dict, name: str) -> int`: 0 when light or without a duration, else `(video_kbps + AUDIO_ESTIMATE_KBPS) * 1000 / 8 * duration`
  - `taken_key(photo: dict) -> str`: `captured_at` or `imported_at` or `""`
  - `inside_limit(videos: list[dict], actual: dict[tuple[str, str], int], limit_bytes: int) -> set[str]`: walks the videos newest first (`taken_key`, descending, then `id`), adds each one's bytes (for each of its names: the size in `actual[(id, name)]` when there, else `estimate_bytes`), and keeps a video while the running total is at most `limit_bytes`. It stops at the first video that does not fit: every older one is outside.
- Produces, in `configuration.py`: settings `video_versions` (bool) and `video_versions_limit_gb` (int, at least 1).

- [ ] **Step 1: Write the failing tests** in `engine/tests/test_photo_versions.py` (class `VersionRulesTest`):

```python
def video(id="a", width=1920, height=1080, duration=60.0, size=127_500_000, taken="2026-01-01T00:00:00"):
    return {"id": id, "media_type": "video", "width": width, "height": height, "duration": duration,
            "size": size, "captured_at": taken, "imported_at": taken, "trashed_at": None}

def test_a_1080p_video_gets_both_versions(self):
    self.assertEqual(versions.names_for(video()), ["720p", "480p"])
def test_a_portrait_video_is_measured_by_its_short_side(self):
    self.assertEqual(versions.names_for(video(width=1080, height=1920)), ["720p", "480p"])
def test_a_720p_video_gets_only_480p_and_a_480p_video_none(self):
    self.assertEqual(versions.names_for(video(width=1280, height=720)), ["480p"])
    self.assertEqual(versions.names_for(video(width=848, height=480)), [])
def test_an_image_gets_none(self):
    self.assertEqual(versions.names_for({**video(), "media_type": "photo"}), [])
def test_an_original_within_1_2_times_the_bit_rate_is_light(self):
    # 60 s at exactly 3 Mbit/s = 22.5 MB: light for 720p (2.5 * 1.2), not for 480p
    light = video(size=22_500_000)
    self.assertTrue(versions.is_light(light, "720p"))
    self.assertFalse(versions.is_light(light, "480p"))
    self.assertFalse(versions.is_light(video(size=22_500_001), "720p"))
    self.assertFalse(versions.is_light(video(duration=None), "720p"))
def test_estimate(self):
    self.assertEqual(versions.estimate_bytes(video(), "720p"), 19_950_000)   # (2500 + 160) kbit/s * 60 s
    self.assertEqual(versions.estimate_bytes(video(size=22_500_000), "720p"), 0)
def test_the_limit_keeps_the_newest_and_stops_at_the_first_that_does_not_fit(self):
    new, mid, old = video("n", taken="2026-03-01T00:00:00"), video("m", taken="2026-02-01T00:00:00"), video("o", taken="2026-01-01T00:00:00")
    each = versions.estimate_bytes(new, "720p") + versions.estimate_bytes(new, "480p")
    self.assertEqual(versions.inside_limit([old, new, mid], {}, each * 2), {"n", "m"})
    self.assertEqual(versions.inside_limit([old, new, mid], {}, each - 1), set())
    # a made file counts at its real size
    self.assertEqual(versions.inside_limit([new, mid], {("n", "720p"): each * 2}, each * 2), set())
```

and class `VersionSettingsTest`: `configuration.validate("video_versions", "false") is False`, `configuration.validate("video_versions_limit_gb", "100") == 100`, `validate("video_versions_limit_gb", 0)` raises `ConfigurationError`, `configuration.DEFAULTS["video_versions"] is True`, `configuration.DEFAULTS["video_versions_limit_gb"] == 100`.

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_versions -v`. Expected: an import error for `satellites.native.photo.versions`.
- [ ] **Step 3: Implement** the functions above in `versions.py` and the two settings (with their `description`, and the keys in `config.default.toml` with a comment each).
- [ ] **Step 4: Run** the same command. Expected: all pass.
- [ ] **Step 5: Commit** `photos: the rules of a video's lighter versions - which a video gets by its short side, an original already light, what fits under the disk limit newest first; settings video_versions and video_versions_limit_gb (change 21)`.

### Task 2: Encoding one version with FFmpeg

**Files:**
- Modify: `satellites/native/photo/videos.py`
- Test: `engine/tests/test_photo_versions.py`

**Interfaces:**
- Consumes: `versions.PROFILES`.
- Produces, in `videos.py`:
  - `version_arguments(ffmpeg: str, source, destination, profile: dict, copy_audio: bool) -> list[str]`: a pure argument list. It holds `-nostdin`, `-protocol_whitelist file`, `file:` paths, `-map 0:v:0`, `-map 0:a:0?`, `-map_metadata -1`, a scale filter that sets the **short** side to `profile["short"]` with even sizes and never enlarges, `-c:v libx264`, `-profile:v <h264>`, `-pix_fmt yuv420p`, `-maxrate <peak_kbps>k`, `-bufsize <2 * peak_kbps>k`, `-c:a copy` or `-c:a aac -b:a 192k`, `-movflags +faststart`, `-f mp4`. The quality target (`-crf` with the peak, or `-b:v`) and the preset are the builder's, within the profile's figures.
  - `encode_version(source, destination, profile: dict, duration=None, started=None) -> bool`: runs it with `-c:a copy`; when FFmpeg fails, once more with AAC. `started(process)` is called with the `subprocess.Popen` so a caller can stop it. Lowered priority (`nice` on POSIX, `BELOW_NORMAL_PRIORITY_CLASS` on Windows). A timeout from the duration. Returns False, and leaves no file, when FFmpeg is missing, fails twice, is stopped, or times out.

- [ ] **Step 1: Write the failing tests** (class `VersionArgumentsTest`, no FFmpeg needed):

```python
def test_arguments_copy_the_sound_and_cap_the_video(self):
    args = videos.version_arguments("ffmpeg", "in.mp4", "out.part", versions.PROFILES["720p"], copy_audio=True)
    self.assertEqual(args[args.index("-c:a") + 1], "copy")
    self.assertEqual(args[args.index("-maxrate") + 1], "3000k")
    self.assertEqual(args[args.index("-bufsize") + 1], "6000k")
    self.assertEqual(args[args.index("-profile:v") + 1], "high")
    self.assertIn("+faststart", args)
    self.assertEqual(args[args.index("-f") + 1], "mp4")
    self.assertEqual(args[-1], "file:out.part")
def test_arguments_encode_the_sound_when_asked(self):
    args = videos.version_arguments("ffmpeg", "in.mp4", "out.part", versions.PROFILES["480p"], copy_audio=False)
    self.assertEqual(args[args.index("-c:a") + 1], "aac")
    self.assertEqual(args[args.index("-b:a") + 1], "192k")
```

and class `RealEncodeTest`, skipped when `videos._load_ffmpeg()` is None or `ffprobe` is not on PATH. Its fixtures are made with FFmpeg's own `lavfi` sources (`testsrc2` and `sine`, 3 seconds) in a temporary directory:

```python
def test_a_landscape_1080p_clip_becomes_720_high_with_its_index_first(self):
    # 1920x1080 with AAC sound -> 1280x720, 'moov' before 'mdat' (read the top-level boxes)
def test_a_portrait_clip_with_a_rotation_tag_becomes_720_wide_and_upright(self):
    # a 1920x1080 frame tagged rotate=90 (-display_rotation 90 on the input, stream copy) -> 720x1280, no rotation side data in ffprobe
def test_the_sound_is_the_original_s_own(self):
    # `ffmpeg -i X -map 0:a -c copy -f md5 -` gives the same digest for the source and the version
def test_a_clip_without_sound_gets_a_version_without_sound(self):
def test_sound_an_mp4_cannot_hold_is_encoded(self):
    # a .mov with pcm_s16le sound -> the version has an aac stream
def test_a_file_ffmpeg_cannot_read_gives_false_and_no_file(self):
    # encode_version on a file of random bytes named x.mp4 -> False, destination absent
def test_a_stopped_encode_gives_false_and_no_file(self):
    # started=lambda process: process.kill() -> False, destination absent
```

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_versions -v`. Expected: `AttributeError: ... has no attribute 'version_arguments'`.
- [ ] **Step 3: Implement** both functions in `videos.py`. An HDR original is tone-mapped when this FFmpeg has `zscale` and `tonemap`, converted plainly otherwise (builder's call how to detect it; no test here).
- [ ] **Step 4: Run** the same command. Expected: all pass, the real-encode tests run (FFmpeg and ffprobe are installed on the development machine).
- [ ] **Step 5: Commit** `photos: one lighter version of a video with FFmpeg - the short side scaled down and upright, H.264 with a capped peak, the sound copied unchanged (encoded only when an MP4 can't hold it), the index first (change 21)`.

### Task 3: The store, the queue and the worker

**Files:**
- Modify: `satellites/native/photo/versions.py`, `satellites/native/photo/library.py` (`PhotoLibrary.__init__`, `library()`)
- Create: `satellites/native/photo/satellite.py`
- Test: `engine/tests/test_photo_versions.py`

**Interfaces:**
- Consumes: Task 1's rules; `videos.encode_version`; `PhotoLibrary._photos`, `_changing`, `original_path`.
- Produces, in `versions.py`:

```python
class VersionBusy(Exception): ...
class VideoVersions:
    def __init__(self, library, encode=None)   # encode(source, destination, profile, duration, started) -> bool; default videos.encode_version
    def configure(self, config) -> None        # enabled <- video_versions, limit_bytes <- video_versions_limit_gb * 1024**3
    available: bool                            # enabled and FFmpeg found (videos.thumbnails_available())
    def path(self, photo_id: str, name: str) -> Path   # <root>/versions/<id[:2]>/<id>-<name>.mp4
    def listing(self, photo: dict) -> list[dict]       # [{"name", "label", "short", "ready"}], see below
    def source(self, photo: dict, name: str) -> Path | None
    def enqueue(self, photo_id: str) -> None   # at the back
    def want(self, photo_id: str) -> None      # at the front
    def refill(self) -> None
    def run_next(self) -> bool
    def forget(self, photo_id: str, strict: bool = False) -> None
    def sweep(self) -> int
    def status(self) -> dict                   # {"wanted": int, "ready": int, "limit_reached": bool}
    def start(self) -> None                    # sweep, refill, then the worker thread ("starcore-photo-versions", daemon)
    def stop(self) -> None
```

  - `PhotoLibrary.versions` is a `VideoVersions`; `library(satellite)` calls `versions.configure(satellite.config)` each time it is asked for.
  - `listing`: `[]` unless `available`, the photo is an active video and inside the limit; else one entry per `names_for` name, `label` = the name, `short` = the profile's, `ready` = `is_light` or the file is made.
  - `source`: the original's path when the name is listed and light; the version's file when made; None otherwise.
  - What is made is known from memory (a set filled by one walk of `versions/` at construction, kept current by every write and delete), never by asking the disk on each request. `inside_limit` is recomputed only when the library, a made file or the settings changed.
  - `run_next`: takes the first queued id; skips it when it is gone, binned, outside the limit or already complete; otherwise encodes its first missing, non-light version into `.<id>-<name>.<token>.part` beside the target, and **lands** it: under `library._changing`, the part is moved into place only if the photo is still in `library._photos` and no `forget` named it since the encode began; otherwise the part is deleted. Returns True when it worked on something. After landing it evicts: every made version of a video now outside the limit is deleted.
  - A failed encode is remembered in memory with the FFmpeg binary and the time, and retried after 300 seconds or with another binary, as `_thumbnail_failures` is. It never blocks the queue.
  - `refill`: queues every inside-limit video with a version to make, newest first, and evicts as above.
  - `forget`: stops the running encode if it is this id's (the `started` process is killed), deletes its versions and any part of its, and drops it from the queue. Without `strict`, a file that cannot be deleted is left for the next `sweep`. With `strict`, `VersionBusy` is raised if any of its files remains.
  - `sweep`: deletes every file under `versions/` that is a part, has an unknown name, an id the library does not hold (a binned video's are kept), or belongs to a video outside the limit. Returns how many it deleted.
- Produces `satellite.py`: `start(engine, satellite)` calls `library(satellite).versions.start()`, `stop(engine, satellite)` calls `.stop()` (the hooks of `docs/satellites/README.md`, "Running a background service").

- [ ] **Step 1: Write the failing tests** (class `VideoVersionsTest`): a `PhotoLibrary` in a temporary directory, videos added with `mp4()` from `tests.test_photo_video`, their `size` and `duration` set in the record, and a fake `encode` that writes a few bytes and returns True (or False, or blocks on an event, per test). `videos.thumbnails_available` is patched to True.

```python
def test_a_new_video_lists_its_versions_as_not_ready(self):
    self.assertEqual(self.versions.listing(photo), [
        {"name": "720p", "label": "720p", "short": 720, "ready": False},
        {"name": "480p", "label": "480p", "short": 480, "ready": False}])
def test_run_next_makes_one_version_at_a_time_then_reports_nothing_to_do(self):
    # refill; run_next -> True (720p made), run_next -> True (480p), run_next -> False; both ready; files at path()
def test_a_light_original_is_ready_without_a_file_and_is_its_own_source(self):
    # size at 3 Mbit/s: listing 720p ready True before any run; source(photo, "720p") == library.original_path(photo); no file made for it
def test_the_newest_video_is_made_first_and_a_wanted_one_jumps_the_queue(self):
def test_without_ffmpeg_or_when_turned_off_nothing_is_listed_or_made(self):
def test_an_image_and_a_small_video_list_nothing(self):
def test_a_failed_encode_does_not_block_the_queue_and_is_not_retried_at_once(self):
def test_a_binned_video_keeps_its_versions_but_lists_none(self):
def test_a_video_outside_the_limit_lists_nothing_is_not_queued_and_loses_its_versions(self):
    # three videos, a limit that fits two: the oldest lists [], want(oldest) queues nothing, a file made for it earlier is deleted by refill
def test_lowering_the_limit_removes_the_oldest_versions_and_makes_nothing_again(self):
    # all made; configure a smaller limit; refill -> the oldest's files gone; run_next -> False (no make-and-remove loop)
def test_a_limit_smaller_than_one_video_makes_nothing(self):
def test_sweep_deletes_parts_unknown_names_and_versions_of_ids_the_library_lacks(self):
def test_status_counts_videos_inside_the_limit_that_need_a_version(self):
    # {"wanted": 2, "ready": 1, "limit_reached": True}
def test_a_version_finished_after_its_video_left_is_not_landed(self):
    # the fake encode blocks; the photo is deleted from library._photos under _changing; the encode returns True -> no file at path(), no part
def test_start_and_stop_run_the_worker(self):
    # start(); wait until status()["ready"] == 1 (5 s at most); stop() joins the thread
```

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_versions -v`. Expected: `AttributeError` or `ImportError` for `VideoVersions`.
- [ ] **Step 3: Implement** `VideoVersions`, `PhotoLibrary.versions`, the `configure` call in `library()`, and `satellite.py`.
- [ ] **Step 4: Run** the same command, then the whole Photo suite: `.venv/Scripts/python -m unittest discover -s tests -t . -p "test_photo*.py"`. Expected: all pass.
- [ ] **Step 5: Commit** `photos: the store and the worker of a video's lighter versions - a folder of their own, a queue newest first, one FFmpeg at a time at a lowered priority, the oldest removed past the disk limit, a start and stop hook (change 21)`.

### Task 4: The library's state changes

**Files:**
- Modify: `satellites/native/photo/library.py` (`add_file`, `_delete_stored_files`, `remove_moved`), `satellites/native/photo/handover.py` (`release`)
- Test: `engine/tests/test_photo_versions.py`, `engine/tests/test_photo_trash.py`

**Interfaces:**
- Consumes: `VideoVersions.enqueue`, `forget`, `VersionBusy`.
- Produces: `library.PhotoBusy(Exception)`, raised by `remove_moved` when a version cannot be deleted; `release` answers it with 409 and `"a lighter version of it is in use, so it was left in the library - try again"`.

Behaviour:
- `add_file` of a video calls `versions.enqueue(id)` after the record is stored.
- `_delete_stored_files` (erase, purge) calls `versions.forget(id)`.
- `remove_moved` calls `versions.forget(id, strict=True)` **first**, under `_changing`, before the record leaves `_photos` and before the index is saved. On `VersionBusy` it raises `PhotoBusy`: the record, the index and the original are untouched.
- `trash` and `restore` do not touch the versions.

- [ ] **Step 1: Write the failing tests** (class `VersionLifecycleTest`):

```python
def test_adding_a_video_queues_it_and_adding_an_image_does_not(self):
def test_binning_and_restoring_keep_the_versions(self):
def test_erasing_deletes_the_versions(self):
def test_purging_past_the_retention_deletes_the_versions(self):
def test_a_released_video_leaves_no_version_and_no_part(self):
    # versions made; remove_moved(id) -> versions dir holds no file with this id
def test_a_release_during_an_encode_stops_it_and_lands_nothing(self):
    # the fake encode records `started` and blocks; remove_moved(id) from another thread: the process stub's kill() was called,
    # the encode then returns True -> still no file and no part for this id
def test_a_version_that_cannot_be_deleted_refuses_the_release_and_changes_nothing(self):
    # Path.unlink patched to raise PermissionError for the version file: remove_moved raises PhotoBusy;
    # library.get(id) is still there, the original exists, library.json still lists it
def test_release_answers_409_when_a_version_is_in_use(self):
    # through the media/release route (as test_photo.py calls it): status 409, the message above, the photo still listed
```

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_versions -v`. Expected: the new tests fail (versions left behind, `PhotoBusy` unknown).
- [ ] **Step 3: Implement** the four changes.
- [ ] **Step 4: Run** `.venv/Scripts/python -m unittest discover -s tests -t . -p "test_photo*.py"` and `.venv/Scripts/python -m unittest tests.test_locked_folder -v` (or the Locked Folder test modules that exist: `ls tests | grep locked`). Expected: all pass.
- [ ] **Step 5: Commit** `photos: a video's lighter versions follow it - queued when it enters, kept in the bin, deleted when erased, and deleted first when it is released to a protected store, which is refused if one can't be (change 21)`.

### Task 5: The route, the item's list and the status

**Files:**
- Modify: `satellites/native/photo/api.py` (`routes`, `_serve`), `satellites/native/photo/gallery.py` (`item`, its three callers, `library_view`), `satellites/native/photo/library.py` (`summary`), `satellites/native/photo/ui.json` (the caption only), `docs/satellites/photo.md`
- Test: `engine/tests/test_photo_versions.py`, `engine/tests/test_photo_gallery.py`

**Interfaces:**
- Consumes: `VideoVersions.listing`, `source`, `want`, `status`.
- Produces:
  - `GET versions/{id}/{name}`: 405 for another method; `unknown photo` for an id the active library lacks; 404 for a name not in the video's listing or not ready (and `want(id)`); otherwise `file_response(source, content type, IMMUTABLE)`, with `video/mp4` for a made version and the original's own type for a light one.
  - `gallery.item(photo, favorites, physical=None, versions=None)`: a video's entry gains `"versions": versions.listing(photo)` (`[]` without `versions`); an image has no `versions` key. `library_view`, `album_view`/`search_view` (the callers at the `item(` call sites) pass `library(satellite).versions`; the opened-file page does not, and the media picker's list (`media_view`) is unchanged.
  - Serving a video's **original** through `originals/{id}` calls `versions.want(id)`.
  - `library.summary()` gains `"video_versions": versions.status()`.
  - `gallery.library_view` gains `"versions_note"`: `"Video versions: 120 of 340 ready"` while `ready < wanted`, with `" · the disk limit is reached"` appended when it is; None otherwise. `ui.json`'s library page shows it as a caption under the existing `$.tools` one: `{"type": "text", "style": "caption", "text": "$.versions_note", "visible": "$.versions_note"}`.

- [ ] **Step 1: Write the failing tests** (class `VersionRoutesTest`, through the API as `test_photo_trash.py`'s `PhotoTrashApiTest` does):

```python
def test_a_made_version_is_served_as_mp4_with_ranges(self):
    # GET versions/<id>/720p -> 200, Content-Type video/mp4, Accept-Ranges bytes; with "Range: bytes=0-3" -> 206 and 4 bytes
def test_a_light_version_serves_the_original(self):
def test_a_version_not_ready_is_404_and_moves_the_video_to_the_front(self):
def test_an_unknown_name_an_image_and_a_binned_video_are_refused(self):
    # versions/<id>/1080p, versions/<image id>/720p, versions/<binned id>/720p -> not 200; versions/<id>/../x never reaches a file
def test_playing_the_original_moves_the_video_to_the_front(self):
def test_the_gallery_lists_a_video_s_versions_and_none_for_an_image(self):
    # gallery -> the video's item has "versions" == listing; the image's item has no "versions" key
def test_the_note_counts_and_goes_away_when_all_are_ready(self):
    # "Video versions: 0 of 1 ready", then None once both are made
```

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_photo_versions -v`. Expected: `unknown endpoint 'versions/...'` failures.
- [ ] **Step 3: Implement** the route, the item's list, the note and the caption. In `docs/satellites/photo.md`, add a "Video versions" section (what is made, where, the two settings, the lifecycle, the route) and the route to its "API" table.
- [ ] **Step 4: Run** `.venv/Scripts/python -m unittest discover -s tests -t . -p "test_photo*.py"` and `.venv/Scripts/python -m unittest tests.test_ui_contract -v` (the caption must validate). Expected: all pass.
- [ ] **Step 5: Commit** `photos: a video's lighter versions are served and listed - versions/{id}/{name} with ranges, a light original served in a version's place, each video's list in the gallery, playing a video moves it to the front of the queue, a note while they are being made (change 21)`.

### Task 6: Contract change 21 and the rule both clients share

**Files:**
- Modify: `contracts/ui/vocabulary.json` (`media_viewer_keys`), `engine/starcore/ui_contract.py` (`check_viewer`), `contracts/ui/fixtures/documents.json`, `satellites/native/photo/ui.json` (the four viewers whose `video` is `originals/{$.id}`), `docs/reference/ui-contract.md`
- Create: `contracts/ui/fixtures/versions.json`
- Test: `engine/tests/test_ui_contract.py`

**Interfaces:**
- Produces the declaration: `"versions": {"items": "$.versions", "video": "versions/{$.id}/{$value}"}`. `items` is a binding to the item's list of `{name, label, short, ready}`, in the order offered; `video` is a route in which `$value` is the chosen entry's `name` (the contract's own "the value chosen", as in `more.route`). Both keys are required, no other key is allowed, and `versions` needs the viewer's `video`.
- Produces `contracts/ui/fixtures/versions.json`, the rule Tasks 7 and 8 implement as `pickVersion(choice, versions, metered)` returning `{play, label}`:
  - `choice` is `"auto"`, `"original"` or a version's name; anything else (or nothing stored) is `"auto"`. `versions` is the item's list. `metered` is true, false or null (unknown, treated as false).
  - `"original"` plays the original: `{play: null, label: "Original"}`.
  - `"auto"`: when `metered` is true, the first ready entry of the list, else the original. Label `"Auto · " + (entry.label or "Original")`.
  - a name: that entry if it is listed and ready; else the ready entry with the largest `short` below that name's `short` (the name's own `short` is read from the list, or from its digits when it is not listed: `"720p"` is 720); else the original. Label: the label of what plays, or `"Original"`.
  - `afterError(failed, versions, tried)`: what to play when a source fails, or null when nothing is left. `failed` is a version's name, or null for the original; `tried` is the list of what has already failed in this viewing (names, and `"original"`). A failed version gives `"original"` unless the original was tried; a failed original gives the first ready entry's `name` that was not tried; otherwise null.
  - Fixture shape: `{"_about": "...", "pick": [{"why", "choice", "metered", "versions", "play", "label"}], "after": [{"why", "failed", "tried", "versions", "next"}]}`, with at least these cases: auto unmetered → original; auto metered, both ready → `720p`, `"Auto · 720p"`; auto metered, only 480p ready → `480p`; auto metered, none ready → null, `"Auto · Original"`; auto with `metered: null` → original; `"720p"` ready → `720p`; `"720p"` not ready, 480p ready → `480p`, label `"480p"`; `"720p"` on a list holding only 480p (ready) → `480p`; `"480p"` not ready with 720p ready → null, `"Original"` (never a heavier version); `"original"` → null; an empty list with any choice → null; an unknown stored choice `"1080p"` → as auto; after a failed `720p` with nothing tried → `"original"`; after a failed original with 720p ready → `"720p"`; after a failed original with none ready → null; after a failed original when `720p` was tried and 480p is ready → `"480p"`; after a failed `720p` when the original was tried → null.

- [ ] **Step 1: Write the failing tests** in `engine/tests/test_ui_contract.py`, and the fixture documents they read: one valid document in `documents.json` (a media-grid whose viewer declares `versions`, with a `_why` naming change 21), and invalid ones checked by name:

```python
def test_a_viewer_s_versions_need_items_a_route_and_the_viewer_s_video(self):
    # {"versions": {"items": "$.versions"}}                      -> an error at ...viewer.versions.video
    # {"versions": {"video": "v/{$.id}/{$value}"}}               -> an error at ...viewer.versions.items
    # {"image": "o/{$.id}", "versions": {...both...}} (no video) -> an error at ...viewer.versions
    # {"video": ..., "versions": {..., "label": "x"}}            -> an unknown key error
    # {"video": ..., "versions": {"items": "$.versions", "video": "/abs/{$value}"}} -> the unsafe route error
```

- [ ] **Step 2: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_ui_contract -v`. Expected: the valid document is refused (`unknown key 'versions'`) and the new test fails.
- [ ] **Step 3: Implement**: the vocabulary key, `check_viewer`, the fixture file, Photos' four viewers, and in `docs/reference/ui-contract.md` a "Video versions (change 21)" entry under the media-grid's viewer (the declaration, the entry's fields, that `video` stays the original, the Auto rule, that a viewer without it shows no control) plus `versions` in the block table's row.
- [ ] **Step 4: Run** `cd engine && .venv/Scripts/python -m unittest tests.test_ui_contract tests.test_client_modularity -v`, then `node --test contracts/ui/tests/web.test.mjs` and `cd mobile && npx jest __tests__/uiContract.test.ts`. Expected: all pass (the clients read the new document as they read every fixture document).
- [ ] **Step 5: Commit** `ui contract: a viewer's video versions - viewer.versions binds an item's list of lighter versions and the route of one, the original stays the viewer's video; the rule of what plays as a shared fixture; Photos' viewers declare it (change 21)`.

### Task 7: The web player

**Files:**
- Create: `mission_control/ui/versions.js`
- Modify: `mission_control/ui/gallery.js` (the viewer's stage and top bar), `mission_control/ui/ui.css`, `contracts/ui/tests/web.test.mjs`
- Test: `contracts/ui/tests/web.test.mjs`, `mission_control/tests/gallery.test.mjs`

**Interfaces:**
- Consumes: `contracts/ui/fixtures/versions.json`; `host.preferences` (`get`, `set`), as the grid's size uses it; `openMenu` of `mission_control/ui/menu.js`.
- Produces, in `versions.js`:
  - `pickVersion(choice, versions, metered) -> {play: string | null, label: string}` and `afterError(failed, versions, tried) -> string | null`, per the fixture;
  - `VERSION_CHOICE_KEY = "video-version"`;
  - `isMetered(connection = globalThis.navigator?.connection) -> boolean | null`: true when `connection.type === "cellular"` or `connection.saveData === true`, false when a connection object says neither, null without one;
  - `versionEntries(choice, versions) -> [{value, label, note, disabled, selected}]`: Auto, Original, then each listed version; a version not ready has `note: "preparing"` and `disabled: true`; `selected` marks the stored choice.

Behaviour in `gallery.js`, for a video whose viewer declares `versions` and whose list is not empty:
- the source is `spec.versions.video` resolved with `$value` = the picked name, or `spec.video` when the pick is the original;
- a pill button in `.ui-viewer-top` (class `ui-viewer-version`, `aria-haspopup="menu"`, its label `"Quality: " + label`) opens the menu of `versionEntries`; choosing stores the choice and swaps the source, keeping `currentTime` and whether it was playing, with the poster shown until the new source can play;
- **an error** asks `afterError` what to play next, with what already failed for this video: a version that fails (a 404, a network error) gives way to the original, the original to a ready version, and the pill then reads what plays; only a null answer shows "This video can't be played here.";
- an image, a video with an empty list and a viewer without `versions` are drawn exactly as today.

- [ ] **Step 1: Write the failing tests.** In `contracts/ui/tests/web.test.mjs`: every `pick` and `after` case of the fixture against `pickVersion` and `afterError`. In `mission_control/tests/gallery.test.mjs`:

```js
test("a metered connection is cellular or one asking to save data", () => {
    assert.equal(isMetered({ type: "cellular" }), true);
    assert.equal(isMetered({ type: "wifi", saveData: true }), true);
    assert.equal(isMetered({ type: "wifi", saveData: false }), false);
    assert.equal(isMetered(undefined), null);
});
test("the menu offers Auto, Original and each version, a version being prepared disabled", () => {
    const entries = versionEntries("480p", [{ name: "720p", label: "720p", short: 720, ready: false }, { name: "480p", label: "480p", short: 480, ready: true }]);
    assert.deepEqual(entries.map(entry => entry.value), ["auto", "original", "720p", "480p"]);
    assert.deepEqual(entries[2], { value: "720p", label: "720p", note: "preparing", disabled: true, selected: false });
    assert.equal(entries[3].selected, true);
});
```

- [ ] **Step 2: Run** `node --test contracts/ui/tests/web.test.mjs mission_control/tests/gallery.test.mjs`. Expected: the import of `versions.js` fails.
- [ ] **Step 3: Implement** `versions.js`, the viewer changes and the pill's style (tokens only; the selected menu entry in the accent colour).
- [ ] **Step 4: Run** `node --test contracts/ui/tests/web.test.mjs mission_control/tests/` and `cd engine && .venv/Scripts/python -m unittest tests.test_client_modularity -v`. Expected: all pass.
- [ ] **Step 5: Commit** `web: the viewer offers a video's lighter versions - a pill with Auto, Original and each version, the choice kept on the device, a version on a metered connection, the position kept on a switch, the original when a version is gone and a version when the original can't play (change 21)`.

### Task 8: The Android player

**Files:**
- Create: `mobile/src/satellites/ui/versions.ts`, `mobile/__tests__/uiVersions.test.tsx`
- Modify: `mobile/src/satellites/ui/MediaGrid.tsx` (`MediaViewer`, `ViewerPage`), `mobile/src/media/native.ts`, `mobile/android/app/src/main/java/com/starcore/mobile/media/StarCoreAudioModule.kt`, `mobile/__tests__/uiContract.test.ts`
- Test: `mobile/__tests__/uiContract.test.ts`, `mobile/__tests__/uiVersions.test.tsx`

**Interfaces:**
- Consumes: the fixture; `context.preferences` (`UiPreferences`: `peek`, `get`, `set`); `Sheet` of `RowMenu.tsx`; `react-native-video`'s ref (`seek`), `onProgress`, `onLoad`, `paused`.
- Produces:
  - `versions.ts`: `pickVersion`, `afterError`, `versionEntries`, `VERSION_CHOICE_KEY = 'video-version'`, with the web's signatures and results;
  - `native.ts`: `isNetworkMetered(): Promise<boolean | null>` on the audio effects object, resolving null when the native module is absent;
  - Kotlin: `@ReactMethod fun isNetworkMetered(promise: Promise)` in `StarCoreAudioModule`: null without an active network with internet, else `!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)`.

Behaviour in `MediaViewer`, for the current entry when it is a video with a non-empty `versions` list:
- a pill in `viewerTop` (the existing `ViewerButton` look with text, `accessibilityRole="button"`, `accessibilityLabel={"Quality: " + label}`, `testID="viewer-version"`) opens a `Sheet` listing `versionEntries`; a version being prepared is disabled and reads "720p · preparing";
- the network is read once when the viewer opens and again when the shown video changes;
- the picked source goes to `ViewerPage` as `video`; switching keeps the position (the last `onProgress` time, sought in `onLoad`) and the paused state;
- an error asks `afterError`, as on the web: a failed version gives way to the original, a failed original to a ready version, and only a null answer shows "This video can't be played here.";
- nothing changes for an image, an empty list, or a viewer without `versions`.

- [ ] **Step 1: Write the failing tests.** In `uiContract.test.ts`: every fixture case against `pickVersion` and `afterError`. In `uiVersions.test.tsx` (the render helpers of `uiPaging.test.tsx`, `react-native-video` mocked to a component that records its props):

```tsx
it('shows no pill for a video without versions', ...)            // queryByTestId('viewer-version') is null
it('plays the original on an unmetered network and names it', ...) // source.uri ends with originals/v1; label "Quality: Auto · Original"
it('plays the 720p version on a metered network', ...)            // isNetworkMetered resolves true -> uri ends with versions/v1/720p
it('remembers a choice and plays it for the next video', ...)     // choose 480p in the sheet -> preferences.set('video-version', '480p'); next video's uri ends with /480p
it('offers a version being prepared as disabled', ...)
it('plays the original when a version fails, and a version when the original fails', ...) // call the recorded onError
it('says the video can\'t be played when nothing is left', ...)
```

- [ ] **Step 2: Run** `cd mobile && npx jest __tests__/uiContract.test.ts __tests__/uiVersions.test.tsx`. Expected: `Cannot find module '../src/satellites/ui/versions'`.
- [ ] **Step 3: Implement** `versions.ts`, the native method on both sides, and the viewer changes.
- [ ] **Step 4: Run** `cd mobile && npm test`, `npm run typecheck`, `npm run lint`. Expected: all pass (a first-run failure in `uiActions.test.tsx` from a leaked list task is a known flake: rerun that file alone).
- [ ] **Step 5: Commit** `android: the viewer offers a video's lighter versions - a pill and a sheet with Auto, Original and each version, the choice kept on the device, a version on a metered network (a VPN over mobile data and a hotspot included), the position kept on a switch, the same fallbacks as the web (change 21)`.

### Task 9: Runs on both clients, and the docs

**Files:**
- Modify: `CHANGELOG.md`, `docs/project/remaining-work.md`, `docs/project/video-versions-design.md` (status), `docs/project/roadmap.md` if it lists Photos' video limits, `CLAUDE.md` ("Current state")

- [ ] **Step 1: An isolated demo engine** (its own data directory and test account, never the real configuration) with generated clips made by FFmpeg: a landscape 1080p, a portrait one with a rotation tag, a 4K, a 720p, a 480p, one without sound, one at a low bit rate (light), one HEVC. Start it with services on and wait for the note to disappear.
- [ ] **Step 2: Check on the server**: `versions/` holds the expected files only (none for the 480p clip, only `480p` for the 720p clip, none for the light clip's `720p`); `ffprobe` shows each version's size, no rotation and the same sound codec as its original; the Engine stayed responsive while encoding (the library page loads in its usual time).
- [ ] **Step 3: Check in the browser** (the built-in browser on the demo): the pill and its menu on a video, not on an image; each choice plays and survives a reload; switching in the middle keeps the position; the HEVC original falls to a version if the browser can't play it; in the Locked Folder and the file browser the viewer has no pill. Record what the network panel loaded for each choice.
- [ ] **Step 4: The release move**: move a video with made versions into the protected store through the interface; check that `versions/` no longer holds a file with its id.
- [ ] **Step 5: Build the APK** (`mobile/scripts/build-release.ps1` with a JDK 17) and check on `emulator-5554` against the demo server: the pill and the sheet, each choice plays, the choice survives leaving the viewer, a switch keeps the position, a portrait version is upright. Set the emulator's network to metered (`adb -s emulator-5554 shell cmd netpolicy set metered-network <wifi id> true`, or the Wi-Fi's "Treat as metered" setting) and check Auto reads "Auto · 720p". Remove the demo server entry afterwards; leave the others.
- [ ] **Step 6: Run every check**: `cd engine && .venv/Scripts/python -m unittest discover -s tests -t .`, `node --test contracts/ui/tests/web.test.mjs mission_control/tests/`, `cd mobile && npm test && npm run typecheck && npm run lint`. Expected: all pass, the known Windows flake aside.
- [ ] **Step 7: Write the docs**: `CHANGELOG.md` (the feature, the two settings, that a new APK is needed); `remaining-work.md` (what is left: the Wi-Fi start of an original whose index is at the end, adaptive streaming as a possible later step, anything the runs could not cover, the owner's phone on mobile data); the design's status to implemented; `CLAUDE.md`'s "Current state" with one entry.
- [ ] **Step 8: Commit** `photos: lighter video versions run on both clients - fixes from the browser and the emulator; docs, changelog (change 21)`.

After this plan: a security review of Task 4 and the sweep (the design's "Model and effort"), then, with the owner's explicit approval only, the update of the production server, where the versions of the existing library are made in the background over about a day.
