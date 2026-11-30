"""A video's lighter versions (UI contract 1.2, change 21): which versions a video gets, what
fits under the disk limit, how one is encoded, stored, queued, served, and what becomes of it
when its video is binned, erased or released - see "Video versions" in docs/satellites/photo.md."""

from http.client import HTTPConnection
from importlib import import_module
from pathlib import Path
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

from tests.support import start_engine, stop_engine


def versions_module():
    from importlib import import_module
    return import_module("satellites.native.photo.versions")


def videos_module():
    from importlib import import_module
    return import_module("satellites.native.photo.videos")


def configuration_module():
    from importlib import import_module
    return import_module("satellites.native.photo.configuration")


def video(id="a", width=1920, height=1080, duration=60.0, size=127_500_000, taken="2026-01-01T00:00:00"):
    """A library record of a video: by default a minute of 1080p at 17 Mbit/s."""
    return {"id": id, "media_type": "video", "width": width, "height": height, "duration": duration,
            "size": size, "captured_at": taken, "imported_at": taken, "trashed_at": None}


class EngineLoaded(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine()  # loads the satellite package so it can be imported
        cls.versions = versions_module()

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)


class VersionRulesTest(EngineLoaded):
    def test_a_1080p_video_gets_both_versions(self):
        self.assertEqual(self.versions.names_for(video()), ["720p", "480p"])

    def test_a_portrait_video_is_measured_by_its_short_side(self):
        self.assertEqual(self.versions.names_for(video(width=1080, height=1920)), ["720p", "480p"])

    def test_a_720p_video_gets_only_480p_and_a_480p_video_none(self):
        self.assertEqual(self.versions.names_for(video(width=1280, height=720)), ["480p"])
        self.assertEqual(self.versions.names_for(video(width=848, height=480)), [])

    def test_an_image_or_an_unknown_size_gets_none(self):
        self.assertEqual(self.versions.names_for({**video(), "media_type": "photo"}), [])
        self.assertEqual(self.versions.names_for(video(width=None)), [])

    def test_an_original_within_1_2_times_the_bit_rate_is_light(self):
        # 60 s at exactly 3 Mbit/s = 22.5 MB: light for 720p (2.5 * 1.2), not for 480p
        light = video(size=22_500_000)
        self.assertTrue(self.versions.is_light(light, "720p"))
        self.assertFalse(self.versions.is_light(light, "480p"))
        self.assertFalse(self.versions.is_light(video(size=22_500_001), "720p"))
        self.assertFalse(self.versions.is_light(video(duration=None), "720p"))
        self.assertFalse(self.versions.is_light(video(duration=0), "720p"))

    def test_estimate(self):
        # the most it should weigh: its peak and 320 kbit/s of sound, for 60 s
        self.assertEqual(self.versions.estimate_bytes(video(), "720p"), 24_900_000)
        self.assertEqual(self.versions.estimate_bytes(video(), "480p"), 11_400_000)
        self.assertEqual(self.versions.estimate_bytes(video(size=22_500_000), "720p"), 0)
        self.assertEqual(self.versions.estimate_bytes(video(duration=None), "720p"), 0)

    def test_the_limit_keeps_the_newest_and_stops_at_the_first_that_does_not_fit(self):
        new, mid, old = (video("n", taken="2026-03-01T00:00:00"), video("m", taken="2026-02-01T00:00:00"),
                         video("o", taken="2026-01-01T00:00:00"))
        each = self.versions.estimate_bytes(new, "720p") + self.versions.estimate_bytes(new, "480p")
        self.assertEqual(self.versions.inside_limit([old, new, mid], {}, each * 2), {"n", "m"})
        self.assertEqual(self.versions.inside_limit([old, new, mid], {}, each - 1), set())
        # a made file counts at its real size
        self.assertEqual(self.versions.inside_limit([new, mid], {("n", "720p"): each * 2}, each * 2), set())

    def test_a_newer_video_that_does_not_fit_keeps_every_older_one_out(self):
        long = video("long", duration=6000.0, size=12_750_000_000, taken="2026-03-01T00:00:00")
        short = video("short", taken="2026-01-01T00:00:00")
        each = self.versions.estimate_bytes(short, "720p") + self.versions.estimate_bytes(short, "480p")
        self.assertEqual(self.versions.inside_limit([short, long], {}, each), set())

    def test_videos_taken_at_the_same_time_are_ordered_by_id(self):
        first, second = video("b"), video("a")
        each = self.versions.estimate_bytes(first, "720p") + self.versions.estimate_bytes(first, "480p")
        self.assertEqual(self.versions.inside_limit([first, second], {}, each),
                         self.versions.inside_limit([second, first], {}, each))


class VersionSettingsTest(EngineLoaded):
    def test_defaults(self):
        configuration = configuration_module()
        self.assertIs(configuration.DEFAULTS["video_versions"], True)
        self.assertEqual(configuration.DEFAULTS["video_versions_limit_gb"], 100)

    def test_validation(self):
        configuration = configuration_module()
        self.assertIs(configuration.validate("video_versions", "false"), False)
        self.assertIs(configuration.validate("video_versions", True), True)
        self.assertEqual(configuration.validate("video_versions_limit_gb", "100"), 100)
        with self.assertRaises(configuration.ConfigurationError):
            configuration.validate("video_versions_limit_gb", 0)
        with self.assertRaises(configuration.ConfigurationError):
            configuration.validate("video_versions_limit_gb", "much")
        with self.assertRaises(configuration.ConfigurationError):
            configuration.validate("video_versions", "perhaps")


