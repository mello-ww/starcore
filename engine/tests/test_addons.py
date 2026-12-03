"""Add-on Satellites: installed from elsewhere into the data dir's addons/native and
addons/link, discovered after the repository's own, marked with their origin
(docs/project/addons-design.md)."""

from contextlib import redirect_stdout
from http.client import HTTPConnection
from pathlib import Path
from unittest import mock
import hashlib
import io
import json
import os
import shutil
import socket
import sys
import tempfile
import time
import unittest
import zipfile

from starcore import addon_packages
from starcore.addon_packages import MARKER
from starcore.api.payloads import catalog_revision, describe_satellite
from starcore.auth import AuthStore
from starcore.core import StarCore

ROUTES_API = "def routes():\n    return {{'who': lambda: '{answer}'}}\n"
EMPTY_API = "def routes():\n    return {}\n"


def _write(folder: Path, name: str, files: dict):
    """One Satellite folder: a minimal satellite.toml plus the given files."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "satellite.toml").write_text(
        f'name = "{name}"\nversion = "1.0.0"\nauthor = "test"\ndescription = "test"\n', encoding="utf-8")
    for filename, text in files.items():
        (folder / filename).parent.mkdir(parents=True, exist_ok=True)
        (folder / filename).write_text(text, encoding="utf-8")


def _zip(path: Path, name: str, satellite_type: str = "link", files: dict = None, version: str = "1.0.0",
         root: str = "") -> Path:
    """An add-on's zip: its manifest (with its type) and the given files, under `root`."""
    path.parent.mkdir(parents=True, exist_ok=True)
    manifest = (f'name = "{name}"\nversion = "{version}"\nauthor = "test"\ndescription = "test"\n'
                f'type = "{satellite_type}"\n')
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(root + "satellite.toml", manifest)
        for filename, text in (files or {}).items():
            archive.writestr(root + filename, text)
    return path


def _forget_modules(directory: Path):
    """Drops every module loaded from this test's folders, so one test's packages never
    answer for another's."""
    root = str(directory)
    for name, module in list(sys.modules.items()):
        paths = list(getattr(module, "__path__", None) or [])
        location = getattr(module, "__file__", None)
        if location:
            paths.append(location)
        if any(str(path).startswith(root) for path in paths):
            del sys.modules[name]


class AddonsTestCase(unittest.TestCase):
    def _engine(self, official=(), addons=(), addons_path=None, start=True, zips=(), prepare=None,
                server=False):
        """A StarCore with only the given Satellites: official ones as (type, folder, name, files)
        in its own native/link, add-ons the same in addons/<type>/, and zips waiting in addons/ as
        (file name, name, type, files). `prepare(directory)` runs last, before the start. Started,
        or with start=False only loaded, as the offline CLI does."""
        directory = Path(tempfile.mkdtemp(prefix="starcore-tests-"))
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)
        self.addCleanup(_forget_modules, directory)
        native, link = directory / "native", directory / "link"
        native.mkdir()
        link.mkdir()
        roots = {"native": native, "link": link}
        for satellite_type, folder, name, files in official:
            _write(roots[satellite_type] / folder, name, files)
        for satellite_type, folder, name, files in addons:
            _write(directory / "addons" / satellite_type / folder, name, files)
        for file_name, name, satellite_type, files in zips:
            _zip(directory / "addons" / file_name, name, satellite_type, files)
        if prepare is not None:
            prepare(directory)

        config_path = directory / "config.toml"
        config_path.write_text(
            f'[engine]\nname = "StarCore"\n\n[server]\nenabled = {str(server).lower()}\nhost = "127.0.0.1"\n'
            'port = 0\n\n'
            '[satellites]\nservices = false\n', encoding="utf-8")
        engine = StarCore(config_path)
        engine.native_path = native
        engine.link_path = link
        engine.addons_path = addons_path or directory / "addons"
        engine.auth = AuthStore(directory / "auth.json")
        output = io.StringIO()
        with redirect_stdout(output):
            engine.start() if start else engine.load()
        if start:
            self.addCleanup(self._stop, engine)
        return engine, output.getvalue()

    @staticmethod
    def _stop(engine):
        with redirect_stdout(io.StringIO()):
            engine.stop()


