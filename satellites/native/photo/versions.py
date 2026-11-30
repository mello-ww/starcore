"""A video's lighter versions: copies at a lower resolution and a capped bit rate, made in
advance so a video plays on a connection its original is too heavy for (UI contract 1.2,
change 21; docs/satellites/photo.md, "Video versions").

The rules are here, as pure functions of a library record: which versions a video gets, when
its original is light enough to stand in for one, and what fits under the disk limit. Then
the store (VideoVersions): the files, the queue of what is left to make, and the worker.
"""

from collections import deque
from pathlib import Path
import os
import re
import secrets
import shutil
import threading
import time

from . import videos

PROFILES = {
    "720p": {"short": 720, "video_kbps": 2500, "peak_kbps": 3000, "h264": "high"},
    "480p": {"short": 480, "video_kbps": 1000, "peak_kbps": 1200, "h264": "main"},
}
# the order they are offered and made in: the larger first
NAMES = ("720p", "480p")
# an original whose own bit rate is within this much of a version's is played in its place
LIGHT_FACTOR = 1.2
# the sound is the original's own, copied; this is only the most it is assumed to weigh
AUDIO_ESTIMATE_KBPS = 320


def short_side(photo: dict):
    """The smaller of the width and height it is shown at, or None without both."""
    width, height = photo.get("width"), photo.get("height")
    if not _positive(width) or not _positive(height):
        return None
    return min(width, height)


def names_for(photo: dict) -> list:
    """The versions this video gets: those smaller than it is, the larger first. None for an
    image, or a video whose size isn't known - a version is never an enlargement."""
    if photo.get("media_type") != "video":
        return []
    short = short_side(photo)
    if short is None:
        return []
    return [name for name in NAMES if PROFILES[name]["short"] < short]


def is_light(photo: dict, name: str) -> bool:
    """Whether the original already weighs about what this version would: it is then played
    in the version's place, and none is made. Unknown without a duration, so not light."""
    duration, size = photo.get("duration"), photo.get("size")
    if not _positive(duration) or not _positive(size):
        return False
    return size * 8 / duration <= LIGHT_FACTOR * PROFILES[name]["video_kbps"] * 1000


def estimate_bytes(photo: dict, name: str) -> int:
    """The most this version should weigh once made (its peak bit rate throughout): nothing
    when the original stands in for it, and nothing that can be told without a duration.

    The most, not the likeliest, on purpose: a video that fits under the disk limit by this
    figure still fits once its versions are made and counted at their real, smaller size, so
    making a version never pushes its own video out again."""
    duration = photo.get("duration")
    if not _positive(duration) or is_light(photo, name):
        return 0
    return int((PROFILES[name]["peak_kbps"] + AUDIO_ESTIMATE_KBPS) * 1000 / 8 * duration)


def taken_key(photo: dict) -> str:
    return photo.get("captured_at") or photo.get("imported_at") or ""


def inside_limit(videos: list, actual: dict, limit_bytes: int) -> set:
    """The ids of the videos whose versions fit under the disk limit: the newest first, each
    counted at what its versions weigh (`actual`, by (id, name), for one whose real size is
    known, the estimate otherwise), until one doesn't fit. Every older one is then left out too, so what
    is kept is always the most recent stretch of the library and never changes with the order
    the versions happened to be made in."""
    kept, total = set(), 0
    for photo in sorted(videos, key=lambda photo: (taken_key(photo), photo["id"]), reverse=True):
        total += sum(actual.get((photo["id"], name), estimate_bytes(photo, name)) for name in names_for(photo))
        if total > limit_bytes:
            break
        kept.add(photo["id"])
    return kept


