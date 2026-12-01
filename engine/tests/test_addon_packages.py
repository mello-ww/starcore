"""An add-on's zip: what StarCore accepts, what it refuses, and how it unpacks one
(docs/project/addons-design.md, "Second step")."""

from pathlib import Path
from unittest import mock
import hashlib
import json
import os
import shutil
import tempfile
import unittest
import zipfile

from starcore import addon_packages
from starcore.addon_packages import MARKER, PackageError, PackageInfo, folder_for, inspect, is_packaged, unpack

MANIFEST = ('name = "Organizer"\nversion = "1.0.0"\nauthor = "test"\ndescription = "test"\n'
            'type = "link"\n')


class PackagesTestCase(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="starcore-packages-"))
        self.addCleanup(shutil.rmtree, self.directory, ignore_errors=True)

    def zip(self, entries, name="organizer.zip"):
        """A zip of `entries`: {name: text} or a list of (name or ZipInfo, text)."""
        path = self.directory / name
        items = entries.items() if isinstance(entries, dict) else entries
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            for entry, text in items:
                archive.writestr(entry, text)
        return path

    def refused(self, path, *words):
        with self.assertRaises(PackageError) as caught:
            inspect(path)
        for word in words:
            self.assertIn(word, str(caught.exception))


class InspectTest(PackagesTestCase):
    def test_a_satellite_at_the_root_is_found(self):
        path = self.zip({"satellite.toml": MANIFEST, "api.py": ""})
        self.assertEqual(inspect(path), PackageInfo("Organizer", "1.0.0", "link", "organizer", ""))

    def test_a_satellite_in_a_subfolder_is_found(self):
        path = self.zip({"repo-main/README.md": "", "repo-main/satellite/satellite.toml": MANIFEST})
        self.assertEqual(inspect(path).root, "repo-main/satellite/")

    def test_the_folder_comes_from_the_name(self):
        self.assertEqual(folder_for("MusicOrganizer"), "musicorganizer")
        self.assertEqual(folder_for("My Notes-2"), "my_notes_2")
        self.assertEqual(folder_for("2fast"), "addon_2fast")
        self.assertEqual(folder_for("???"), "addon")

    def test_a_file_that_is_not_a_zip_is_refused(self):
        path = self.directory / "organizer.zip"
        path.write_bytes(b"hello")
        self.refused(path, "zip")

    def test_a_zip_without_a_manifest_is_refused(self):
        self.refused(self.zip({"api.py": ""}), "satellite.toml")

    def test_a_zip_with_two_manifests_is_refused(self):
        self.refused(self.zip({"a/satellite.toml": MANIFEST, "b/satellite.toml": MANIFEST}), "more than one")

    def test_a_manifest_without_a_type_is_refused(self):
        self.refused(self.zip({"satellite.toml": MANIFEST.replace('type = "link"\n', "")}), "type")

    def test_a_manifest_with_another_type_is_refused(self):
        self.refused(self.zip({"satellite.toml": MANIFEST.replace('"link"', '"service"')}), "type")

    def test_a_manifest_missing_a_key_is_refused(self):
        self.refused(self.zip({"satellite.toml": MANIFEST.replace('author = "test"\n', "")}), "author")

    def test_an_unreadable_manifest_is_refused(self):
        self.refused(self.zip({"satellite.toml": "name = "}), "satellite.toml")

    def test_unsafe_paths_are_refused(self):
        for unsafe in ("/etc/x", "a/../../x", "C:/x", "..\\x", "a/b:c", "lib/CON.py", "lib/nul", "lib/x."):
            with self.subTest(unsafe=unsafe):
                self.refused(self.zip({"satellite.toml": MANIFEST, unsafe: ""}, name="unsafe.zip"), "unsafe")

    def test_entries_differing_only_by_case_are_refused(self):
        # on Windows they are one file: the manifest checked would not be the one installed
        other = MANIFEST.replace('"Organizer"', '"Somebody"')
        self.refused(self.zip({"satellite.toml": MANIFEST, "SATELLITE.TOML": other}), "case")
        self.refused(self.zip({"satellite.toml": MANIFEST, "lib/A.py": "", "lib/a.py": ""}, name="b.zip"), "case")

    def test_device_names_windows_also_keeps_are_refused(self):
        for device in ("lib/COM¹.txt", "lib/LPT².py", "lib/CONIN$", "lib/conout$.txt"):
            with self.subTest(device=device):
                self.refused(self.zip({"satellite.toml": MANIFEST, device: ""}, name="device.zip"), "unsafe")

    def test_device_names_outside_the_satellites_folder_are_not_its_business(self):
        path = self.zip({"repo/aux/notes.md": "", "repo/con.py": "", "repo/satellite/satellite.toml": MANIFEST})
        self.assertEqual(inspect(path).root, "repo/satellite/")

    def test_a_marker_inside_the_zip_is_refused(self):
        self.refused(self.zip({"satellite.toml": MANIFEST, ".starcore-package/x": ""}), ".starcore-package")
        self.refused(self.zip({"satellite.toml": MANIFEST, ".STARCORE-PACKAGE": ""}, name="b.zip"),
                     ".starcore-package")

    def test_a_manifest_too_large_is_refused(self):
        path = self.zip({"satellite.toml": MANIFEST + "# padding\n" * 20})
        with mock.patch.object(addon_packages, "MAX_MANIFEST", 100):
            self.refused(path, "satellite.toml")

    def test_a_refusal_never_names_a_path_of_the_server(self):
        with self.assertRaises(PackageError) as caught:
            inspect(self.directory / "missing" / "organizer.zip")
        self.assertNotIn(self.directory.name, str(caught.exception))

    def test_a_link_entry_is_refused(self):
        link = zipfile.ZipInfo("lib/link")
        link.create_system = 3
        link.external_attr = 0o120777 << 16
        self.refused(self.zip([("satellite.toml", MANIFEST), (link, "/etc/passwd")]), "link")

    def test_an_encrypted_entry_is_refused(self):
        path = self.zip({"satellite.toml": MANIFEST, "api.py": "x = 1\n"})
        data = bytearray(path.read_bytes())
        central = data.find(b"PK\x01\x02")
        while central != -1:  # the general purpose flags of every entry: bit 0 is "encrypted"
            data[central + 8] |= 0x1
            central = data.find(b"PK\x01\x02", central + 4)
        path.write_bytes(bytes(data))
        self.refused(path, "encrypted")

    def test_too_many_entries_are_refused(self):
        path = self.zip({"satellite.toml": MANIFEST, "a": "", "b": "", "c": ""})
        with mock.patch.object(addon_packages, "MAX_ENTRIES", 3):
            self.refused(path, "entries")

    def test_too_much_once_unpacked_is_refused(self):
        path = self.zip({"satellite.toml": MANIFEST, "big": "x" * 1000})
        with mock.patch.object(addon_packages, "MAX_UNPACKED", 500):
            self.refused(path, "MB")


