"""A video's lighter versions (UI contract 1.2, change 21): which versions a video gets, what
fits under the disk limit, how one is encoded, stored, queued, served, and what becomes of it
when its video is binned, erased or released - see "Video versions" in docs/satellites/photo.md."""

import unittest

from tests.support import start_engine, stop_engine


def versions_module():
    from importlib import import_module
    return import_module("satellites.native.photo.versions")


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


if __name__ == "__main__":
    unittest.main()
