"""A video's lighter versions (UI contract 1.2, change 21): which versions a video gets, what
fits under the disk limit, how one is encoded, stored, queued, served, and what becomes of it
when its video is binned, erased or released - see "Video versions" in docs/satellites/photo.md."""

from pathlib import Path
import json
import os
import shutil
import struct
import subprocess
import tempfile
import unittest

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
        self.assertEqual(self.versions.estimate_bytes(video(), "720p"), 19_950_000)  # (2500 + 160) kbit/s * 60 s
        self.assertEqual(self.versions.estimate_bytes(video(), "480p"), 8_700_000)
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


if __name__ == "__main__":
    unittest.main()