class VersionArgumentsTest(EngineLoaded):
    def test_arguments_copy_the_sound_and_cap_the_video(self):
        args = videos_module().version_arguments("ffmpeg", "in.mp4", "out.part", self.versions.PROFILES["720p"],
                                                 copy_audio=True)
        self.assertEqual(args[0], "ffmpeg")
        self.assertIn("-nostdin", args)
        self.assertEqual(args[args.index("-protocol_whitelist") + 1], "file")
        self.assertEqual(args[args.index("-i") + 1], "file:in.mp4")
        self.assertEqual(args[args.index("-c:v") + 1], "libx264")
        self.assertEqual(args[args.index("-c:a") + 1], "copy")
        self.assertEqual(args[args.index("-maxrate") + 1], "3000k")
        self.assertEqual(args[args.index("-bufsize") + 1], "6000k")
        self.assertEqual(args[args.index("-profile:v") + 1], "high")
        self.assertEqual(args[args.index("-pix_fmt") + 1], "yuv420p")
        self.assertIn("+faststart", args)
        self.assertEqual(args[args.index("-f") + 1], "mp4")
        self.assertEqual(args[-1], "file:out.part")
        self.assertIn("720", args[args.index("-vf") + 1])

    def test_arguments_encode_the_sound_when_asked(self):
        args = videos_module().version_arguments("ffmpeg", "in.mp4", "out.part", self.versions.PROFILES["480p"],
                                                 copy_audio=False)
        self.assertEqual(args[args.index("-c:a") + 1], "aac")
        self.assertEqual(args[args.index("-b:a") + 1], "192k")
        self.assertEqual(args[args.index("-maxrate") + 1], "1200k")
        self.assertEqual(args[args.index("-bufsize") + 1], "2400k")
        self.assertEqual(args[args.index("-profile:v") + 1], "main")


def _top_boxes(path) -> list:
    """The types of an MP4's top-level boxes, in order."""
    found = []
    with open(path, "rb") as file:
        end = os.path.getsize(path)
        position = 0
        while position + 8 <= end:
            file.seek(position)
            header = file.read(16)
            size, box_type = struct.unpack(">I4s", header[:8])
            if size == 1:
                size = struct.unpack(">Q", header[8:16])[0]
            elif size == 0:
                size = end - position
            if size < 8:
                break
            found.append(box_type.decode("latin1"))
            position += size
    return found