class DiscoveryTest(AddonsTestCase):
    def test_an_addon_loads_from_the_addons_folder_with_its_origin(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        satellite = engine.registry.get("Organizer")
        self.assertEqual((satellite.type, satellite.origin), ("link", "addon"))

    def test_a_satellite_of_the_repository_is_official(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})])
        self.assertEqual(engine.registry.get("Notes").origin, "official")

    def test_an_addon_named_like_an_official_satellite_is_not_loaded(self):
        engine, output = self._engine(official=[("native", "notes", "Notes", {})],
                                      addons=[("native", "other", "notes", {"api.py": EMPTY_API})])
        self.assertEqual([satellite.origin for satellite in engine.registry.all()], ["official"])
        self.assertNotIn("addons.native.other.api", sys.modules)  # its code never ran
        self.assertIn("[WARNING]", output)

    def test_of_two_addons_with_one_name_the_first_discovered_wins(self):
        engine, _ = self._engine(addons=[("native", "a", "Dup", {}), ("link", "b", "Dup", {})])
        self.assertEqual([satellite.type for satellite in engine.registry.all()], ["native"])

    def test_an_addon_folder_named_like_an_official_one_has_its_own_modules(self):
        engine, _ = self._engine(
            official=[("native", "notes", "Notes", {"api.py": ROUTES_API.format(answer="official")})],
            addons=[("native", "notes", "MyNotes", {"api.py": ROUTES_API.format(answer="addon")})])
        self.assertEqual(engine.registry.get("Notes").routes["who"](), "official")
        self.assertEqual(engine.registry.get("MyNotes").routes["who"](), "addon")
        self.assertIn("addons.native.notes.api", sys.modules)

    def test_an_addon_folder_named_like_an_official_one_has_its_own_commands(self):
        ask = "from ..library import WHO\n"
        engine, _ = self._engine(
            official=[("native", "notes", "Notes", {"library.py": "WHO = 'official'\n", "commands/ask.py": ask})],
            addons=[("native", "notes", "MyNotes", {"library.py": "WHO = 'addon'\n", "commands/ask.py": ask})])
        self.assertEqual(sys.modules["satellites.native.notes.commands.ask"].WHO, "official")
        self.assertEqual(sys.modules["addons.native.notes.commands.ask"].WHO, "addon")
        official = engine.registry.get("Notes").path
        self.assertEqual(list(sys.modules["satellites.native.notes"].__path__), [str(official)])

    def test_start_creates_the_addons_folders(self):
        engine, _ = self._engine()
        self.assertTrue((engine.addons_path / "native").is_dir())
        self.assertTrue((engine.addons_path / "link").is_dir())

    def test_loading_without_starting_creates_no_addons_folder(self):
        engine, _ = self._engine(start=False)  # the offline CLI only reads
        self.assertFalse(engine.addons_path.exists())

    def test_an_addon_folder_that_is_not_a_python_name_is_skipped(self):
        engine, output = self._engine(addons=[("native", "notes.v2", "Notes2", {}),
                                              ("native", "my-notes", "MyNotes", {})])
        self.assertEqual(engine.registry.all(), [])
        self.assertIn("notes.v2", output)
        self.assertIn("my-notes", output)

    def test_a_manifest_warning_is_printed_once(self):
        manifest = ('name = "Notes"\nversion = "1.0.0"\nauthor = "test"\ndescription = "test"\n'
                    'icon_name = "no-such-icon"\n')
        engine, output = self._engine(official=[("native", "notes", "Notes", {"satellite.toml": manifest})])
        self.assertEqual(output.count("no-such-icon"), 1)
        reload_output = io.StringIO()
        with redirect_stdout(reload_output):
            engine.reload_satellite("Notes")
        self.assertEqual(reload_output.getvalue().count("no-such-icon"), 1)

    def test_an_addons_folder_that_cannot_be_made_is_a_warning(self):
        blocker = Path(tempfile.mkdtemp(prefix="starcore-tests-")) / "a-file"
        self.addCleanup(shutil.rmtree, blocker.parent, ignore_errors=True)
        blocker.write_text("", encoding="utf-8")
        engine, output = self._engine(addons_path=blocker / "addons")  # mkdir under a file fails
        self.assertEqual(engine.registry.all(), [])
        self.assertIn("[WARNING]", output)

    def test_a_reloaded_addon_keeps_its_origin(self):
        engine, _ = self._engine(addons=[("native", "organizer", "Organizer", {})])
        with redirect_stdout(io.StringIO()):
            engine.reload_satellite("Organizer")
        satellite = engine.registry.get("Organizer")
        self.assertEqual((satellite.origin, satellite.type), ("addon", "native"))
        self.assertIn("addons.native.organizer", sys.modules)

    def test_an_addon_renamed_like_an_official_satellite_is_not_reloaded(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})],
                                 addons=[("native", "organizer", "Organizer", {})])
        _write(engine.addons_path / "native" / "organizer", "notes", {})
        with redirect_stdout(io.StringIO()):
            result = engine.reload_satellite("Organizer")
        self.assertIsNotNone(result["error"])
        self.assertEqual([(s.manifest.name, s.origin) for s in engine.registry.all()],
                         [("Notes", "official"), ("Organizer", "addon")])

    def test_a_satellite_renamed_to_a_free_name_takes_its_own_place(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})],
                                 addons=[("native", "organizer", "Organizer", {})])
        _write(engine.addons_path / "native" / "organizer", "Sorter", {})
        with redirect_stdout(io.StringIO()):
            result = engine.reload_satellite("Organizer")
        self.assertIsNone(result["error"])
        self.assertEqual([(s.manifest.name, s.origin) for s in engine.registry.all()],
                         [("Notes", "official"), ("Sorter", "addon")])



