"""An add-on's zip: checked before anything is written, then unpacked into its folder.

A zip holds exactly one satellite.toml, anywhere in it; that file's folder is the Satellite,
unpacked with everything below it, and the rest of the zip is ignored, so a zip of a whole
repository whose Satellite sits in a subfolder installs as it is. Its manifest says
`type = "native"` or `"link"`; its name gives the folder (folder_for). Nothing it holds is ever
written outside that folder: an entry with an absolute path, a drive, a `..` part, a name the
file system reserves, or a link is refused, as is an encrypted or oversized zip.

Unpacking goes to a staging folder first and only then takes the installed folder's place, so
a failure leaves the installed add-on as it was. See docs/project/addons-design.md, "Second
step", and docs/satellites/README.md, "Add-ons".
"""

from dataclasses import dataclass
from pathlib import Path
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import tomllib
import zipfile
import zlib

# the file that marks a folder as unpacked from a zip, naming that zip and its SHA-256
MARKER = ".starcore-package"
MAX_ENTRIES = 10_000
MAX_UNPACKED = 500 * 1024 * 1024
# the largest zip the API receives (StarCore.receive_package)
MAX_UPLOAD = 200 * 1024 * 1024
MANIFEST = "satellite.toml"
# a satellite.toml is a few lines: one larger is not read into memory
MAX_MANIFEST = 1024 * 1024
TYPES = ("native", "link")
REQUIRED_KEYS = ("name", "version", "author", "description")
# names Windows keeps for devices, with or without an extension: a file so named would not
# be a file at all (the superscript digits and the console's two names included)
RESERVED = {"con", "prn", "aux", "nul", "conin$", "conout$",
            *(f"{port}{digit}" for port in ("com", "lpt") for digit in "123456789\u00b9\u00b2\u00b3")}
_MB = 1024 * 1024
_CHUNK = 64 * 1024
# what reading a damaged zip can raise, beyond OSError
_ZIP_ERRORS = (zipfile.BadZipFile, zlib.error, NotImplementedError, RuntimeError, EOFError, ValueError)


class PackageError(Exception):
    """A zip StarCore will not install; its message is the sentence shown to the owner."""


class PackageConflict(PackageError):
    """A zip whose name or folder is already taken (by an official Satellite, another
    add-on, or a folder not installed from a zip)."""


@dataclass(frozen=True)
class PackageInfo:
    name: str
    version: str
    type: str
    # the add-on's folder in addons/<type>/, from its name
    folder: str
    # the prefix inside the zip of the Satellite's own folder: "" or e.g. "repo-main/satellite/"
    root: str


def folder_for(name: str) -> str:
    """The folder (and Python package) an add-on named `name` is unpacked into: lower case,
    every run of other characters than letters, digits and underscores made one `_`."""
    folder = re.sub(r"[^a-z0-9_]+", "_", name.lower()).strip("_")
    if not folder or folder[0].isdigit():
        folder = f"addon_{folder}".rstrip("_")
    return folder


def _reason(error: BaseException) -> str:
    """What went wrong, without the paths an OSError names: they are the server's own, and a
    refusal reaches the client."""
    if isinstance(error, OSError):
        return error.strerror or type(error).__name__
    return str(error)


def _reserved(relative: str) -> bool:
    """Whether a path inside the Satellite's folder names a Windows device. Checked only there:
    what the zip holds outside that folder is never written."""
    return any(part.split(".")[0].lower() in RESERVED for part in relative.split("/") if part)


def _entry_name(entry: zipfile.ZipInfo) -> str:
    """The entry's name, checked: one that could land outside the add-on's folder, or that the
    file system would not take as a plain file, raises PackageError."""
    name = entry.filename.replace("\\", "/")
    parts = [part for part in name.split("/") if part not in ("", ".")]
    unsafe = (name.startswith("/") or ":" in name or not parts
              or any(part == ".." or part.endswith((".", " ")) for part in parts))
    if unsafe:
        raise PackageError(f"the zip holds an unsafe path ('{entry.filename}')")
    if stat.S_ISLNK(entry.external_attr >> 16):
        raise PackageError(f"the zip holds a link ('{entry.filename}'), which StarCore does not unpack")
    if entry.flag_bits & 0x1:
        raise PackageError("the zip is encrypted, which StarCore cannot unpack")
    return "/".join(parts) + ("/" if entry.is_dir() else "")