class RealEncodeTest(EngineLoaded):
    """The real FFmpeg, when this machine has it (and ffprobe to read what it made): the
    clips are FFmpeg's own test pattern and tone, three seconds each."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.videos = videos_module()
        cls.ffmpeg = cls.videos._load_ffmpeg()
        cls.ffprobe = shutil.which("ffprobe")
        cls.directory = Path(tempfile.mkdtemp(prefix="starcore-versions-clips-"))
        if not cls.ffmpeg or not cls.ffprobe:
            return
        picture = ["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30"]
        tone = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"]
        encode = ["-t", "3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
        cls.landscape = cls._make("landscape.mp4", [*picture, *tone, *encode, "-c:a", "aac", "-b:a", "128k"])
        cls.silent = cls._make("silent.mp4", [*picture, *encode, "-an"])
        cls.pcm = cls._make("pcm.mov", [*picture, *tone, *encode, "-c:a", "pcm_s16le"])
        # a landscape frame a phone held upright tags as turned a quarter
        cls.portrait = cls._make("portrait.mp4", ["-display_rotation", "90", "-i", str(cls.landscape), "-c", "copy"])
        cls.broken = cls.directory / "broken.mp4"
        cls.broken.write_bytes(os.urandom(4096))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.directory, ignore_errors=True)
        super().tearDownClass()

    @classmethod
    def _make(cls, name: str, arguments: list) -> Path:
        target = cls.directory / name
        subprocess.run([cls.ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *arguments, str(target)],
                       check=True, stdin=subprocess.DEVNULL, timeout=120)
        return target

    def setUp(self):
        if not self.ffmpeg or not self.ffprobe:
            self.skipTest("ffmpeg and ffprobe are not installed in this environment")
        self.target = self.directory / f".{self._testMethodName}.part"

    def tearDown(self):
        if self.ffmpeg and self.ffprobe:
            self.target.unlink(missing_ok=True)

    def _streams(self, path) -> dict:
        answer = subprocess.run([self.ffprobe, "-v", "error", "-show_streams", "-of", "json", str(path)],
                                capture_output=True, check=True, timeout=60)
        streams = json.loads(answer.stdout)["streams"]
        return {stream["codec_type"]: stream for stream in streams}

    def _sound_digest(self, path) -> str:
        answer = subprocess.run([self.ffmpeg, "-nostdin", "-v", "error", "-i", str(path), "-map", "0:a", "-c", "copy",
                                 "-f", "md5", "-"], capture_output=True, check=True, timeout=60)
        return answer.stdout.decode().strip()

    def _encode(self, source, name="720p", **options) -> bool:
        return self.videos.encode_version(source, self.target, self.versions.PROFILES[name], **options)

    def test_a_landscape_1080p_clip_becomes_720_high_with_its_index_first(self):
        self.assertTrue(self._encode(self.landscape, duration=3.0))
        picture = self._streams(self.target)["video"]
        self.assertEqual((picture["width"], picture["height"]), (1280, 720))
        self.assertEqual(picture["codec_name"], "h264")
        self.assertEqual(picture["profile"], "High")
        self.assertEqual(picture["pix_fmt"], "yuv420p")
        boxes = _top_boxes(self.target)
        self.assertLess(boxes.index("moov"), boxes.index("mdat"))

    def test_a_480p_version_is_480_high_in_the_main_profile(self):
        self.assertTrue(self._encode(self.landscape, name="480p"))
        picture = self._streams(self.target)["video"]
        self.assertEqual((picture["width"], picture["height"]), (854, 480))
        self.assertEqual(picture["profile"], "Main")

    def test_a_portrait_clip_with_a_rotation_tag_becomes_720_wide_and_upright(self):
        self.assertEqual(self.videos.probe(self.portrait)["width"], 1080)  # the fixture is portrait as shown
        self.assertTrue(self._encode(self.portrait))
        picture = self._streams(self.target)["video"]
        self.assertEqual((picture["width"], picture["height"]), (720, 1280))
        self.assertNotIn("rotate", picture.get("tags", {}))
        self.assertFalse([data for data in picture.get("side_data_list", []) if "rotation" in data])

    def test_the_sound_is_the_original_s_own(self):
        self.assertTrue(self._encode(self.landscape))
        self.assertEqual(self._sound_digest(self.target), self._sound_digest(self.landscape))

    def test_a_clip_without_sound_gets_a_version_without_sound(self):
        self.assertTrue(self._encode(self.silent))
        streams = self._streams(self.target)
        self.assertIn("video", streams)
        self.assertNotIn("audio", streams)

    def test_sound_an_mp4_cannot_hold_is_encoded(self):
        self.assertTrue(self._encode(self.pcm))
        self.assertEqual(self._streams(self.target)["audio"]["codec_name"], "aac")

    def test_a_file_ffmpeg_cannot_read_gives_false_and_no_file(self):
        self.assertFalse(self._encode(self.broken))
        self.assertFalse(self.target.exists())

    def test_a_stopped_encode_gives_false_and_no_file(self):
        self.assertFalse(self._encode(self.landscape, started=lambda process: process.kill()))
        self.assertFalse(self.target.exists())

    def test_a_missing_source_gives_false(self):
        self.assertFalse(self._encode(self.directory / "gone.mp4"))
        self.assertFalse(self.target.exists())


class LibraryWithVideos(EngineLoaded):
    """A library in a temporary directory, with a stand-in for FFmpeg: `encode` writes a few
    bytes where a version goes, unless a test tells it to fail or to wait."""

    def setUp(self):
        from tests.test_photo import photo_library
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-photo-versions-"))
        self.source = self.directory / "source"
        self.source.mkdir()
        self.encoded = []      # (photo id, version name), in the order they were made
        self.attempts = []     # every version name the stand-in was asked for, made or not
        self.again = False     # whether the stand-in asks to start a second FFmpeg, as after a failed run
        self.restarted = []    # what it was answered each time
        self.fail = set()      # version names the stand-in refuses
        self.hold = None       # an Event the stand-in waits for, once it has started
        self.holding = threading.Event()
        self.processes = []
        self.library = photo_library(self.directory / "library")
        self.store = self.library.versions
        self.store._encode = self._encode
        patcher = mock.patch.object(videos_module(), "thumbnails_available", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.addCleanup(self.store.stop)

    def _encode(self, source, destination, profile, duration=None, started=None) -> bool:
        name = next(name for name, known in self.versions.PROFILES.items() if known is profile)
        self.attempts.append(name)
        process = mock.Mock()
        self.processes.append(process)
        if started is not None:
            started(process)
        if self.hold is not None:
            self.holding.set()
            self.hold.wait(10)
        if self.again:
            answer = started(mock.Mock()) if started is not None else None
            self.restarted.append(answer)
            if answer is False:
                return False
        if name in self.fail:
            return False
        Path(destination).write_bytes(b"version " + name.encode())
        self.encoded.append((Path(source).stem, name))
        return True

    def add_video(self, seconds: int, width=1920, height=1080, taken="2026-01-01T00:00:00", megabits=17.0) -> dict:
        """A video `seconds` long (which also makes its content, so its id, its own)."""
        from tests.test_photo_video import mp4
        path = self.source / f"clip-{seconds}-{width}.mp4"
        path.write_bytes(mp4(width=width, height=height, timescale=600, duration=600 * seconds))
        photo = self.library.add_file(path)
        photo["size"] = int(megabits * 1_000_000 / 8 * seconds)
        photo["captured_at"] = taken
        self.store.refill()
        return photo

    def add_image(self) -> dict:
        from tests.test_photo import png
        path = self.source / "picture.png"
        path.write_bytes(png(8, 8))
        return self.library.add_file(path)

    def files(self) -> list:
        root = self.library.root / "versions"
        return sorted(path.name for path in root.rglob("*") if path.is_file())

    def run_all(self) -> int:
        count = 0
        while self.store.run_next():
            count += 1
            self.assertLess(count, 50, "the queue never ends")
        return count


class VideoVersionsTest(LibraryWithVideos):
    def test_a_new_video_lists_its_versions_as_not_ready(self):
        photo = self.add_video(60)
        self.assertEqual(self.store.listing(photo), [
            {"name": "720p", "label": "720p", "short": 720, "ready": False},
            {"name": "480p", "label": "480p", "short": 480, "ready": False}])
        self.assertIsNone(self.store.source(photo, "720p"))

    def test_run_next_makes_one_version_at_a_time_then_reports_nothing_to_do(self):
        photo = self.add_video(60)
        self.assertTrue(self.store.run_next())
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, False])
        self.assertTrue(self.store.run_next())
        self.assertFalse(self.store.run_next())
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, True])
        self.assertEqual(self.files(), [f"{photo['id']}-480p.mp4", f"{photo['id']}-720p.mp4"])
        self.assertEqual(self.store.source(photo, "720p"), self.store.path(photo["id"], "720p"))
        self.assertEqual(self.store.path(photo["id"], "720p"),
                         self.library.root / "versions" / photo["id"][:2] / f"{photo['id']}-720p.mp4")

    def test_a_light_original_is_ready_without_a_file_and_is_its_own_source(self):
        photo = self.add_video(60, megabits=3.0)
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, False])
        self.assertEqual(self.store.source(photo, "720p"), self.library.original_path(photo))
        self.run_all()
        self.assertEqual(self.files(), [f"{photo['id']}-480p.mp4"])

    def test_the_newest_video_is_made_first_and_a_wanted_one_jumps_the_queue(self):
        old = self.add_video(30, taken="2026-01-01T00:00:00")
        new = self.add_video(40, taken="2026-03-01T00:00:00")
        mid = self.add_video(50, taken="2026-02-01T00:00:00")
        self.store.run_next()
        self.assertEqual(self.encoded[0][0], new["id"])
        self.store.want(old["id"])
        self.run_all()
        self.assertEqual([photo_id for photo_id, _ in self.encoded],
                         [new["id"], old["id"], old["id"], new["id"], mid["id"], mid["id"]])

    def test_without_ffmpeg_or_when_turned_off_nothing_is_listed_or_made(self):
        photo = self.add_video(60)
        self.store.configure({"video_versions": False})
        self.assertFalse(self.store.available)
        self.assertEqual(self.store.listing(photo), [])
        self.assertFalse(self.store.run_next())
        self.store.configure({"video_versions": True})
        with mock.patch.object(videos_module(), "thumbnails_available", return_value=False):
            self.assertEqual(self.store.listing(photo), [])
            self.assertFalse(self.store.run_next())
        self.assertEqual(self.files(), [])

    def test_an_image_and_a_small_video_list_nothing(self):
        self.assertEqual(self.store.listing(self.add_image()), [])
        small = self.add_video(60, width=848, height=480)
        self.assertEqual(self.store.listing(small), [])
        self.assertFalse(self.store.run_next())

    def test_a_failed_encode_does_not_block_the_queue_and_is_not_retried_at_once(self):
        first = self.add_video(30, taken="2026-03-01T00:00:00")
        second = self.add_video(40, taken="2026-01-01T00:00:00")
        self.fail = {"720p"}
        self.run_all()
        self.assertEqual(self.encoded, [(first["id"], "480p"), (second["id"], "480p")])
        self.fail = set()
        self.store.refill()
        self.assertFalse(self.store.run_next())   # too soon to try the two that failed again
        with mock.patch.object(self.versions, "RETRY_DELAYS", (0, 0, 0)):
            self.store.refill()
            self.run_all()
        self.assertEqual(len(self.files()), 4)

    def test_a_binned_video_keeps_its_versions_but_lists_none(self):
        photo = self.add_video(60)
        self.run_all()
        self.library.trash(photo["id"])
        self.assertEqual(self.store.listing(photo), [])
        self.store.refill()
        self.assertEqual(self.store.sweep(), 0)
        self.assertEqual(len(self.files()), 2)
        self.library.restore(photo["id"])
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, True])

    def test_a_video_outside_the_limit_lists_nothing_is_not_queued_and_loses_its_versions(self):
        old = self.add_video(60, taken="2026-01-01T00:00:00")
        mid = self.add_video(61, taken="2026-02-01T00:00:00")
        new = self.add_video(62, taken="2026-03-01T00:00:00")
        self.run_all()
        self.assertEqual(len(self.files()), 6)
        made = len(self.encoded)
        self.store.limit_bytes = 50       # the stand-in's versions weigh 12 bytes each: room for two videos'
        self.store.refill()
        self.assertEqual(self.store.listing(old), [])
        self.assertEqual(len(self.files()), 4)
        self.assertFalse([name for name in self.files() if name.startswith(old["id"])])
        self.store.want(old["id"])
        self.assertFalse(self.store.run_next())
        self.assertEqual(len(self.encoded), made)
        self.assertEqual(len(self.store.listing(new)), 2)
        self.assertEqual(len(self.store.listing(mid)), 2)
        self.assertEqual(self.store.status(), {"wanted": 2, "ready": 2, "limit_reached": True})

    def test_lowering_the_limit_removes_the_oldest_versions_and_makes_nothing_again(self):
        old = self.add_video(60, taken="2026-01-01T00:00:00")
        new = self.add_video(61, taken="2026-03-01T00:00:00")
        self.run_all()
        self.assertEqual(len(self.files()), 4)
        made = len(self.encoded)
        self.store.limit_bytes = 40       # the stand-in's versions weigh 12 bytes each: room for one video's
        self.store.refill()
        self.assertEqual(self.files(), [f"{new['id']}-480p.mp4", f"{new['id']}-720p.mp4"])
        self.assertFalse(self.store.run_next())
        self.assertEqual(len(self.encoded), made)
        self.assertEqual(self.store.listing(old), [])

    def test_a_video_heavier_than_expected_is_removed_once_and_never_made_again(self):
        photo = self.add_video(60)
        photo["duration"] = None           # nothing to estimate from: it fits until its versions are weighed
        self.store.limit_bytes = 20        # room for one of the stand-in's versions, not for both
        self.store.refill()
        self.run_all()
        self.assertEqual(self.files(), [])
        made = len(self.encoded)
        self.assertEqual(made, 2)
        for _ in range(3):
            self.store.refill()
            self.assertFalse(self.store.run_next())
        self.assertEqual(len(self.encoded), made)
        self.assertEqual(self.store.listing(photo), [])

    def test_a_limit_smaller_than_one_video_makes_nothing(self):
        self.store.limit_bytes = 1000
        photo = self.add_video(60)
        self.assertFalse(self.store.run_next())
        self.assertEqual(self.store.listing(photo), [])
        self.assertEqual(self.store.status(), {"wanted": 0, "ready": 0, "limit_reached": True})

    def test_sweep_deletes_parts_unknown_names_and_versions_of_ids_the_library_lacks(self):
        photo = self.add_video(60)
        self.run_all()
        folder = self.store.path(photo["id"], "720p").parent
        (folder / f".{photo['id']}-720p.abcd.part").write_bytes(b"half")
        (folder / f"{photo['id']}-1080p.mp4").write_bytes(b"unknown name")
        (folder / "notes.txt").write_bytes(b"stray")
        gone = self.library.root / "versions" / "ff" / "ffffffffffffffff-720p.mp4"
        gone.parent.mkdir(parents=True)
        gone.write_bytes(b"its video left")
        self.assertEqual(self.store.sweep(), 4)
        self.assertEqual(self.files(), [f"{photo['id']}-480p.mp4", f"{photo['id']}-720p.mp4"])

    def test_versions_found_on_disk_are_known_at_once(self):
        from tests.test_photo import photo_library
        photo = self.add_video(60)
        self.run_all()
        again = photo_library(self.library.root)
        with mock.patch.object(videos_module(), "thumbnails_available", return_value=True):
            self.assertEqual([entry["ready"] for entry in again.versions.listing(again.get(photo["id"]))], [True, True])

    def test_status_counts_videos_inside_the_limit_that_need_a_version(self):
        self.add_video(30, taken="2026-03-01T00:00:00")
        self.add_video(40, taken="2026-02-01T00:00:00")
        self.add_video(50, width=848, height=480)     # needs none
        self.add_video(60, megabits=0.5)              # light for both: needs none
        self.assertEqual(self.store.status(), {"wanted": 2, "ready": 0, "limit_reached": False})
        self.store.run_next()
        self.store.run_next()
        self.assertEqual(self.store.status(), {"wanted": 2, "ready": 1, "limit_reached": False})

    def test_a_version_finished_after_its_video_left_is_not_landed(self):
        photo = self.add_video(60)
        self.hold = threading.Event()
        worker = threading.Thread(target=self.store.run_next)
        worker.start()
        self.assertTrue(self.holding.wait(5))
        with self.library._changing:
            del self.library._photos[photo["id"]]
        self.hold.set()
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(self.files(), [])

    def test_start_and_stop_run_the_worker(self):
        photo = self.add_video(60)
        self.store.start()
        deadline = time.monotonic() + 5
        while self.store.status()["ready"] < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.store.status()["ready"], 1)
        self.store.stop()
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, True])

    def test_the_library_s_settings_reach_the_store(self):
        self.store.configure({"video_versions": True, "video_versions_limit_gb": 2})
        self.assertEqual(self.store.limit_bytes, 2 * 1024 ** 3)
        self.store.configure({})
        self.assertEqual(self.store.limit_bytes, 100 * 1024 ** 3)
        self.assertTrue(self.store.enabled)


def _digest_of(path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class VersionLifecycleTest(LibraryWithVideos):
    """What becomes of a video's versions when its state changes (library.py)."""

    def add_video(self, seconds: int, **options) -> dict:
        # as the library itself queues it: no refill here
        refill, self.store.refill = self.store.refill, lambda: None
        try:
            return super().add_video(seconds, **options)
        finally:
            self.store.refill = refill

    def test_adding_a_video_queues_it_and_adding_an_image_does_not(self):
        self.add_image()
        self.assertFalse(self.store.run_next())
        photo = self.add_video(60)
        self.assertTrue(self.store.run_next())
        self.assertEqual(self.encoded, [(photo["id"], "720p")])

    def test_binning_and_restoring_keep_the_versions(self):
        photo = self.add_video(60)
        self.run_all()
        self.library.trash(photo["id"])
        self.assertEqual(len(self.files()), 2)
        self.library.restore(photo["id"])
        self.assertEqual(len(self.files()), 2)
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, True])

    def test_erasing_deletes_the_versions(self):
        photo = self.add_video(60)
        self.run_all()
        self.library.trash(photo["id"])
        self.library.erase(photo["id"])
        self.assertEqual(self.files(), [])

    def test_purging_past_the_retention_deletes_the_versions(self):
        photo = self.add_video(60)
        self.run_all()
        self.library.trash(photo["id"])
        photo["trashed_at"] = "2020-01-01T00:00:00+00:00"
        self.assertEqual(self.library.trashed(retention_days=30), [])
        self.assertEqual(self.files(), [])

    def test_a_released_video_leaves_no_version_and_no_part(self):
        photo = self.add_video(60)
        other = self.add_video(61)
        self.run_all()
        folder = self.store.path(photo["id"], "720p").parent
        (folder / f".{photo['id']}-720p.abcd1234.part").write_bytes(b"half")
        self.library.remove_moved(photo["id"])
        self.assertFalse([name for name in self.files() if photo["id"] in name])
        self.assertEqual(len([name for name in self.files() if other["id"] in name]), 2)
        self.assertEqual(self.store.listing(photo), [])

    def test_a_release_during_an_encode_stops_it_and_lands_nothing(self):
        photo = self.add_video(60)
        self.hold = threading.Event()
        worker = threading.Thread(target=self.store.run_next)
        worker.start()
        self.assertTrue(self.holding.wait(5))
        self.library.remove_moved(photo["id"])
        self.processes[0].kill.assert_called()
        self.hold.set()        # the stand-in then finishes as if FFmpeg had ended well
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(self.files(), [])
        self.assertFalse(self.store.run_next())

    def test_a_version_that_cannot_be_deleted_refuses_the_release_and_changes_nothing(self):
        library_module = import_module("satellites.native.photo.library")
        photo = self.add_video(60)
        self.run_all()
        held = self.store.path(photo["id"], "720p")
        unlink = Path.unlink

        def refuse(path, *args, **kwargs):
            if Path(path) == held:
                raise PermissionError(13, "in use")
            return unlink(path, *args, **kwargs)

        with mock.patch.object(Path, "unlink", refuse):
            with self.assertRaises(library_module.PhotoBusy):
                self.library.remove_moved(photo["id"])
        self.assertIsNotNone(self.library.get(photo["id"]))
        self.assertTrue(self.library.original_path(photo).is_file())
        saved = json.loads((self.library.root / "library.json").read_text(encoding="utf-8"))
        self.assertIn(photo["id"], saved["photos"])
        self.assertTrue(held.is_file())
        # once it is let go, the release goes through and nothing of it is left
        self.library.remove_moved(photo["id"])
        self.assertEqual(self.files(), [])
        self.assertIsNone(self.library.get(photo["id"]))

    def test_an_erase_goes_through_even_when_a_version_cannot_be_deleted_yet(self):
        photo = self.add_video(60)
        self.run_all()
        held = self.store.path(photo["id"], "720p")
        unlink = Path.unlink

        def refuse(path, *args, **kwargs):
            if Path(path) == held:
                raise PermissionError(13, "in use")
            return unlink(path, *args, **kwargs)

        self.library.trash(photo["id"])
        with mock.patch.object(Path, "unlink", refuse):
            self.library.erase(photo["id"])
        self.assertIsNone(self.library.get_any(photo["id"]))
        self.assertEqual(self.store.sweep(), 1)     # what it left is removed by the next sweep
        self.assertEqual(self.files(), [])


