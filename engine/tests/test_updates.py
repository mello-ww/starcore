"""The update check: what it reads, how rarely it asks, and that it can be switched off."""

from pathlib import Path
from unittest import mock
import tempfile
import unittest
import urllib.error

from starcore import updates
from starcore.engine_config import Configuration, ConfigurationError, validate

REPO = "example-owner/example-repo"
BASE = f"https://github.com/{REPO}/"


def release(tag, prerelease=False, draft=False, assets=()):
    return {
        "tag_name": tag, "prerelease": prerelease, "draft": draft,
        "html_url": f"{BASE}releases/tag/{tag}", "published_at": "2026-11-01T10:00:00Z",
        "assets": [{"name": name, "browser_download_url": f"{BASE}releases/download/{tag}/{name}"} for name in assets],
    }


class FakeConfig:
    def __init__(self, **settings):
        self.settings = {"check": True, "repository": REPO, **settings}

    def section(self, name):
        return self.settings if name == "updates" else {}


class Clock:
    now = 1_000_000.0

    def __call__(self):
        return self.now


class PickTest(unittest.TestCase):
    def test_tags_sort_with_a_prerelease_before_its_release(self):
        tags = ["v0.1.0", "v0.1.0-alpha.2", "v0.1.0-alpha.10", "v0.1.0-rc.1", "v0.1.1-alpha.1"]
        self.assertEqual(sorted(tags, key=updates.parse_tag),
                         ["v0.1.0-alpha.2", "v0.1.0-alpha.10", "v0.1.0-rc.1", "v0.1.0", "v0.1.1-alpha.1"])
        self.assertIsNone(updates.parse_tag("nightly"))

    def test_the_newest_release_wins_and_its_apk_is_found(self):
        listing = [release("v0.1.0", assets=["StarCore-0.1.0.apk.sha256", "StarCore-0.1.0.apk"]),
                   release("v0.0.9"), release("v0.2.0", draft=True)]
        latest = updates._pick(listing, REPO, allow_prerelease=False)
        self.assertEqual(latest["version"], "0.1.0")
        self.assertEqual(latest["url"], f"{BASE}releases/tag/v0.1.0")
        self.assertEqual(latest["apk_url"], f"{BASE}releases/download/v0.1.0/StarCore-0.1.0.apk")

    def test_a_prerelease_counts_only_for_a_prerelease_build(self):
        listing = [release("v0.2.0-alpha.1", prerelease=True), release("v0.1.0")]
        self.assertEqual(updates._pick(listing, REPO, False)["version"], "0.1.0")
        self.assertEqual(updates._pick(listing, REPO, True)["version"], "0.2.0-alpha.1")

    def test_links_that_leave_the_repository_are_dropped(self):
        foreign = release("v0.3.0", assets=["a.apk"])
        foreign["html_url"] = "https://example.invalid/x"
        self.assertIsNone(updates._pick([foreign], REPO, False))
        stray = release("v0.3.0", assets=["a.apk"])
        stray["assets"][0]["browser_download_url"] = "https://example.invalid/a.apk"
        self.assertIsNone(updates._pick([stray], REPO, False)["apk_url"])

    def test_nonsense_from_the_network_is_nothing(self):
        self.assertIsNone(updates._pick({"message": "rate limited"}, REPO, True))


class CheckerTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict("os.environ", {"STARCORE_UPDATE_CHECK": ""})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.cache = Path(tempfile.mkdtemp(prefix="starcore-updates-")) / "updates.json"
        self.clock = Clock()
        self.calls = []

    def checker(self, fetch=None, **settings):
        def default_fetch(repository):
            self.calls.append(repository)
            return [release("v0.1.0", assets=["StarCore-0.1.0.apk"])]
        return updates.UpdateChecker(FakeConfig(**settings), self.cache, "0.1.0-alpha.1",
                                     fetch=fetch or default_fetch, clock=self.clock)

    def test_a_check_is_made_once_a_day_and_survives_a_restart(self):
        checker = self.checker()
        checker.refresh()
        self.assertEqual(checker.snapshot(refresh=False)["latest"]["version"], "0.1.0")
        self.assertFalse(checker._due())
        self.clock.now += 23 * 3600
        self.assertFalse(self.checker()._due(), "a restarted Engine reads the cache")
        self.clock.now += 2 * 3600
        self.assertTrue(self.checker()._due())
        self.assertEqual(self.calls, [REPO])

    def test_an_updated_engine_asks_again_at_once(self):
        self.checker().refresh()
        self.assertFalse(self.checker()._due())
        newer = updates.UpdateChecker(FakeConfig(), self.cache, "0.1.1", fetch=lambda repository: [], clock=self.clock)
        self.assertTrue(newer._due(), "the cache was made before this Engine's own release existed")
        newer.refresh()
        self.assertFalse(newer._due())

    def test_a_failure_keeps_what_was_known_and_retries_within_the_hour(self):
        self.checker().refresh()

        def offline(repository):
            raise urllib.error.URLError("no route")
        self.clock.now += 25 * 3600
        checker = self.checker(fetch=offline)
        checker.refresh()
        state = checker.snapshot(refresh=False)
        self.assertEqual(state["latest"]["version"], "0.1.0")
        self.assertEqual(state["error"], "could not reach GitHub")
        self.assertIsNone(state["checked"])
        self.assertFalse(checker._due())
        self.clock.now += 3601
        self.assertTrue(checker._due())

    def test_switched_off_it_sends_and_keeps_nothing(self):
        checker = self.checker(check=False)
        checker.refresh()
        state = checker.snapshot()
        self.assertEqual(state, {"enabled": False, "repository": None, "checked": None, "latest": None, "error": None})
        self.assertEqual(self.calls, [])
        self.assertFalse(self.cache.exists())

    def test_the_environment_switches_it_off_too(self):
        with mock.patch.dict("os.environ", {"STARCORE_UPDATE_CHECK": "0"}):
            self.assertFalse(self.checker().snapshot()["enabled"])

    def test_a_bad_repository_asks_nothing(self):
        checker = self.checker(repository="not a repository")
        checker.refresh()
        self.assertEqual(self.calls, [])
        self.assertIn("not valid", checker.snapshot(refresh=False)["error"])

    def test_status_never_waits_for_the_network(self):
        checker = self.checker()
        with mock.patch("starcore.updates.threading.Thread") as thread:
            state = checker.snapshot()
        thread.return_value.start.assert_called_once()
        self.assertTrue(state["enabled"])
        self.assertIsNone(state["latest"])


class SettingsTest(unittest.TestCase):
    def test_the_settings_validate(self):
        self.assertIs(validate("updates", "check", "off"), False)
        self.assertEqual(validate("updates", "repository", " a/b "), "a/b")
        with self.assertRaises(ConfigurationError):
            validate("updates", "repository", "https://example.invalid/a/b")

    def test_the_shipped_default_is_on_and_generic(self):
        shipped = Path(__file__).resolve().parents[1] / "config.default.toml"
        config = Configuration(Path(tempfile.mkdtemp(prefix="starcore-updates-")) / "config.toml", defaults_path=shipped)
        self.assertIs(config.section("updates")["check"], True)
        self.assertRegex(config.section("updates")["repository"], updates.REPOSITORY)


if __name__ == "__main__":
    unittest.main()