def _positive(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0


# ---------- the store, the queue and the worker ----------

GIGABYTE = 1024 ** 3
DEFAULT_LIMIT_GB = 100
# before a version FFmpeg couldn't make is tried again (unless FFmpeg itself changed): after
# its first failure, its second, and every one after that. A video FFmpeg can't convert, or an
# FFmpeg that can't encode at all, then costs a try a day instead of two every few minutes.
RETRY_DELAYS = (300, 3600, 86400)
# after this many failures a version no longer counts as one being made: it is still tried,
# but the library's note stops waiting for it
GIVE_UP_AFTER = 3
# no version is made while the library's disk has less than this free: the versions are a
# convenience, the room is the library's own (its originals, its index)
FREE_RESERVE_BYTES = 5 * 1024 ** 3
# how long the worker sleeps with nothing to do before it looks at the whole library again
IDLE_SECONDS = 300
# how long a release waits for the FFmpeg it stopped to let go of its file
STOP_SECONDS = 10

_VERSION_FILE = re.compile(r"^([0-9a-f]+)-([0-9a-z]+)\.mp4$")
_PART_FILE = re.compile(r"^\.([0-9a-f]+)-[0-9a-z]+\.[0-9a-f]+\.part$")


def _now() -> float:
    return time.monotonic()


class VersionBusy(Exception):
    """A version (or one being made) could not be deleted, so its video still has a copy here."""


class VideoVersions:
    """The versions of one library's videos: the files under <root>/versions/, what is made of
    them, the queue of what is left to make, and the one thread that makes it.

    Locks: the library's `_changing` is always taken before this store's own, never after.
    """

    def __init__(self, library, encode=None):
        self.library = library
        self.root = library.root / "versions"
        self.enabled = True
        self.limit_bytes = DEFAULT_LIMIT_GB * GIGABYTE
        self._encode = encode
        self._lock = threading.RLock()
        self._made = {}        # (photo id, version name) -> its size on disk
        self._removed = {}     # the same, for versions the disk limit removed: their real size is still known
        self._queue = deque()  # photo ids, the next first
        self._failures = {}    # (photo id, version name) -> (the FFmpeg tried, when, how many times)
        self._running = None   # the encode in progress: {"id", "process", "cancelled", "part"}
        self._inside = None    # the ids under the disk limit, until something changes
        self._refill_due = False
        self._thread = None
        self._stopping = threading.Event()
        self._wake = threading.Event()
        self._scan()

    # ---------- settings ----------

    def configure(self, config) -> None:
        """Takes the Satellite's settings: whether versions are made, and the disk they may use."""
        enabled = bool(config.get("video_versions", True))
        try:
            limit = max(int(config.get("video_versions_limit_gb", DEFAULT_LIMIT_GB)), 1) * GIGABYTE
        except (TypeError, ValueError):
            limit = DEFAULT_LIMIT_GB * GIGABYTE
        with self._lock:
            if (enabled, limit) == (self.enabled, self.limit_bytes):
                return
            self.enabled, self.limit_bytes = enabled, limit
            self._inside = None
            self._refill_due = True
        self._wake.set()

    @property
    def available(self) -> bool:
        return self.enabled and videos.thumbnails_available()

    # ---------- what a video has ----------

    def path(self, photo_id: str, name: str) -> Path:
        return self.root / photo_id[:2] / f"{photo_id}-{name}.mp4"

    def listing(self, photo: dict) -> list:
        """A video's versions as a viewer offers them: each one it gets, made yet or not. None
        for an image, a binned video, one outside the disk limit, or with nothing to make them."""
        if not self._offered(photo):
            return []
        with self._lock:
            return [{"name": name, "label": name, "short": PROFILES[name]["short"],
                     "ready": is_light(photo, name) or (photo["id"], name) in self._made}
                    for name in names_for(photo)]

    def source(self, photo: dict, name: str):
        """The file that plays as this version: the original itself when it is already as
        light, the version once made, None when there is nothing to play yet (or ever)."""
        if name not in names_for(photo) or not self._offered(photo):
            return None
        if is_light(photo, name):
            return self.library.original_path(photo)
        with self._lock:
            return self.path(photo["id"], name) if (photo["id"], name) in self._made else None

    def status(self) -> dict:
        """How far along the work is: the videos under the limit that need a version made, how
        many have all of theirs, and whether the limit keeps some videos without any."""
        wanted = ready = 0
        limit_reached = False
        if not self.available:
            # nothing is being made, so nothing is waited for
            return {"wanted": 0, "ready": 0, "limit_reached": False}
        with self._lock:
            inside = self._inside_ids()
            for photo in self._videos():
                if photo.get("trashed_at"):
                    continue
                needed = [name for name in names_for(photo)
                          if not is_light(photo, name) and not self._given_up(photo["id"], name)]
                if not needed:
                    continue
                if photo["id"] not in inside:
                    limit_reached = True
                    continue
                wanted += 1
                ready += all((photo["id"], name) in self._made for name in needed)
        return {"wanted": wanted, "ready": ready, "limit_reached": limit_reached}

    def short_of_space(self) -> bool:
        """Whether the library's disk is too full for another version to be made."""
        try:
            return shutil.disk_usage(self.library.root).free < FREE_RESERVE_BYTES
        except OSError:
            return False

    # ---------- the queue ----------

    def enqueue(self, photo_id: str) -> None:
        """A video that just entered the library: its versions are made after those waiting."""
        with self._lock:
            self._inside = None
            if photo_id not in self._queue:
                self._queue.append(photo_id)
        self._wake.set()

    def want(self, photo_id: str) -> None:
        """A video someone is watching: its versions are made next. Nothing for one that gets
        none (outside the disk limit, already complete), so asking costs nothing."""
        photo = self.library._photos.get(photo_id)
        if photo is None or not self._offered(photo):
            return
        with self._lock:
            if not self._missing(photo):
                return
            if photo_id in self._queue:
                self._queue.remove(photo_id)
            self._queue.appendleft(photo_id)
        self._wake.set()

    def refill(self) -> None:
        """Looks at the whole library again: removes the versions of the videos the disk limit
        leaves out, and queues every other video with a version to make, the newest first."""
        with self._lock:
            self._inside = None
            self._refill_due = False
            self._evict()
            if not self.available:
                self._queue.clear()
                return
            inside = self._inside_ids()
            waiting = [photo for photo in self._videos()
                       if photo["id"] in inside and not photo.get("trashed_at") and self._missing(photo)]
            waiting.sort(key=lambda photo: (taken_key(photo), photo["id"]), reverse=True)
            self._queue = deque(photo["id"] for photo in waiting)

    def run_next(self) -> bool:
        """Makes one version: the first one missing of the first video waiting. False when
        there was nothing to make."""
        if not self.available or self.short_of_space():
            return False
        while True:
            with self._lock:
                if not self._queue:
                    return False
                photo_id = self._queue[0]
                photo = self.library._photos.get(photo_id)
                missing = self._missing(photo) if photo is not None and self._offered(photo) else []
                if not missing:
                    self._queue.popleft()
                    continue
                name = missing[0]
                part = self.path(photo_id, name).with_name(f".{photo_id}-{name}.{secrets.token_hex(4)}.part")
                self._running = {"id": photo_id, "process": None, "cancelled": False, "part": part}
            self._make(photo, name, part)
            return True

    # ---------- when a video leaves ----------

    def forget(self, photo_id: str, strict: bool = False) -> None:
        """Removes everything of a video: its versions, one being made (FFmpeg is stopped), and
        its place in the queue. A file that can't be deleted now (on Windows, one being
        streamed) is left for the next sweep, unless `strict`: then VersionBusy is raised,
        because the caller must not go on while a copy of the video is still here."""
        remaining = []
        with self._lock:
            self._inside = None
            if photo_id in self._queue:
                self._queue.remove(photo_id)
            running = self._running
            if running is not None and running["id"] == photo_id:
                running["cancelled"] = True
                _stop(running["process"])
            for key in [key for key in self._made if key[0] == photo_id]:
                if _delete(self.path(*key)):
                    del self._made[key]
                else:
                    remaining.append(key[1])
            folder = self.root / photo_id[:2]
            if folder.is_dir():
                # and by what is on the disk, in case a version is there that this store never
                # recorded: nothing of the video may stay
                for stray in folder.glob(f"{photo_id}-*.mp4"):
                    if not _delete(stray) and stray.name not in remaining:
                        remaining.append(stray.name)
            for known in (self._failures, self._removed):
                for key in [key for key in known if key[0] == photo_id]:
                    del known[key]
            if folder.is_dir():
                for part in folder.glob(f".{photo_id}-*.part"):
                    if not _delete(part):
                        remaining.append(part.name)
        if strict and remaining:
            raise VersionBusy(f"a lighter version of '{photo_id}' is in use")

    def sweep(self) -> int:
        """Deletes what has no reason to be under versions/: a half-written file, a name that
        isn't a version's, a version of a video the library no longer holds (a move or an erase
        that was interrupted), of one the disk limit leaves out, or one it no longer gets.
        A binned video's are kept. How many files it deleted."""
        deleted = 0
        if not self.root.is_dir():
            return 0
        with self._lock:
            inside = self._inside_ids()
            running = self._running["part"] if self._running else None
            for path in [path for path in self.root.rglob("*") if path.is_file()]:
                if path == running:
                    continue
                match = _VERSION_FILE.match(path.name)
                photo = self.library._photos.get(match.group(1)) if match else None
                keep = (photo is not None and path == self.path(photo["id"], match.group(2))
                        and photo["id"] in inside and match.group(2) in names_for(photo)
                        and not is_light(photo, match.group(2)))
                if keep:
                    continue
                if _delete(path):
                    deleted += 1
                    if match:
                        self._made.pop((match.group(1), match.group(2)), None)
        return deleted

    # ---------- the worker ----------

    def start(self) -> None:
        """Clears what an earlier run left behind, queues what is left to make, and starts the
        thread that makes it."""
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stopping = threading.Event()
            self.sweep()
            self.refill()
            self._thread = threading.Thread(target=self._work, args=(self._stopping,),
                                            name="starcore-photo-versions", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            thread, self._thread = self._thread, None
            self._stopping.set()
            running = self._running
            if running is not None:
                # nothing half-made outlives the server: it is made again at the next start
                running["cancelled"] = True
                _stop(running["process"], wait=False)
        self._wake.set()
        if thread is not None:
            thread.join(timeout=5)

    def _work(self, stopping) -> None:
        while not stopping.is_set():
            try:
                if self._refill_due:
                    self.refill()
                if self.run_next():
                    continue
            except Exception as error:  # never the end of the thread: the next video still gets its versions
                print(f"[WARNING]: a video's lighter version could not be made ({error}).")
            if not self._wake.wait(IDLE_SECONDS) and not stopping.is_set():
                # nothing was asked for a while: a failure may be due again, a video may have come back
                self._refill_due = True
            self._wake.clear()

    # ---------- inside ----------

    def _make(self, photo: dict, name: str, part: Path) -> None:
        photo_id = photo["id"]
        target = self.path(photo_id, name)
        made = False
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            encode = self._encode or videos.encode_version
            made = bool(encode(self.library.original_path(photo), part, PROFILES[name],
                               photo.get("duration"), self._started))
        except Exception as error:
            print(f"[WARNING]: a lighter version of '{photo_id}' could not be made ({error}).")
        # landed under the lock every change of a video's state takes: a video that left while
        # FFmpeg ran (erased, or moved to a protected store) never gets a version afterwards
        with self.library._changing:
            with self._lock:
                running, self._running = self._running, None
                cancelled = running is None or running["cancelled"]
                if made and not cancelled and photo_id in self.library._photos and part.is_file():
                    os.replace(part, target)
                    self._made[(photo_id, name)] = target.stat().st_size
                    self._failures.pop((photo_id, name), None)
                    self._inside = None
                    self._evict()
                    return
                _delete(part)
                if not cancelled:
                    binary = videos._load_ffmpeg()
                    before = self._failures.get((photo_id, name))
                    count = before[2] + 1 if before is not None and before[0] == binary else 1
                    self._failures[(photo_id, name)] = (binary, _now(), count)

    def _started(self, process):
        """Told of each FFmpeg an encode starts. False when the encode was cancelled meanwhile
        (its video left, or the server is stopping): the process is then stopped by its
        starter, and no other is started for this encode."""
        with self._lock:
            running = self._running
            if running is None or running["cancelled"]:
                return False
            running["process"] = process
            return True

    def _offered(self, photo: dict) -> bool:
        if photo.get("media_type") != "video" or photo.get("trashed_at") or not self.available:
            return False
        with self._lock:
            return photo["id"] in self._inside_ids()

    def _missing(self, photo: dict) -> list:
        """The versions still to make for this video, leaving out one that failed a moment ago."""
        return [name for name in names_for(photo)
                if not is_light(photo, name) and (photo["id"], name) not in self._made
                and not self._failed_recently(photo["id"], name)]

    def _failed_recently(self, photo_id: str, name: str) -> bool:
        failure = self._failures.get((photo_id, name))
        if failure is None:
            return False
        binary, when, count = failure
        delay = RETRY_DELAYS[min(count, len(RETRY_DELAYS)) - 1]
        return videos._load_ffmpeg() == binary and _now() - when < delay

    def _given_up(self, photo_id: str, name: str) -> bool:
        """A version this FFmpeg failed to make several times: no longer waited for."""
        failure = self._failures.get((photo_id, name))
        return failure is not None and failure[2] >= GIVE_UP_AFTER and failure[0] == videos._load_ffmpeg()

    def _videos(self) -> list:
        return [photo for photo in list(self.library._photos.values()) if photo.get("media_type") == "video"]

    def _inside_ids(self) -> set:
        if self._inside is None:
            self._inside = inside_limit(self._videos(), {**self._removed, **self._made}, self.limit_bytes)
        return self._inside

    def _evict(self) -> None:
        """Deletes the versions of the videos the disk limit leaves out."""
        inside = self._inside_ids()
        for key in [key for key in self._made if key[0] not in inside]:
            if _delete(self.path(*key)):
                # still counted at its real size: a version removed for its weight would
                # otherwise fit again by its estimate, and be made and removed in turns
                self._removed[key] = self._made.pop(key)

    def _scan(self) -> None:
        """What is already made, read once from the disk."""
        if not self.root.is_dir():
            return
        for path in self.root.rglob("*.mp4"):
            match = _VERSION_FILE.match(path.name)
            if match and match.group(2) in PROFILES and path == self.path(match.group(1), match.group(2)):
                try:
                    self._made[(match.group(1), match.group(2))] = path.stat().st_size
                except OSError:
                    pass


def _delete(path: Path) -> bool:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        return False
    return True


def _stop(process, wait: bool = True) -> None:
    """Stops an FFmpeg, and by default waits until it has let go of the file it was writing."""
    if process is None:
        return
    try:
        process.kill()
        if wait:
            process.wait(timeout=STOP_SECONDS)
    except Exception:
        pass