class VersionReleaseRouteTest(unittest.TestCase):
    """media.gallery's `release`, as a protected store asks it through the Engine."""

    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine()
        cls.satellite = cls.engine.registry.get("Photo")

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)

    def setUp(self):
        from tests.test_photo_video import mp4
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-photo-release-"))
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.satellite.config.data["storage"] = str(self.directory / "library")
        self.satellite.config.path = self.directory / "config.toml"
        patcher = mock.patch.object(videos_module(), "thumbnails_available", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.library = import_module("satellites.native.photo.library").library(self.satellite)
        self.library.versions._encode = lambda source, destination, *rest: bool(Path(destination).write_bytes(b"v"))
        clip = self.directory / "clip.mp4"
        clip.write_bytes(mp4(duration=600 * 60))
        self.photo = self.library.add_file(clip)
        self.photo["size"] = 127_500_000
        while self.library.versions.run_next():
            pass

    def release(self):
        from starcore import capabilities
        return capabilities.call(self.engine, "media.gallery", "release", method="POST", caller="Tests",
                                 body={"id": self.photo["id"], "sha256": _digest_of(self.library.original_path(self.photo))})

    def test_release_answers_409_when_a_version_is_in_use(self):
        held = self.library.versions.path(self.photo["id"], "720p")
        self.assertTrue(held.is_file())
        unlink = Path.unlink

        def refuse(path, *args, **kwargs):
            if Path(path) == held:
                raise PermissionError(13, "in use")
            return unlink(path, *args, **kwargs)

        with mock.patch.object(Path, "unlink", refuse):
            response = self.release()
        self.assertEqual(response.status, 409)
        self.assertIn("a lighter version of it is in use", json.dumps(response.payload))
        self.assertIsNotNone(self.library.get(self.photo["id"]))

    def test_release_lets_the_video_go_with_its_versions(self):
        response = self.release()
        self.assertEqual(response.status, 200)
        self.assertIsNone(self.library.get(self.photo["id"]))
        root = self.library.root / "versions"
        self.assertEqual([path for path in root.rglob("*") if path.is_file()], [])


class VersionRoutesTest(unittest.TestCase):
    """The versions over HTTP, as both clients ask for them: the route that serves one, each
    video's list in the gallery, and the note while they are being made."""

    @classmethod
    def setUpClass(cls):
        cls.engine = start_engine(mission_control=True)
        if not cls.engine.api.running:
            stop_engine(cls.engine)
            raise unittest.SkipTest("Mission Control could not be started")
        cls.satellite = cls.engine.registry.get("Photo")

    @classmethod
    def tearDownClass(cls):
        stop_engine(cls.engine)

    def setUp(self):
        from tests.test_photo import png
        from tests.test_photo_video import mp4
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-photo-versions-api-"))
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.satellite.config.data["storage"] = str(self.directory / "library")
        self.satellite.config.path = self.directory / "config.toml"
        patcher = mock.patch.object(videos_module(), "thumbnails_available", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.library = import_module("satellites.native.photo.library").library(self.satellite)
        self.store = self.library.versions
        self.store._encode = lambda source, destination, *rest: bool(Path(destination).write_bytes(b"0123456789"))
        clip = self.directory / "clip.mp4"
        clip.write_bytes(mp4(duration=600 * 60))
        self.video = self.library.add_file(clip)
        self.video["size"] = 127_500_000
        picture = self.directory / "picture.png"
        picture.write_bytes(png(8, 8))
        self.image = self.library.add_file(picture)

    def make_all(self):
        while self.store.run_next():
            pass

    def get(self, path, headers=None):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        try:
            connection.request("GET", f"/api/satellites/photo/{path}", headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.headers), response.read()
        finally:
            connection.close()

    def gallery(self, path="gallery"):
        status, _, body = self.get(path)
        self.assertEqual(status, 200)
        return json.loads(body)

    def test_a_made_version_is_served_as_mp4_with_ranges(self):
        self.make_all()
        status, headers, body = self.get(f"versions/{self.video['id']}/720p")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "video/mp4")
        self.assertEqual(headers["Accept-Ranges"], "bytes")
        self.assertEqual(body, b"0123456789")
        status, headers, body = self.get(f"versions/{self.video['id']}/720p", {"Range": "bytes=0-3"})
        self.assertEqual(status, 206)
        self.assertEqual(body, b"0123")

    def test_a_light_version_serves_the_original(self):
        self.video["size"] = 22_500_000        # 3 Mbit/s: as light as its 720p version would be
        status, headers, body = self.get(f"versions/{self.video['id']}/720p")
        self.assertEqual(status, 200)
        self.assertEqual(body, self.library.original_path(self.video).read_bytes())
        self.assertEqual(headers["Content-Type"], "video/mp4")

    def test_a_version_not_ready_is_404_and_moves_the_video_to_the_front(self):
        from tests.test_photo_video import mp4
        newer = self.directory / "newer.mp4"
        newer.write_bytes(mp4(duration=600 * 61))
        other = self.library.add_file(newer)
        other["size"], other["captured_at"] = 127_500_000, "2030-01-01T00:00:00"
        self.store.refill()
        self.assertEqual(self.store._queue[0], other["id"])
        status, _, _ = self.get(f"versions/{self.video['id']}/720p")
        self.assertEqual(status, 404)
        self.assertEqual(self.store._queue[0], self.video["id"])

    def test_an_unknown_name_an_image_and_a_binned_video_are_refused(self):
        self.make_all()
        for path in (f"versions/{self.video['id']}/1080p", f"versions/{self.image['id']}/720p",
                     f"versions/{self.video['id']}", f"versions/{self.video['id']}/720p/more", "versions",
                     f"versions/{self.video['id']}/..%2F..%2Flibrary.json", "versions/nothing/720p"):
            status, _, body = self.get(path)
            self.assertNotEqual(status, 200, path)
            self.assertNotIn(b"0123456789", body, path)
        self.library.trash(self.video["id"])
        status, _, _ = self.get(f"versions/{self.video['id']}/720p")
        self.assertNotEqual(status, 200)

    def test_only_get_is_answered(self):
        connection = HTTPConnection("127.0.0.1", self.engine.api.port, timeout=5)
        try:
            connection.request("POST", f"/api/satellites/photo/versions/{self.video['id']}/720p", body=b"{}",
                               headers={"Content-Type": "application/json"})
            self.assertEqual(connection.getresponse().status, 405)
        finally:
            connection.close()

    def test_playing_the_original_moves_the_video_to_the_front(self):
        from tests.test_photo_video import mp4
        newer = self.directory / "newer.mp4"
        newer.write_bytes(mp4(duration=600 * 61))
        other = self.library.add_file(newer)
        other["size"], other["captured_at"] = 127_500_000, "2030-01-01T00:00:00"
        self.store.refill()
        status, _, _ = self.get(f"originals/{self.video['id']}")
        self.assertEqual(status, 200)
        self.assertEqual(self.store._queue[0], self.video["id"])
        # an image's original, and a thumbnail, ask for nothing
        self.get(f"originals/{self.image['id']}")
        self.assertEqual(self.store._queue[0], self.video["id"])

    def test_the_gallery_lists_a_video_s_versions_and_none_for_an_image(self):
        items = {entry["id"]: entry for entry in self.gallery()["items"]}
        self.assertEqual(items[self.video["id"]]["versions"], [
            {"name": "720p", "label": "720p", "short": 720, "ready": False},
            {"name": "480p", "label": "480p", "short": 480, "ready": False}])
        self.assertNotIn("versions", items[self.image["id"]])
        self.make_all()
        items = {entry["id"]: entry for entry in self.gallery("gallery/search?q=clip")["items"]}
        self.assertEqual([entry["ready"] for entry in items[self.video["id"]]["versions"]], [True, True])

    def test_a_binned_video_lists_no_versions(self):
        self.make_all()
        self.library.trash(self.video["id"])
        items = {entry["id"]: entry for entry in self.gallery("gallery/trash")["items"]}
        self.assertEqual(items[self.video["id"]]["versions"], [])

    def test_the_note_counts_and_goes_away_when_all_are_ready(self):
        self.assertEqual(self.gallery()["versions_note"], "Video versions: 0 of 1 ready")
        self.make_all()
        self.assertIsNone(self.gallery()["versions_note"])

    def test_the_note_says_when_the_disk_limit_is_reached(self):
        # two hours of it: its versions would weigh more than a 1 GB limit
        self.video["duration"], self.video["size"] = 7200.0, 15_300_000_000
        self.satellite.config.data["video_versions_limit_gb"] = 1
        self.addCleanup(self.satellite.config.data.pop, "video_versions_limit_gb", None)
        self.assertEqual(self.gallery()["versions_note"],
                         "Video versions: the disk limit is reached, so older videos have none")
        self.satellite.config.data["video_versions_limit_gb"] = 100
        self.assertEqual(self.gallery()["versions_note"], "Video versions: 0 of 1 ready")

    def test_the_summary_reports_the_versions(self):
        status, _, body = self.get("library")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["video_versions"], {"wanted": 1, "ready": 0, "limit_reached": False})