class DataTest(AddonsTestCase):
    """An add-on's settings and data live in addons/data/<folder>, apart from its code, which an
    update replaces; an official Satellite keeps both in its own folder."""

    def test_an_official_satellites_data_path_is_its_folder(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})])
        satellite = engine.registry.get("Notes")
        self.assertEqual(satellite.data_path, satellite.path)

    def test_an_addons_data_path_is_its_own_data_folder(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        data_path = engine.registry.get("Organizer").data_path
        self.assertEqual(data_path, engine.addons_path / "data" / "organizer")
        self.assertTrue(data_path.is_dir())

    def test_an_addons_config_lives_in_its_data_folder(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer",
                                          {"config.default.toml": "answer = 1\n"})])
        satellite = engine.registry.get("Organizer")
        self.assertEqual(satellite.config.path, satellite.data_path / "config.toml")
        self.assertEqual(satellite.config.get("answer"), 1)
        self.assertFalse((satellite.path / "config.toml").exists())

    def test_a_config_in_an_addons_code_folder_is_moved_once(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {"config.toml": "answer = 2\n"})])
        satellite = engine.registry.get("Organizer")
        self.assertEqual(satellite.config.get("answer"), 2)
        self.assertTrue((satellite.data_path / "config.toml").is_file())
        self.assertFalse((satellite.path / "config.toml").exists())

    def test_disabling_an_addon_is_kept_in_its_data_folder(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        with redirect_stdout(io.StringIO()):
            engine.set_satellite_enabled("Organizer", False)
        data_path = engine.registry.get("Organizer").data_path
        self.assertIn("enabled = false", (data_path / "config.toml").read_text(encoding="utf-8"))

    def test_a_reloaded_addon_keeps_its_data_path(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        with redirect_stdout(io.StringIO()):
            engine.reload_satellite("Organizer")
        self.assertEqual(engine.registry.get("Organizer").data_path,
                         engine.addons_path / "data" / "organizer")

    def test_an_addon_whose_data_folder_cannot_be_made_is_skipped_not_fatal(self):
        def block_data(directory):
            (directory / "addons" / "data").write_text("", encoding="utf-8")  # a file, not a folder

        engine, output = self._engine(official=[("native", "notes", "Notes", {})],
                                      addons=[("link", "organizer", "Organizer", {})], prepare=block_data)
        self.assertEqual([satellite.manifest.name for satellite in engine.registry.all()], ["Notes"])
        self.assertIn("[WARNING]", output)

    def test_an_addon_folder_name_used_by_the_other_type_is_skipped(self):
        engine, output = self._engine(addons=[("native", "notes", "A", {}), ("link", "notes", "B", {})])
        self.assertEqual([satellite.manifest.name for satellite in engine.registry.all()], ["A"])
        self.assertIn("[WARNING]", output)


class PackagesTest(AddonsTestCase):
    """Zips waiting in addons/: unpacked at start, before discovery, kept in addons/packages."""

    def _apply(self, engine):
        output = io.StringIO()
        with redirect_stdout(output):
            engine.apply_packages()
        return output.getvalue()

    def test_a_dropped_zip_is_installed_at_start(self):
        engine, _ = self._engine(zips=[("organizer-1.0.zip", "Organizer", "link", {"api.py": EMPTY_API})])
        satellite = engine.registry.get("Organizer")
        self.assertEqual((satellite.origin, satellite.type), ("addon", "link"))
        self.assertEqual(satellite.path, engine.addons_path / "link" / "organizer")
        kept = engine.addons_path / "packages" / "organizer.zip"
        self.assertFalse((engine.addons_path / "organizer-1.0.zip").exists())
        marker = json.loads((satellite.path / MARKER).read_text(encoding="utf-8"))
        self.assertEqual(marker["sha256"], hashlib.sha256(kept.read_bytes()).hexdigest())

    def test_an_update_replaces_the_code_and_keeps_the_data(self):
        engine, _ = self._engine(zips=[("organizer.zip", "Organizer", "link", {"old.py": ""})])
        data = engine.addons_path / "data" / "organizer" / "config.toml"
        data.write_text("answer = 5\n", encoding="utf-8")
        _zip(engine.addons_path / "organizer-2.zip", "Organizer", "link", {"new.py": ""}, version="2.0.0")
        self._apply(engine)
        code = engine.addons_path / "link" / "organizer"
        self.assertFalse((code / "old.py").exists())
        self.assertTrue((code / "new.py").exists())
        self.assertEqual(data.read_text(encoding="utf-8"), "answer = 5\n")
        with zipfile.ZipFile(engine.addons_path / "packages" / "organizer.zip") as archive:
            self.assertIn('version = "2.0.0"', archive.read("satellite.toml").decode("utf-8"))

    def test_a_zip_named_like_an_official_satellite_is_refused_and_stays(self):
        engine, output = self._engine(official=[("native", "notes", "Notes", {})],
                                      zips=[("notes.zip", "NOTES", "link", {})])
        self.assertEqual([satellite.origin for satellite in engine.registry.all()], ["official"])
        self.assertTrue((engine.addons_path / "notes.zip").is_file())
        self.assertFalse((engine.addons_path / "link" / "notes").exists())
        self.assertIn("[WARNING]", output)

    def test_a_zip_for_a_hand_installed_folder_is_refused(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {"keep.py": ""})],
                                 zips=[("organizer.zip", "Organizer", "link", {"new.py": ""})])
        folder = engine.addons_path / "link" / "organizer"
        self.assertTrue((folder / "keep.py").exists())
        self.assertFalse((folder / "new.py").exists())
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())

    def test_a_zip_named_like_another_addon_is_refused(self):
        engine, _ = self._engine(addons=[("link", "other", "Organizer", {})],
                                 zips=[("organizer.zip", "Organizer", "link", {})])
        self.assertFalse((engine.addons_path / "link" / "organizer").exists())
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())

    def test_the_newest_of_two_zips_for_one_addon_is_installed(self):
        engine, _ = self._engine(start=False, zips=[("a-new.zip", "Organizer", "link", {}),
                                                    ("b-old.zip", "Organizer", "link", {})])
        _zip(engine.addons_path / "a-new.zip", "Organizer", "link", {}, version="2.0.0")
        os.utime(engine.addons_path / "b-old.zip", (1_000_000_000, 1_000_000_000))
        os.utime(engine.addons_path / "a-new.zip", (2_000_000_000, 2_000_000_000))
        self._apply(engine)
        manifest = engine.addons_path / "link" / "organizer" / "satellite.toml"
        self.assertIn('version = "2.0.0"', manifest.read_text(encoding="utf-8"))

    def test_loading_without_starting_applies_no_zip(self):
        engine, _ = self._engine(start=False, zips=[("organizer.zip", "Organizer", "link", {})])
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())
        self.assertFalse((engine.addons_path / "link").exists())

    def test_a_zip_for_a_linked_folder_is_refused_and_the_link_kept(self):
        def link_folder(directory):
            outside = directory / "elsewhere"
            _write(outside, "Organizer", {"keep.py": ""})
            link = directory / "addons" / "link" / "organizer"
            link.parent.mkdir(parents=True, exist_ok=True)
            try:
                if os.name == "nt":
                    import _winapi
                    _winapi.CreateJunction(str(outside), str(link))
                else:
                    os.symlink(outside, link, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"no link could be made here ({error})")

        engine, _ = self._engine(prepare=link_folder,
                                 zips=[("organizer.zip", "Organizer", "link", {"new.py": ""})])
        link = engine.addons_path / "link" / "organizer"
        self.assertTrue(link.is_symlink() or os.path.isjunction(link))
        outside = link.parent.parent.parent / "elsewhere"
        self.assertEqual(sorted(item.name for item in outside.iterdir()), ["keep.py", "satellite.toml"])
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())

    def test_a_waiting_zip_with_no_room_to_unpack_does_not_stop_the_start(self):
        def block_staging(directory):
            (directory / "addons" / ".staging").write_text("", encoding="utf-8")  # a file, not a folder

        engine, output = self._engine(official=[("native", "notes", "Notes", {})], prepare=block_staging,
                                      zips=[("organizer.zip", "Organizer", "link", {})])
        self.assertIsNotNone(engine.registry.get("Notes"))
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())
        self.assertIn("[WARNING]", output)

    def test_a_manifest_that_is_not_utf8_does_not_stop_the_start(self):
        def bad_manifest(directory):
            folder = directory / "native" / "broken"
            folder.mkdir(parents=True)
            (folder / "satellite.toml").write_bytes(b'name = "\xff\xfe"\n')

        engine, output = self._engine(official=[("native", "notes", "Notes", {})], prepare=bad_manifest,
                                      zips=[("organizer.zip", "Organizer", "link", {})])
        self.assertEqual(sorted(s.manifest.name for s in engine.registry.all()), ["Notes", "Organizer"])
        self.assertIn("[WARNING]", output)
        self.assertEqual(engine.rediscover()["pending"], [])

    def test_a_zip_of_another_name_for_the_same_folder_is_refused(self):
        engine, _ = self._engine(zips=[("a.zip", "My-Addon", "link", {"keep.py": ""})])
        _zip(engine.addons_path / "b.zip", "my addon", "link", {"other.py": ""})  # also folder my_addon
        result = engine.rediscover()
        self.assertEqual(result["pending"], [])
        self.assertIn("My-Addon", result["errors"][0]["error"])
        self._apply(engine)
        folder = engine.addons_path / "link" / "my_addon"
        self.assertTrue((folder / "keep.py").exists())
        self.assertFalse((folder / "other.py").exists())
        self.assertTrue((engine.addons_path / "b.zip").is_file())

    def test_a_zip_for_an_addon_installed_by_hand_says_where_its_settings_are(self):
        engine, _ = self._engine(addons=[("link", "music_organizer", "MusicOrganizer", {}),
                                         ("native", "notes", "Notes", {})],
                                 zips=[("organizer.zip", "MusicOrganizer", "link", {}),
                                       ("notes.zip", "Notes", "native", {})])
        errors = {error["folder"]: error["error"] for error in engine.rediscover()["errors"]}
        self.assertIn("addons/data/music_organizer", errors["organizer.zip"])  # another folder: moved by hand
        self.assertIn("addons/data/notes", errors["notes.zip"])  # the same folder: its settings stay

    def test_leftovers_in_staging_are_cleared_at_start(self):
        def leftovers(directory):
            staging = directory / "addons" / ".staging"
            (staging / "organizer-1234").mkdir(parents=True)
            (staging / "upload-abcd.zip").write_bytes(b"partial")

        engine, _ = self._engine(prepare=leftovers)
        staging = engine.addons_path / ".staging"
        self.assertEqual(list(staging.iterdir()) if staging.is_dir() else [], [])

    def test_a_zip_that_cannot_be_kept_is_not_installed_again(self):
        def block_packages(directory):
            (directory / "addons" / "packages").write_text("", encoding="utf-8")  # a file, not a folder

        engine, output = self._engine(prepare=block_packages, zips=[("organizer.zip", "Organizer", "link", {})])
        self.assertIsNotNone(engine.registry.get("Organizer"))
        self.assertIn("[WARNING]", output)
        sentinel = engine.addons_path / "link" / "organizer" / "sentinel.txt"
        sentinel.write_text("", encoding="utf-8")
        self._apply(engine)
        self.assertTrue(sentinel.exists())  # the same zip is not unpacked a second time
        self.assertEqual(engine.rediscover()["pending"], [])

    def test_a_waiting_zip_is_pending(self):
        engine, _ = self._engine()
        _zip(engine.addons_path / "organizer-1.0.zip", "Organizer")
        result = engine.rediscover()
        self.assertEqual(result["pending"], [{"name": "Organizer", "type": "link", "origin": "addon",
                                              "folder": "organizer", "package": "organizer-1.0.zip",
                                              "update": False}])
        self.assertEqual(result["errors"], [])

    def test_a_waiting_update_is_pending_as_one(self):
        engine, _ = self._engine(zips=[("organizer.zip", "Organizer", "link", {})])
        _zip(engine.addons_path / "organizer-2.zip", "Organizer", version="2.0.0")
        self.assertEqual([entry["update"] for entry in engine.rediscover()["pending"]], [True])

    def test_a_bad_waiting_zip_is_an_error(self):
        engine, _ = self._engine()
        (engine.addons_path / "bad.zip").write_bytes(b"hello")
        result = engine.rediscover()
        self.assertEqual(result["pending"], [])
        self.assertEqual([error["folder"] for error in result["errors"]], ["bad.zip"])