def _open(zip_path: Path) -> zipfile.ZipFile:
    try:
        return zipfile.ZipFile(zip_path)
    except (OSError, *_ZIP_ERRORS) as error:
        raise PackageError(f"this is not a zip file StarCore can read ({_reason(error)})") from error


def inspect(zip_path: Path) -> PackageInfo:
    """What the zip at `zip_path` would install; raises PackageError for anything StarCore
    refuses. Reads the entries' names and the manifest only, never unpacks."""
    with _open(zip_path) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_ENTRIES:
            raise PackageError(f"the zip holds more than {MAX_ENTRIES} entries")
        if sum(entry.file_size for entry in entries) > MAX_UNPACKED:
            raise PackageError(f"the zip would take more than {MAX_UNPACKED // _MB} MB once unpacked")
        names = [_entry_name(entry) for entry in entries]
        # two entries that differ only by case (or not at all) are one file on Windows: the one
        # checked here would not be the one installed
        seen = {}
        for name in names:
            if name.endswith("/"):
                continue
            if name.lower() in seen:
                raise PackageError(f"the zip holds '{seen[name.lower()]}' and '{name}', which differ only by "
                                   f"case: one file on Windows")
            seen[name.lower()] = name
        manifests = [(name, entry) for entry, name in zip(entries, names) if name.rsplit("/", 1)[-1] == MANIFEST]
        if not manifests:
            raise PackageError(f"the zip holds no {MANIFEST}")
        if len(manifests) > 1:
            found = ", ".join(f"'{name}'" for name, _ in manifests)
            raise PackageError(f"the zip holds more than one {MANIFEST} ({found}): it must hold one Satellite")
        name, entry = manifests[0]
        root = name[:-len(MANIFEST)]
        for other in names:
            if not other.startswith(root):
                continue
            relative = other[len(root):]
            if _reserved(relative):
                raise PackageError(f"the zip holds an unsafe path ('{other}'): a name Windows keeps for a device")
            if relative.split("/")[0].lower() == MARKER:
                raise PackageError(f"the zip holds {MARKER}, which StarCore writes itself")
        if entry.file_size > MAX_MANIFEST:
            raise PackageError(f"its {MANIFEST} is larger than {MAX_MANIFEST // 1024} KB")
        try:
            with archive.open(entry) as file:
                text = file.read(MAX_MANIFEST + 1)
            if len(text) > MAX_MANIFEST:
                raise PackageError(f"its {MANIFEST} is larger than {MAX_MANIFEST // 1024} KB")
            data = tomllib.loads(text.decode("utf-8"))
        except (UnicodeDecodeError, tomllib.TOMLDecodeError, *_ZIP_ERRORS) as error:
            raise PackageError(f"its {MANIFEST} cannot be read ({_reason(error)})") from error

    for key in REQUIRED_KEYS:
        if not isinstance(data.get(key), str) or not data[key].strip():
            raise PackageError(f"its {MANIFEST} is missing '{key}'")
    if data.get("type") not in TYPES:
        raise PackageError(f'its {MANIFEST} must say type = "native" or type = "link"')
    return PackageInfo(name=data["name"], version=data["version"], type=data["type"],
                       folder=folder_for(data["name"]), root=root)


def is_link(path: Path) -> bool:
    """A symbolic link or, on Windows, a junction: never removed through, never replaced."""
    return path.is_symlink() or bool(getattr(os.path, "isjunction", lambda _: False)(path))


def is_packaged(folder: Path) -> bool:
    """Whether `folder` was unpacked from a zip: a real folder (not a link) holding the marker."""
    return folder.is_dir() and not is_link(folder) and (folder / MARKER).is_file()


