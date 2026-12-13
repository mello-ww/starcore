"""StarCore's version and build metadata, from one source of truth.

The release version is the repository's top-level VERSION file - the Android
app's build reads the very same file, so the two can never disagree about
which release they belong to. Everything else is read from Git, once, the
first time it's asked for:

- commit: the short SHA of the checked-out commit
- build:  the number of commits leading to it (monotonic along main, so a
          later build always has a larger number)
- date:   that commit's date (an Engine is run from a checkout, not built,
          so the commit date is its honest "build date")
- dirty:  whether tracked files differ from that commit

A container image holds neither Git nor the history: its build reads them from
the checkout it is built from and leaves commit, build and date in a BUILD_INFO
file beside VERSION (deploy/docker/build_info.py), read here when Git answers
nothing. A checkout's own history always wins over such a file.

A field neither can provide (no Git on PATH, a source archive without history)
is None - never guessed, so a bug report can't carry a made-up hash. Nothing
here names a path, host, user or setting, so it is safe to show any signed-in
user and to paste into a public bug report.
"""

from pathlib import Path
import functools
import json
import os
import re
import subprocess

REPO_ROOT = Path(__file__).resolve().parents[2]
VERSION_FILE = REPO_ROOT / "VERSION"
# what an image's build recorded of the checkout it was built from: {commit, build, date}
BUILD_FILE = REPO_ROOT / "BUILD_INFO"
_COMMIT = re.compile(r"^[0-9a-f]{7,40}$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})?$")

# semver with an optional pre-release: 0.1.0, 0.1.0-alpha.1, 1.2.0-rc.2
_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)(?:\.(\d+))?)?$")


def read_version(path: Path = VERSION_FILE) -> str:
    """The release version from VERSION, validated - a malformed file is a
    packaging mistake worth failing loudly on, not something to display."""
    text = path.read_text(encoding="utf-8").strip()
    if not _VERSION.match(text):
        raise ValueError(f"{path} does not hold a version like 0.1.0 or 0.1.0-alpha.1: {text!r}")
    return text


def channel_of(version: str) -> str:
    """"alpha", "beta", "rc"... from the pre-release label, else "stable"."""
    match = _VERSION.match(version)
    label = match.group(4) if match else None
    return label.lower() if label else "stable"


def _git(*args: str):
    try:
        result = subprocess.run(
            ["git", "-C", str(REPO_ROOT), *args],
            capture_output=True, text=True, timeout=5,
            # read-only: never take index.lock just to refresh stat info
            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def _recorded() -> dict:
    """What the image's build left in BUILD_INFO, field by field: a commit that is one, a
    count that is one, a date that is one. Anything else is nothing, as with Git."""
    try:
        recorded = json.loads(BUILD_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    commit = recorded.get("commit") if isinstance(recorded, dict) else None
    if not isinstance(commit, str) or not _COMMIT.match(commit):
        return {}
    build, date = recorded.get("build"), recorded.get("date")
    return {
        "commit": commit,
        "build": build if isinstance(build, int) and not isinstance(build, bool) and build > 0 else None,
        "date": date if isinstance(date, str) and _DATE.match(date) else None,
    }


@functools.lru_cache(maxsize=1)
def info() -> dict:
    version = read_version()
    commit = _git("rev-parse", "--short=7", "HEAD")
    if not commit:
        recorded = _recorded()
        return {
            "version": version,
            "channel": channel_of(version),
            "build": recorded.get("build"),
            "commit": recorded.get("commit"),
            # an image is built from a checkout it no longer sees: it can't say
            "dirty": None,
            "date": recorded.get("date"),
        }
    build = _git("rev-list", "--count", "HEAD") if commit else None
    date = _git("log", "-1", "--format=%cI", "HEAD") if commit else None
    status = _git("status", "--porcelain", "--untracked-files=no") if commit else None
    return {
        "version": version,
        "channel": channel_of(version),
        "build": int(build) if build and build.isdigit() else None,
        "commit": commit or None,
        "dirty": bool(status) if status is not None else None,
        "date": date or None,
    }


def describe(build: dict = None) -> str:
    """One line for the startup log: 'StarCore 0.1.0-alpha.1 (alpha, build 66, fdfa361)'."""
    build = build or info()
    details = [build["channel"]]
    if build["build"] is not None:
        details.append(f"build {build['build']}")
    if build["commit"]:
        details.append(build["commit"] + ("+changes" if build["dirty"] else ""))
    return f"StarCore {build['version']} ({', '.join(details)})"