class UploadTest(AddonsTestCase):
    """POST /api/catalog/addons: a zip sent from a client, checked at once, waiting for a restart."""

    ENDPOINT = "/api/catalog/addons"

    def _server(self, administrator=True, **kwargs):
        """An engine with Mission Control and, unless administrator=False, its administrator
        signed in: self.session is that session's token, sent by _post."""
        engine, _ = self._engine(server=True, **kwargs)
        if not engine.api.running:
            self.skipTest("Mission Control could not be started")
        self.session = engine.auth.bootstrap("admin", "a very good password") if administrator else None
        return engine

    def _post(self, engine, body: bytes, headers=None, method="POST"):
        connection = HTTPConnection("127.0.0.1", engine.api.port, timeout=10)
        signed_in = {"Authorization": f"Bearer {self.session}"} if self.session else {}
        try:
            connection.request(method, self.ENDPOINT, body=body,
                               headers={"Content-Type": "application/zip", **signed_in, **(headers or {})})
            response = connection.getresponse()
            text = response.read()
            return response.status, json.loads(text) if text else None
        finally:
            connection.close()

    def _organizer(self, name="Organizer"):
        directory = Path(tempfile.mkdtemp(prefix="starcore-tests-"))
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)
        return _zip(directory / "organizer.zip", name, "link", {"api.py": EMPTY_API}).read_bytes()

    def _left(self, engine):
        """What a refused or cut upload might have left behind: zips and staged files."""
        staging = engine.addons_path / ".staging"
        return ([path.name for path in engine.addons_path.glob("*.zip")]
                + ([path.name for path in staging.iterdir()] if staging.is_dir() else []))

    def test_a_sent_zip_waits_for_a_restart(self):
        engine = self._server()
        status, payload = self._post(engine, self._organizer())
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload, {"name": "Organizer", "version": "1.0.0", "type": "link",
                                   "folder": "organizer", "update": False})
        self.assertTrue((engine.addons_path / "organizer.zip").is_file())
        self.assertIsNone(engine.registry.get("Organizer"))
        self.assertEqual([entry["name"] for entry in engine.rediscover()["pending"]], ["Organizer"])

    def test_a_bad_zip_is_refused_with_a_sentence(self):
        engine = self._server()
        status, payload = self._post(engine, b"hello")
        self.assertEqual(status, 400)
        self.assertIn("zip", payload["error"])
        self.assertEqual(self._left(engine), [])

    def test_nothing_of_the_zip_is_left_once_the_answer_goes(self):
        # what the client reads must already be true: a test (or a client) that looks right
        # after the answer must not find the zip still being removed
        from starcore.api.server import RequestHandler
        engine = self._server()
        seen = []
        send = RequestHandler._send_json

        def watching(handler, payload, *args, **kwargs):
            if handler.path == self.ENDPOINT:
                seen.append(self._left(engine))
            return send(handler, payload, *args, **kwargs)

        with mock.patch.object(RequestHandler, "_send_json", watching):
            self._post(engine, b"hello")
            self._post(engine, self._organizer(name="Notes2"))
        self.assertEqual(seen, [[], ["notes2.zip"]])

    def test_a_zip_named_like_an_official_satellite_is_a_conflict(self):
        engine = self._server(official=[("native", "notes", "Notes", {})])
        status, payload = self._post(engine, self._organizer(name="Notes"))
        self.assertEqual(status, 409)
        self.assertIn("official", payload["error"])
        self.assertEqual(self._left(engine), [])

    def test_a_zip_too_large_is_refused(self):
        engine = self._server()
        with mock.patch.object(addon_packages, "MAX_UPLOAD", 10):
            status, payload = self._post(engine, self._organizer())
        self.assertEqual(status, 413)
        self.assertEqual(self._left(engine), [])

    def test_get_is_not_allowed(self):
        engine = self._server()
        self.assertEqual(self._post(engine, None, method="GET")[0], 405)

    def test_a_cut_upload_leaves_nothing(self):
        engine = self._server()
        with socket.create_connection(("127.0.0.1", engine.api.port), timeout=10) as connection:
            connection.sendall(b"POST " + self.ENDPOINT.encode() + b" HTTP/1.1\r\nHost: localhost\r\n"
                               b"Content-Type: application/zip\r\nContent-Length: 1000\r\n"
                               + f"Authorization: Bearer {self.session}\r\n\r\n".encode() + b"x" * 10)
        deadline = time.monotonic() + 5
        while self._left(engine) and time.monotonic() < deadline:
            time.sleep(0.05)
        time.sleep(0.2)  # long enough for a file the server would still write
        self.assertEqual(self._left(engine), [])

    def test_a_sent_zip_never_replaces_a_waiting_zip_of_another_addon(self):
        engine = self._server()
        _zip(engine.addons_path / "organizer.zip", "Other")  # dropped by hand while StarCore runs
        status, payload = self._post(engine, self._organizer())
        self.assertEqual(status, 200, payload)
        self.assertEqual(sorted(entry["name"] for entry in engine.rediscover()["pending"]), ["Organizer", "Other"])

    def test_an_addons_folder_that_cannot_be_written_is_a_sentence(self):
        def block_staging(directory):
            (directory / "addons").mkdir(parents=True, exist_ok=True)
            (directory / "addons" / ".staging").write_text("", encoding="utf-8")

        engine = self._server(prepare=block_staging)
        status, payload = self._post(engine, self._organizer())
        self.assertEqual(status, 500)
        self.assertIn("add-ons folder", payload["error"])

    def test_a_client_that_stalls_on_a_zip_too_large_is_answered(self):
        engine = self._server()
        with mock.patch.object(addon_packages, "MAX_UPLOAD", 10), \
                mock.patch("starcore.api.server.RAW_BODY_TIMEOUT", 0.5), \
                socket.create_connection(("127.0.0.1", engine.api.port), timeout=5) as connection:
            connection.sendall(b"POST " + self.ENDPOINT.encode() + b" HTTP/1.1\r\nHost: localhost\r\n"
                               b"Content-Type: application/zip\r\nContent-Length: 100\r\n"
                               + f"Authorization: Bearer {self.session}\r\n\r\n".encode() + b"x" * 20)
            answer = connection.recv(64)  # a server still reading the body times this out
        self.assertIn(b" 413 ", answer)

    def test_a_zip_sent_before_an_administrator_exists_is_refused(self):
        engine = self._server(administrator=False)  # a local client is otherwise let through before setup
        status, _ = self._post(engine, self._organizer())
        self.assertEqual(status, 401)
        self.assertEqual(self._left(engine), [])

    def test_a_device_credential_cannot_install(self):
        engine = self._server()
        token, _ = engine.auth.create_device("admin", "media.sync", "Phone")
        status, _ = self._post(engine, self._organizer(), headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(status, 403)
        self.assertEqual(self._left(engine), [])


class CatalogTest(AddonsTestCase):
    def test_the_catalog_entry_says_where_a_satellite_comes_from(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})],
                                 addons=[("link", "organizer", "Organizer", {})])
        entries = [describe_satellite(engine, satellite) for satellite in engine.registry.all()]
        self.assertEqual({entry["name"]: entry["origin"] for entry in entries},
                         {"Notes": "official", "Organizer": "addon"})

    def test_the_origin_is_part_of_the_catalog_revision(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        before = catalog_revision(engine)
        engine.registry.get("Organizer").origin = "official"
        self.assertNotEqual(catalog_revision(engine), before)

    def test_status_counts_the_addons(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})],
                                 addons=[("native", "a", "A", {}), ("link", "b", "B", {})])
        self.assertEqual(engine.status()["satellites"], {"total": 3, "native": 2, "link": 1, "addons": 2})


