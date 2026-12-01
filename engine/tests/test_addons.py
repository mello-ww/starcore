"""Add-on Satellites: installed from elsewhere into the data dir's addons/native and
addons/link, discovered after the repository's own, marked with their origin
(docs/project/addons-design.md)."""

from contextlib import redirect_stdout
from pathlib import Path
import io
import shutil
import sys
import tempfile
import unittest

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
    def _engine(self, official=(), addons=(), addons_path=None):
        """A StarCore with only the given Satellites: official ones as (type, folder, name, files)
        in its own native/link, add-ons the same in addons/<type>/."""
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
            engine.start()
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

    def test_start_creates_the_addons_folders(self):
        engine, _ = self._engine()
        self.assertTrue((engine.addons_path / "native").is_dir())
        self.assertTrue((engine.addons_path / "link").is_dir())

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


if __name__ == "__main__":
    unittest.main()
