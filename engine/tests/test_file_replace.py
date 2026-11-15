"""file_replace.replace(): the atomic swap every Engine save ends with,
retried for a moment when Windows briefly holds a file that was just written
(a scanner or the indexer opening it), and not retried anywhere else.

os.replace is faked here, so these run the same on every OS: the Windows
behaviour is selected through RETRY_ON_PERMISSION_ERROR, not the platform.
"""

from pathlib import Path
from unittest import mock
import os
import shutil
import tempfile
import unittest

from starcore import file_replace
from starcore.toml_edit import write_value

_REAL_REPLACE = os.replace


def _denied(number: int) -> PermissionError:
    return PermissionError(13, f"Access denied ({number})")


class ReplaceRetryTests(unittest.TestCase):
    def setUp(self):
        self.sleep = mock.patch.object(file_replace.time, "sleep").start()
        mock.patch.object(file_replace, "RETRY_ON_PERMISSION_ERROR", True).start()
        self.addCleanup(mock.patch.stopall)

    def test_a_few_denials_then_a_success_replaces_the_file(self):
        with mock.patch.object(file_replace.os, "replace",
                               side_effect=[_denied(1), _denied(2), _denied(3), None]) as replace:
            file_replace.replace("config.part", "config.toml")

        self.assertEqual(replace.call_count, 4)
        replace.assert_called_with("config.part", "config.toml")
        self.assertEqual(self.sleep.call_count, 3)
        self.sleep.assert_called_with(file_replace.DELAY_SECONDS)

    def test_a_lasting_denial_is_raised_after_the_last_try(self):
        errors = [_denied(number) for number in range(file_replace.ATTEMPTS)]
        with mock.patch.object(file_replace.os, "replace", side_effect=errors) as replace:
            with self.assertRaises(PermissionError) as raised:
                file_replace.replace("config.part", "config.toml")

        self.assertIs(raised.exception, errors[-1])
        self.assertEqual(replace.call_count, file_replace.ATTEMPTS)
        # no pause after the last try - the error is raised straight away
        self.assertEqual(self.sleep.call_count, file_replace.ATTEMPTS - 1)

    def test_the_retries_stay_bounded_to_about_half_a_second(self):
        waited = (file_replace.ATTEMPTS - 1) * file_replace.DELAY_SECONDS
        self.assertGreaterEqual(file_replace.ATTEMPTS, 5)
        self.assertLessEqual(waited, 0.6)

    def test_other_errors_are_not_retried(self):
        with mock.patch.object(file_replace.os, "replace", side_effect=FileNotFoundError("gone")) as replace:
            with self.assertRaises(FileNotFoundError):
                file_replace.replace("config.part", "config.toml")

        self.assertEqual(replace.call_count, 1)
        self.sleep.assert_not_called()

    def test_off_windows_a_denial_is_raised_at_once(self):
        mock.patch.object(file_replace, "RETRY_ON_PERMISSION_ERROR", False).start()
        with mock.patch.object(file_replace.os, "replace", side_effect=[_denied(1), None]) as replace:
            with self.assertRaises(PermissionError):
                file_replace.replace("config.part", "config.toml")

        self.assertEqual(replace.call_count, 1)
        self.sleep.assert_not_called()


class WriteValueRetryTests(unittest.TestCase):
    """The TOML writer's own swap goes through the retry - the one the
    Engine's start-up config reconcile was failing on."""

    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-file-replace-tests-"))
        self.addCleanup(shutil.rmtree, self.directory, ignore_errors=True)
        mock.patch.object(file_replace.time, "sleep").start()
        mock.patch.object(file_replace, "RETRY_ON_PERMISSION_ERROR", True).start()
        self.addCleanup(mock.patch.stopall)

    def test_a_briefly_held_file_is_still_written(self):
        path = self.directory / "config.toml"
        path.write_text("# kept\n[server]\nport = 1\n", encoding="utf-8")
        denials = iter([_denied(1), _denied(2)])

        def flaky_replace(source, target):
            error = next(denials, None)
            if error is not None:
                raise error
            _REAL_REPLACE(source, target)

        with mock.patch.object(file_replace.os, "replace", side_effect=flaky_replace) as replace:
            write_value(path, "server", "port", 8000)

        self.assertEqual(replace.call_count, 3)
        self.assertEqual(path.read_text(encoding="utf-8"), "# kept\n[server]\nport = 8000\n")
        self.assertFalse(path.with_suffix(".part").exists())


if __name__ == "__main__":
    unittest.main()