class RediscoveryTest(AddonsTestCase):
    def test_an_addon_added_while_running_is_pending(self):
        engine, _ = self._engine()
        _write(engine.addons_path / "link" / "organizer", "Organizer", {})
        result = engine.rediscover()
        self.assertEqual(result["pending"],
                         [{"name": "Organizer", "type": "link", "origin": "addon", "folder": "organizer"}])
        self.assertEqual(result["errors"], [])

    def test_an_official_satellite_added_while_running_is_pending_as_official(self):
        engine, _ = self._engine()
        _write(engine.native_path / "notes", "Notes", {})
        self.assertEqual(engine.rediscover()["pending"],
                         [{"name": "Notes", "type": "native", "origin": "official", "folder": "notes"}])

    def test_an_addon_added_with_a_name_already_loaded_is_an_error_not_pending(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})])
        _write(engine.addons_path / "native" / "other", "NOTES", {})
        result = engine.rediscover()
        self.assertEqual(result["pending"], [])
        self.assertEqual([error["folder"] for error in result["errors"]], ["other"])

    def test_an_official_folder_named_like_a_loaded_addon_is_pending_in_its_place(self):
        engine, _ = self._engine(addons=[("native", "notes", "Notes", {})])
        _write(engine.native_path / "notes", "NOTES", {})
        result = engine.rediscover()
        # at the next restart the official one is discovered first and the add-on is skipped
        self.assertEqual(result["pending"],
                         [{"name": "NOTES", "type": "native", "origin": "official", "folder": "notes"}])
        self.assertEqual(len(result["errors"]), 1)
        self.assertEqual(result["errors"][0]["satellite"], "Notes")
        self.assertIn("next restart", result["errors"][0]["error"])

    def test_of_two_new_folders_with_one_name_only_the_first_is_pending(self):
        engine, _ = self._engine()
        _write(engine.addons_path / "native" / "a", "Dup", {})
        _write(engine.addons_path / "link" / "b", "Dup", {})
        result = engine.rediscover()
        self.assertEqual([entry["folder"] for entry in result["pending"]], ["a"])
        self.assertEqual([error["folder"] for error in result["errors"]], ["b"])


class TerminalTest(AddonsTestCase):
    def _run(self, engine, line):
        from starcore.cli import runner
        return engine.run_command(line, runner.terminal_context(engine))

    def test_the_satellites_list_says_where_each_comes_from(self):
        engine, _ = self._engine(official=[("native", "notes", "Notes", {})],
                                 addons=[("link", "organizer", "Organizer", {})])
        payload = json.loads(self._run(engine, "satellites --json").stdout)
        self.assertEqual({item["name"]: item["origin"] for item in payload["data"]["satellites"]},
                         {"Notes": "official", "Organizer": "addon"})
        self.assertIn("Origin", self._run(engine, "satellites").stdout)
        self.assertIn("not verified", self._run(engine, "satellites show organizer").stdout)

    def test_engine_status_counts_the_addons(self):
        engine, _ = self._engine(addons=[("link", "organizer", "Organizer", {})])
        self.assertIn("add-ons: 1", self._run(engine, "engine status").stdout)


if __name__ == "__main__":
    unittest.main()
