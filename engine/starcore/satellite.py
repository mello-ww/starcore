from pathlib import Path

from .manifest import SatelliteManifest
from .satellite_config import SatelliteConfig

def package_name(origin: str, satellite_type: str, folder: str) -> str:
    """The Python package a Satellite's modules (api, state, lifecycle, commands) are
    imported under. An add-on's live apart from the official ones', so an add-on folder
    named like an official one can never shadow or be shadowed by its modules."""
    root = "addons" if origin == "addon" else "satellites"
    return f"{root}.{satellite_type}.{folder}"


def addon_data_path(satellite_dir: Path) -> Path:
    """Where an add-on keeps its config.toml and whatever it stores: addons/data/<folder>,
    beside addons/native and addons/link, so replacing its code (an update) never touches
    them. An official Satellite keeps both in its own folder."""
    return satellite_dir.parent.parent / "data" / satellite_dir.name


class Satellite:
    def __init__(self, manifest: SatelliteManifest, config: SatelliteConfig, satellite_type: str, path: Path,
                 state_provider=None, routes: dict = None, page: dict = None, lifecycle: dict = None,
                 ui=None, origin: str = "official", data_path: Path = None):
        self.manifest = manifest
        self.config = config
        self.type = satellite_type
        # "official" (shipped in the StarCore repository) or "addon" (installed from
        # elsewhere into the data dir's addons/ folder, its code not verified by StarCore)
        self.origin = origin
        self.path = path
        # where it keeps its settings and data, and resolves relative storage paths: its own
        # folder for an official Satellite, addons/data/<folder> for an add-on
        self.data_path = data_path if data_path is not None else path
        self.state_provider = state_provider
        self.routes = routes or {}
        self.page = page
        self.lifecycle = lifecycle or {}
        # its ui.json (ui_contract.UiDefinition), or None - metadata only, so
        # StarCore.rediscover() can refresh it without touching any code
        self.ui = ui
        # its android_widgets.json (android_widgets.AndroidWidgets), or None - read beside the
        # ui.json, at loading and at each rediscovery, for the phone's home screen widget
        self.android_widgets = None
        # None until a start/stop hook has actually run once - a satellite with
        # no background service (see has_service) never gets a True/False value
        # and is simply "running" whenever it's enabled, since there's nothing
        # to actually be stopped
        self.running = None
        self.last_error = None

    @property
    def package(self) -> str:
        return package_name(self.origin, self.type, self.path.name)

    @property
    def assets_path(self) -> Path:
        return self.path / "mission_control"

    @property
    def enabled(self) -> bool:
        return bool(self.config.get("enabled", True))

    @property
    def has_service(self) -> bool:
        """Whether this satellite declares a start/stop hook at all - see
        "Running a background service" in docs/satellites/README.md. Purely generic:
        a satellite either wires up satellite.py or it doesn't, and the Core
        never needs to know which one this happens to be."""
        return bool(self.lifecycle)

    def start(self, engine) -> tuple:
        return self._run("start", engine)

    def stop(self, engine) -> tuple:
        return self._run("stop", engine)

    def _run(self, hook: str, engine) -> tuple:
        """Runs a lifecycle hook, isolating its failure the same way state() does.

        Returns (success, error) so a caller that needs to know what actually
        happened - Mission Control's enable/disable/reload controls, in
        particular - can report it honestly instead of assuming the hook
        worked just because it didn't crash the Core. A satellite with no
        hook for this event counts as a no-op success, matching the existing
        "both are optional" contract (see docs/satellites/README.md).
        """
        handler = self.lifecycle.get(hook)
        if handler is None:
            return True, None

        try:
            handler(engine, self)
        except Exception as error:
            message = f"{hook} hook of satellite '{self.manifest.name}' failed: {error}"
            print(f"[WARNING]: {message}")
            self.last_error = message
            return False, message

        self.last_error = None
        self.running = hook == "start"
        return True, None

    def state(self, engine) -> dict:
        if self.state_provider is None:
            return {}

        try:
            state = self.state_provider(engine, self)
        except Exception as error:
            print(f"[WARNING]: state provider of satellite '{self.manifest.name}' failed: {error}")
            return {}

        if not isinstance(state, dict):
            print(f"[WARNING]: state provider of satellite '{self.manifest.name}' did not return a dictionary. Ignoring.")
            return {}

        return state
