"""Add-on Satellites: installed from elsewhere into the data dir's addons/native and
addons/link, discovered after the repository's own, marked with their origin
(docs/project/addons-design.md)."""

from contextlib import redirect_stdout
from pathlib import Path
import io
import json
import shutil
import sys
import tempfile
import unittest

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
    def _engine(self, official=(), addons=(), addons_path=None, start=True):
        """A StarCore with only the given Satellites: official ones as (type, folder, name, files)
        in its own native/link, add-ons the same in addons/<type>/. Started, or with start=False
        only loaded, as the offline CLI does."""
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

        config_path = directory / "config.toml"
        config_path.write_text(
            '[engine]\nname = "StarCore"\n\n[server]\nenabled = false\nhost = "127.0.0.1"\nport = 0\n\n'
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

    def test_an_addon_folder_name_used_by_the_other_type_is_skipped(self):
        engine, output = self._engine(addons=[("native", "notes", "A", {}), ("link", "notes", "B", {})])
        self.assertEqual([satellite.manifest.name for satellite in engine.registry.all()], ["A"])
        self.assertIn("[WARNING]", output)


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