class FinalReviewTest(LibraryWithVideos):
    """What the whole-branch review found (the plan's ledger, "Final:")."""

    def setUp(self):
        super().setUp()
        self.now = 1000.0
        clock = mock.patch.object(self.versions, "_now", lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    def test_nothing_is_wanted_without_ffmpeg_or_when_turned_off(self):
        gallery = import_module("satellites.native.photo.gallery")
        self.add_video(60)
        self.assertEqual(self.store.status()["wanted"], 1)
        self.store.configure({"video_versions": False})
        self.assertEqual(self.store.status(), {"wanted": 0, "ready": 0, "limit_reached": False})
        self.assertIsNone(gallery.versions_note(self.store.status()))
        self.store.configure({"video_versions": True})
        with mock.patch.object(videos_module(), "thumbnails_available", return_value=False):
            self.assertEqual(self.store.status(), {"wanted": 0, "ready": 0, "limit_reached": False})

    def test_a_version_that_keeps_failing_is_tried_less_often_and_leaves_the_count(self):
        self.add_video(60)
        self.fail = {"720p"}
        self.run_all()
        self.assertEqual(self.attempts.count("720p"), 1)
        self.assertEqual(self.store.status(), {"wanted": 1, "ready": 0, "limit_reached": False})
        for later, tried in ((299, 1), (301, 2), (301 + 3599, 2), (301 + 3601, 3), (301 + 3601 + 86399, 3),
                             (301 + 3601 + 86401, 4)):
            self.now = 1000.0 + later
            self.store.refill()
            self.run_all()
            self.assertEqual(self.attempts.count("720p"), tried, later)
        # after three failures it no longer holds the count back: its other version is made
        self.assertEqual(self.store.status(), {"wanted": 1, "ready": 1, "limit_reached": False})

    def test_a_version_made_after_a_failure_is_no_longer_held_against_it(self):
        photo = self.add_video(60)
        self.fail = {"720p"}
        self.run_all()
        self.fail = set()
        self.now += 301
        self.store.refill()
        self.run_all()
        self.assertEqual([entry["ready"] for entry in self.store.listing(photo)], [True, True])
        self.assertEqual(self.store._failures, {})

    def test_an_encode_stopped_by_a_release_is_told_not_to_start_again(self):
        photo = self.add_video(60)
        self.hold = threading.Event()
        self.again = True      # the stand-in asks to start a second FFmpeg, as a failed first run does
        worker = threading.Thread(target=self.store.run_next)
        worker.start()
        self.assertTrue(self.holding.wait(5))
        self.library.remove_moved(photo["id"])
        self.hold.set()
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(self.restarted, [False])
        self.assertEqual(self.files(), [])

    def test_a_release_deletes_a_version_the_store_did_not_know_of(self):
        photo = self.add_video(60)
        stray = self.store.path(photo["id"], "720p")
        stray.parent.mkdir(parents=True, exist_ok=True)
        stray.write_bytes(b"made, but never recorded")
        self.assertNotIn((photo["id"], "720p"), self.store._made)
        self.library.remove_moved(photo["id"])
        self.assertEqual(self.files(), [])

    def test_nothing_is_made_when_the_disk_is_nearly_full(self):
        gallery = import_module("satellites.native.photo.gallery")
        usage = mock.Mock(free=self.versions.FREE_RESERVE_BYTES - 1)
        self.add_video(60)
        with mock.patch.object(self.versions.shutil, "disk_usage", return_value=usage):
            self.assertTrue(self.store.short_of_space())
            self.assertFalse(self.store.run_next())
            self.assertEqual(self.attempts, [])
            self.assertEqual(gallery.versions_note(self.store.status(), self.store.short_of_space()),
                             "Video versions: 0 of 1 ready · the disk is nearly full")
        self.assertFalse(self.store.short_of_space())
        self.assertTrue(self.store.run_next())      # still queued, and made once there is room


class EncodeAttemptsTest(EngineLoaded):
    """encode_version's attempts, with FFmpeg's runs stood in for: when a second one is worth it."""

    def setUp(self):
        self.videos = videos_module()
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-encode-attempts-"))
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.source = self.directory / "clip.mp4"
        self.source.write_bytes(b"not read: FFmpeg is stood in for")
        self.target = self.directory / ".clip.part"
        self.runs = []
        self.states = []
        for name, value in (("_load_ffmpeg", lambda: "ffmpeg"), ("_run_quietly", self._run)):
            patcher = mock.patch.object(self.videos, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _run(self, arguments, timeout, started=None):
        if "-vf" not in arguments:      # the first look at the file's streams
            return self.describe
        self.runs.append("copy" if arguments[arguments.index("-c:a") + 1] == "copy" else "encode")
        return self.states.pop(0), ""

    describe = ("failed", "Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz")

    def encode(self) -> bool:
        return self.videos.encode_version(self.source, self.target, self.versions.PROFILES["720p"])

    def test_a_failed_copy_is_tried_once_more_with_the_sound_encoded(self):
        self.states = ["failed", "failed"]
        self.assertFalse(self.encode())
        self.assertEqual(self.runs, ["copy", "encode"])

    def test_a_stopped_encode_is_not_started_again(self):
        self.states = ["stopped", "failed"]
        self.assertFalse(self.encode())
        self.assertEqual(self.runs, ["copy"])

    def test_an_encode_that_took_too_long_is_not_started_again(self):
        self.states = ["timeout", "failed"]
        self.assertFalse(self.encode())
        self.assertEqual(self.runs, ["copy"])

    def test_a_look_at_the_file_that_was_stopped_starts_no_encode(self):
        self.describe = ("stopped", "")
        self.assertFalse(self.encode())
        self.assertEqual(self.runs, [])


class RunQuietlyTest(EngineLoaded):
    def test_a_process_told_to_stop_as_it_starts_is_killed_and_reported_stopped(self):
        import sys
        began = time.monotonic()
        state, _ = videos_module()._run_quietly([sys.executable, "-c", "import time; time.sleep(30)"], 60,
                                                started=lambda process: False)
        self.assertEqual(state, "stopped")
        self.assertLess(time.monotonic() - began, 10)

    def test_a_process_that_ends_well_or_badly_says_so(self):
        import sys
        run = videos_module()._run_quietly
        self.assertEqual(run([sys.executable, "-c", "pass"], 60)[0], "done")
        self.assertEqual(run([sys.executable, "-c", "raise SystemExit(3)"], 60)[0], "failed")
        self.assertEqual(run([sys.executable, "-c", "import time; time.sleep(30)"], 0.5)[0], "timeout")


if __name__ == "__main__":
    unittest.main()
