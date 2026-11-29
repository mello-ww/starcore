"""The latest published StarCore release, checked on GitHub at most once a day.

This is the Engine's only outgoing request that is not something the owner asked for
in the moment, so it is small, visible and switchable:

- one HTTPS GET of the public releases list of the configured repository
  (`updates.repository`, "owner/name"), carrying no account, token, address, version
  or installation identifier - only a fixed User-Agent;
- at most one successful check per day (`CHECK_INTERVAL`), kept in a cache file in
  StarCore's data directory so a restart does not ask again; a failed check is retried
  after `RETRY_INTERVAL`, never in a loop;
- never on a request's thread: `/api/status` serves what is cached and, when the cache
  is stale, starts one background refresh;
- off entirely with `updates.check = false`: nothing is sent, nothing is cached.

The Engine only reports what it found. Comparing it with the app's and the server's own
version is the clients' job (Mission Control and the Android app), so a build that is
*ahead* of the latest release, as a development build is, is never reported as a problem.
"""

from datetime import datetime, timezone
from pathlib import Path
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request

CHECK_INTERVAL = 24 * 3600
RETRY_INTERVAL = 3600
TIMEOUT = 8
USER_AGENT = "StarCore-update-check"

# "owner/name", as GitHub allows them
REPOSITORY = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$")
_TAG = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)(?:\.(\d+))?)?$")
_RANK = {"alpha": 1, "beta": 2, "rc": 3}


def parse_tag(tag) -> tuple | None:
    """A sortable key for a release tag like v0.1.0 or v0.1.0-alpha.2 (a pre-release
    sorts before its release), or None for a tag that is not a StarCore version."""
    match = _TAG.match(str(tag or "").strip())
    if not match:
        return None
    major, minor, patch, label, number = match.groups()
    rank = 9 if label is None else _RANK.get(label.lower(), 0)
    return (int(major), int(minor), int(patch), rank, int(number or 0))


def _pick(releases, repository: str, allow_prerelease: bool) -> dict | None:
    """The newest usable release from GitHub's list, reduced to what clients need."""
    base = f"https://github.com/{repository}/"
    best = None
    for release in releases if isinstance(releases, list) else []:
        if not isinstance(release, dict) or release.get("draft"):
            continue
        key = parse_tag(release.get("tag_name"))
        if key is None or (release.get("prerelease") and not allow_prerelease):
            continue
        page = release.get("html_url")
        if not isinstance(page, str) or not page.startswith(base):
            continue
        if best is None or key > best[0]:
            best = (key, release, page)
    if best is None:
        return None
    _, release, page = best
    apk = None
    for asset in release.get("assets") or []:
        name = asset.get("name") if isinstance(asset, dict) else None
        link = asset.get("browser_download_url") if isinstance(asset, dict) else None
        if (isinstance(name, str) and name.lower().endswith(".apk")
                and isinstance(link, str) and link.startswith(base + "releases/download/")):
            apk = link
            break
    published = release.get("published_at")
    return {
        "version": str(release["tag_name"]).strip().lstrip("v"),
        "prerelease": bool(release.get("prerelease")),
        "url": page,
        "apk_url": apk,
        "published": published if isinstance(published, str) else None,
    }


def fetch_releases(repository: str):
    """The repository's public releases (GitHub REST API, unauthenticated)."""
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repository}/releases?per_page=20",
        headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.loads(response.read(2_000_000).decode("utf-8"))


class UpdateChecker:
    def __init__(self, config, cache_path: Path, version: str, fetch=fetch_releases, clock=time.time):
        self._config = config
        self._cache_path = Path(cache_path)
        self._version = version
        self._fetch = fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._running = False
        self._state = self._load()

    # settings are read each time, so changing them in Mission Control applies at once
    def _settings(self) -> dict:
        return self._config.section("updates")

    @property
    def enabled(self) -> bool:
        # STARCORE_UPDATE_CHECK=0 switches it off whatever the file says (containers, test runs)
        if os.environ.get("STARCORE_UPDATE_CHECK", "").strip() in ("0", "false", "no", "off"):
            return False
        return self._settings().get("check", True) is True

    @property
    def repository(self) -> str | None:
        repository = str(self._settings().get("repository", "")).strip()
        return repository if REPOSITORY.match(repository) else None

    def _load(self) -> dict:
        try:
            state = json.loads(self._cache_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return state if isinstance(state, dict) else {}

    def _save(self):
        try:
            self._cache_path.parent.mkdir(parents=True, exist_ok=True)
            self._cache_path.write_text(json.dumps(self._state), encoding="utf-8")
        except OSError:
            pass  # the cache is a convenience; losing it only costs one extra check

    def _due(self) -> bool:
        repository = self.repository
        if not self.enabled or repository is None:
            return False
        if self._state.get("repository") != repository:
            return True
        # an Engine updated since the last check (the release it was updated to is the one
        # the cache may not know yet) asks again at once, whatever the day's wait
        if self._state.get("engine") != self._version:
            return True
        attempted = self._state.get("attempted") or 0
        wait = CHECK_INTERVAL if self._state.get("ok") else RETRY_INTERVAL
        return not isinstance(attempted, (int, float)) or self._clock() - attempted >= wait

    def refresh(self) -> None:
        """One check now (the background thread's body; tests call it directly)."""
        repository = self.repository
        if not self.enabled or repository is None:
            return
        allow_prerelease = parse_tag(self._version) is not None and parse_tag(self._version)[3] < 9
        try:
            latest = _pick(self._fetch(repository), repository, allow_prerelease)
            outcome = {"ok": True, "latest": latest, "error": None}
        except (OSError, ValueError, urllib.error.URLError):
            outcome = {"ok": False, "error": "could not reach GitHub"}
        with self._lock:
            kept = {} if self._state.get("repository") != repository else {"latest": self._state.get("latest")}
            self._state = {"repository": repository, "engine": self._version, "attempted": self._clock(),
                           **kept, **outcome}
            self._save()

    def _refresh_in_background(self):
        try:
            self.refresh()
        finally:
            self._running = False

    def snapshot(self, refresh: bool = True) -> dict:
        """What /api/status reports under "updates". Never waits for the network."""
        if not self.enabled:
            return {"enabled": False, "repository": None, "checked": None, "latest": None, "error": None}
        repository = self.repository
        if refresh and self._due() and not self._running:
            self._running = True
            threading.Thread(target=self._refresh_in_background, name="update-check", daemon=True).start()
        state = self._state if self._state.get("repository") == repository else {}
        attempted = state.get("attempted")
        checked = None
        if state.get("ok") and isinstance(attempted, (int, float)):
            checked = datetime.fromtimestamp(attempted, timezone.utc).isoformat(timespec="seconds")
        return {
            "enabled": True,
            "repository": repository,
            "checked": checked,
            "latest": state.get("latest"),
            "error": state.get("error") if repository else "updates.repository is not valid",
        }