class UnpackTest(PackagesTestCase):
    def test_unpack_writes_only_the_satellites_folder(self):
        path = self.zip({"repo-main/README.md": "", "repo-main/satellite/satellite.toml": MANIFEST,
                         "repo-main/satellite/lib/x.py": "x = 1\n"})
        target = self.directory / "addons" / "link" / "organizer"
        unpack(path, inspect(path), target, self.directory / "staging")
        self.assertTrue((target / "satellite.toml").is_file())
        self.assertEqual((target / "lib" / "x.py").read_text(encoding="utf-8"), "x = 1\n")
        self.assertFalse((target / "README.md").exists())
        marker = json.loads((target / MARKER).read_text(encoding="utf-8"))
        self.assertEqual(marker, {"package": "organizer.zip", "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        self.assertTrue(is_packaged(target))

    def test_unpack_skips_a_config_toml_at_the_root(self):
        path = self.zip({"satellite.toml": MANIFEST, "config.toml": "secret = 1\n", "lib/config.toml": ""})
        target = self.directory / "organizer"
        unpack(path, inspect(path), target, self.directory / "staging")
        self.assertFalse((target / "config.toml").exists())
        self.assertTrue((target / "lib" / "config.toml").exists())

    def test_unpack_replaces_an_installed_folder(self):
        target = self.directory / "organizer"
        target.mkdir()
        (target / "old.py").write_text("", encoding="utf-8")
        path = self.zip({"satellite.toml": MANIFEST, "new.py": ""})
        unpack(path, inspect(path), target, self.directory / "staging")
        self.assertFalse((target / "old.py").exists())
        self.assertTrue((target / "new.py").exists())
        self.assertEqual(list((self.directory / "staging").iterdir()), [])

    def test_a_failed_unpack_leaves_the_installed_folder(self):
        target = self.directory / "organizer"
        target.mkdir()
        (target / "old.py").write_text("kept", encoding="utf-8")
        path = self.zip({"satellite.toml": MANIFEST, "big": "x" * 1000})
        info = inspect(path)
        with mock.patch.object(addon_packages, "MAX_UNPACKED", 500), self.assertRaises(PackageError):
            unpack(path, info, target, self.directory / "staging")
        self.assertEqual([item.name for item in target.iterdir()], ["old.py"])
        self.assertEqual((target / "old.py").read_text(encoding="utf-8"), "kept")
        self.assertEqual(list((self.directory / "staging").iterdir()), [])

    def test_a_config_toml_in_any_case_is_not_unpacked(self):
        path = self.zip({"satellite.toml": MANIFEST, "Config.TOML": "secret = 1\n"})
        target = self.directory / "organizer"
        unpack(path, inspect(path), target, self.directory / "staging")
        self.assertEqual(sorted(item.name for item in target.iterdir()), [MARKER, "satellite.toml"])

    def test_a_failed_replace_names_no_path_of_the_server(self):
        target = self.directory / "organizer"
        target.mkdir()
        path = self.zip({"satellite.toml": MANIFEST})
        info = inspect(path)
        denied = OSError(13, "Access is denied", str(target))
        with mock.patch.object(addon_packages.os, "replace", side_effect=denied), \
                self.assertRaises(PackageError) as caught:
            unpack(path, info, target, self.directory / "staging")
        self.assertNotIn(self.directory.name, str(caught.exception))
        self.assertIn("left as it was", str(caught.exception))

    def test_a_swap_that_cannot_put_the_old_folder_back_says_so(self):
        target = self.directory / "organizer"
        target.mkdir()
        (target / "old.py").write_text("kept", encoding="utf-8")
        path = self.zip({"satellite.toml": MANIFEST})
        info = inspect(path)
        real_replace = addon_packages.os.replace
        calls = []

        def replace(source, destination):
            calls.append(source)
            if len(calls) == 1:  # the installed folder set aside: works
                return real_replace(source, destination)
            raise OSError(13, "Access is denied")  # the new one in place, then the old one back: fail

        with mock.patch.object(addon_packages.os, "replace", side_effect=replace), \
                self.assertRaises(PackageError) as caught:
            unpack(path, info, target, self.directory / "staging")
        self.assertIn("could not be put back", str(caught.exception))
        self.assertNotIn("left as it was", str(caught.exception))
        aside = [item for item in (self.directory / "staging").iterdir() if item.name.endswith("-old")]
        self.assertEqual([(item / "old.py").read_text(encoding="utf-8") for item in aside], ["kept"])

    def test_clearing_staging_removes_leftovers_but_never_through_a_link(self):
        staging = self.directory / "staging"
        (staging / "organizer-1234").mkdir(parents=True)
        (staging / "organizer-1234" / "x.py").write_text("", encoding="utf-8")
        (staging / "upload-abcd.zip").write_bytes(b"partial")
        outside = self.directory / "outside"
        outside.mkdir()
        (outside / "keep.txt").write_text("kept", encoding="utf-8")
        try:
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(outside), str(staging / "linked"))
            else:
                os.symlink(outside, staging / "linked", target_is_directory=True)
        except OSError as error:
            self.skipTest(f"no link could be made here ({error})")
        addon_packages.clear_staging(staging)
        self.assertEqual(list(staging.iterdir()), [])
        self.assertEqual((outside / "keep.txt").read_text(encoding="utf-8"), "kept")

    def test_the_installed_digest_is_the_zips(self):
        path = self.zip({"satellite.toml": MANIFEST})
        target = self.directory / "organizer"
        unpack(path, inspect(path), target, self.directory / "staging")
        self.assertEqual(addon_packages.installed_digest(target), addon_packages.digest(path))
        self.assertIsNone(addon_packages.installed_digest(self.directory / "missing"))

    def test_is_packaged_is_false_without_the_marker(self):
        folder = self.directory / "organizer"
        folder.mkdir()
        self.assertFalse(is_packaged(folder))
        self.assertFalse(is_packaged(self.directory / "missing"))


if __name__ == "__main__":
    unittest.main()