def digest(zip_path: Path) -> str:
    """The zip's SHA-256, as the marker of the folder unpacked from it records it."""
    with open(zip_path, "rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def installed_digest(folder: Path):
    """The SHA-256 of the zip `folder` was unpacked from, or None when it was not."""
    if not is_packaged(folder):
        return None
    try:
        recorded = json.loads((folder / MARKER).read_text(encoding="utf-8")).get("sha256")
    except (OSError, ValueError, AttributeError):
        return None
    return recorded if isinstance(recorded, str) else None


def clear_staging(staging: Path):
    """Empties the staging folder of what an unpack or an upload cut short left there (a start
    runs this before anything is staged). A link found there is removed itself, never what it
    points to."""
    if not staging.is_dir() or is_link(staging):
        return
    for item in staging.iterdir():
        try:
            if is_link(item):
                try:
                    os.unlink(item)
                except OSError:
                    os.rmdir(item)  # a junction, or a link to a folder on Windows
            elif item.is_dir():
                shutil.rmtree(item, ignore_errors=True)
            else:
                item.unlink()
        except OSError as error:
            print(f"[WARNING]: {item.name} in the add-ons' staging folder could not be removed "
                  f"({_reason(error)}).")


def _extract(zip_path: Path, info: PackageInfo, into: Path):
    """Every entry under the Satellite's folder into `into`, counting the bytes really written
    (a zip's declared sizes can lie). Its config.toml is not unpacked: an add-on's settings
    live in its data folder."""
    written = 0
    with _open(zip_path) as archive:
        for entry in archive.infolist():
            name = _entry_name(entry)
            if entry.is_dir() or not name.startswith(info.root):
                continue
            relative = name[len(info.root):]
            if relative.lower() in ("config.toml", MARKER):
                continue
            destination = into.joinpath(*relative.split("/"))
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, open(destination, "wb") as sink:
                while chunk := source.read(_CHUNK):
                    written += len(chunk)
                    if written > MAX_UNPACKED:
                        raise PackageError(f"the zip would take more than {MAX_UNPACKED // _MB} MB once unpacked")
                    sink.write(chunk)
    (into / MARKER).write_text(json.dumps({"package": f"{info.folder}.zip", "sha256": digest(zip_path)}),
                               encoding="utf-8")


def unpack(zip_path: Path, info: PackageInfo, target: Path, staging: Path) -> None:
    """Unpacks the Satellite in `zip_path` (as `inspect` read it) to `target`, replacing what
    is there. The new folder is made in `staging` first; the old one is set aside, the new one
    takes its place, then the old one is removed. On any failure `target` is left as it was and
    PackageError is raised. `target` must not be a link: the caller refuses that first."""
    if is_link(target):
        raise PackageError(f"{target} is a link, not an installed add-on: StarCore leaves it alone")
    token = secrets.token_hex(4)
    fresh = staging / f"{info.folder}-{token}"
    aside = staging / f"{info.folder}-{token}-old"
    try:
        staging.mkdir(parents=True, exist_ok=True)
        fresh.mkdir()
        _extract(zip_path, info, fresh)
    except PackageError:
        shutil.rmtree(fresh, ignore_errors=True)
        raise
    except (OSError, *_ZIP_ERRORS) as error:
        shutil.rmtree(fresh, ignore_errors=True)
        raise PackageError(f"the zip could not be unpacked ({_reason(error)})") from error

    moved_aside = False
    try:
        if target.exists():
            os.replace(target, aside)
            moved_aside = True
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(fresh, target)
    except OSError as error:
        put_back = not moved_aside
        if moved_aside and not target.exists():
            try:
                os.replace(aside, target)
                put_back = True
            except OSError:
                pass
        shutil.rmtree(fresh, ignore_errors=True)
        if not put_back:
            raise PackageError(f"the installed add-on could not be replaced ({_reason(error)}), and could not "
                               f"be put back: it was set aside as {aside.name} in the add-ons' staging folder; "
                               f"the zip stays waiting for the next start") from error
        raise PackageError(f"the installed add-on could not be replaced ({_reason(error)}); it is left as it "
                           f"was") from error
    if moved_aside:
        shutil.rmtree(aside, ignore_errors=True)
