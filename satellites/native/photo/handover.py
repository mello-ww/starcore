"""media.gallery's server-side operations: handing an item's original over, letting an item go
for good once a verified copy lives elsewhere, and taking a file back in.

This is how a protected store (a media.vault provider) moves media into and out of the library
without importing it: it asks through the Engine (starcore.capabilities.call), which sets the
request's caller. A client's request never has one, so each operation here refuses clients.
take_in(), the way a file arrives, is shared with Photo's own upload route (api.py).
This module names no other Satellite and knows nothing of the store beyond the capability.
"""

from pathlib import Path
import errno
import hashlib
import os
import secrets
from urllib.parse import unquote

from starcore.api.response import error_response, file_response, json_response
from starcore.capabilities import refuse_clients

from .albums import albums
from .images import UnsupportedImage
from .library import ID_LENGTH, PhotoBusy, PhotoImportError, PhotoNotFound, library
from .private_media import policy

READ_SIZE = 1024 * 1024
HANDED_OVER = "private, no-store"
# where a file taken in is written aside, under the library's own storage, before it is added
INCOMING = "incoming"


def safe_filename(name) -> str:
    """Only ever used as metadata - the stored name comes from the content digest."""
    if not name:
        return "upload"
    cleaned = unquote(str(name)).replace("\\", "/").split("/")[-1]
    cleaned = "".join(character for character in cleaned if character.isprintable()).strip()
    return cleaned[:200] if cleaned and cleaned not in (".", "..") else "upload"


def _kind(photo: dict) -> str:
    return "video" if photo.get("media_type") == "video" else "image"


def original(request):
    """GET media/original/<id> -> the stored original of an item in the active library, as a
    file whose download name is the item's filename; 404 for anything else (the recycle bin
    included)."""
    refused = refuse_clients(request)
    if refused is not None:
        return refused
    if request.method != "GET":
        return error_response("only GET is supported here", status=405)
    if len(request.path) != 2 or not 0 < len(request.path[1]) <= 128:
        return error_response("name one item: media/original/<id>", status=404)
    photo_library = library(request.satellite)
    photo = photo_library.get(request.path[1])
    if photo is None:
        return error_response("no such photo in the library", status=404)
    path = photo_library.original_path(photo)
    return file_response(path, photo_library.content_type(photo), HANDED_OVER,
                         download_name=photo.get("filename") or path.name)


def release(request):
    """POST media/release {id, sha256} -> {released: id}: the item leaves the library for good,
    without going through the recycle bin (which would leave a second, visible copy), and out
    of every album, because a verified copy now lives elsewhere. Checked under the library's
    own lock: an item binned, erased or moved meanwhile, or whose stored original no longer has
    this digest, is refused (409) and left as it is. So is a video with a lighter version that
    can't be deleted right now: none of its copies may stay behind."""
    refused = refuse_clients(request)
    if refused is not None:
        return refused
    if request.method != "POST":
        return error_response("only POST is supported here", status=405)
    body = request.body if isinstance(request.body, dict) else {}
    photo_id, expected = body.get("id"), body.get("sha256")
    if not isinstance(photo_id, str) or not isinstance(expected, str) or not 0 < len(photo_id) <= 128:
        return error_response("'id' and 'sha256' are required", status=400)

    photo_library = library(request.satellite)
    photo = photo_library.get(photo_id)
    if photo is None:
        return error_response("it is no longer in the library", status=409)
    if _digest(photo_library.original_path(photo)) != expected:
        return error_response("the stored original does not match, so it was left in the library", status=409)
    try:
        photo_library.remove_moved(photo_id)
    except PhotoNotFound:
        return error_response("it is no longer in the library", status=409)
    except PhotoBusy:
        return error_response("a lighter version of it is in use, so it was left in the library - try again", status=409)
    _forget_in_albums(request.satellite, photo_library)
    return json_response({"released": photo_id})


def _forget_in_albums(satellite, photo_library):
    """Drops items the library no longer holds from every album (Favorites included), so no
    album keeps pointing at media that left."""
    store = albums(satellite)
    known = photo_library.all_ids()
    for album in store.all():
        store.prune_missing(album["id"], known)


def adopt(request):
    """POST media/adopt?name=&modified= with the file as a raw body -> {id, kind, added}: takes
    the file in as an import would, through the same checks (media a protected store holds is
    refused), and brings it back from the recycle bin if the same item was there. `added` says
    whether this created the item (an item already in the library is left as it was).

    Written aside under the library's own storage first, and removed again whatever happens."""
    refused = refuse_clients(request)
    if refused is not None:
        return refused
    if request.method != "POST":
        return error_response("only POST is supported here", status=405)
    try:
        photo, state = take_in(library(request.satellite), request.raw, request.query.get("name"),
                               policy(request.engine), modified=request.query.get("modified"))
    except NotTakenIn as error:
        return error_response(str(error), status=error.status)

    if photo is None:
        # refused as a duplicate would be, with nothing in the library: a protected store holds it
        return error_response("this file is held elsewhere, so it was not taken in", status=409)
    return json_response({"id": photo["id"], "kind": _kind(photo), "added": state == ADDED})


# what take_in() did with a file
ADDED, RESTORED, PRESENT = "added", "restored", "present"


class NotTakenIn(Exception):
    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


def take_in(photo_library, raw, name, private, modified=None):
    """Takes a raw body into the library as an import would, through the same checks: written
    aside under the library's own storage first, and removed again whatever happens, so the
    library's copy is the only one left. -> (photo, state): the library's item for that content
    (None when a protected store holds it) and ADDED, RESTORED (the same item was in the recycle
    bin: brought back rather than leave the only copy there) or PRESENT. `name` is metadata only.
    Raises NotTakenIn with the status to answer."""
    if raw is None or getattr(raw, "length", 0) <= 0:
        raise NotTakenIn("expected the file as a raw body", 400)

    incoming = photo_library.root / INCOMING
    incoming.mkdir(parents=True, exist_ok=True)
    partial = incoming / f"{secrets.token_hex(8)}.part"
    try:
        full_digest = _receive(raw, partial)
        if full_digest is None:
            raise NotTakenIn("the file was cut short, so nothing was taken in", 400)
        _keep_modified(partial, modified)
        added = photo_library.add_file(partial, filename=safe_filename(name), private=private)
    except UnsupportedImage as error:
        raise NotTakenIn(str(error), 415) from None
    except PhotoImportError as error:
        raise NotTakenIn(str(error), 400) from None
    except OSError as error:
        raise NotTakenIn(f"the file could not be stored ({error.strerror or type(error).__name__})",
                         507 if error.errno == errno.ENOSPC else 500) from None
    finally:
        partial.unlink(missing_ok=True)

    if added is not None:
        return added, ADDED
    photo = photo_library.get_any(full_digest[:ID_LENGTH])
    if photo is not None and photo.get("trashed_at"):
        return photo_library.restore(photo["id"]), RESTORED
    return photo, PRESENT


def _receive(raw, partial: Path):
    """Writes the raw body to `partial`; its SHA-256, or None when it was cut short."""
    hasher = hashlib.sha256()
    remaining = raw.length
    with open(partial, "wb") as out:
        while remaining > 0:
            chunk = raw.read(min(READ_SIZE, remaining))
            if not chunk:
                return None
            remaining -= len(chunk)
            hasher.update(chunk)
            out.write(chunk)
        out.flush()
        os.fsync(out.fileno())
    return hasher.hexdigest()


def _keep_modified(path: Path, modified):
    """The file's modification time as the caller had it (seconds since the epoch), so an item
    taken back keeps the date it had."""
    try:
        seconds = float(modified)
    except (TypeError, ValueError):
        return
    if 0 < seconds < 1e11:
        os.utime(path, (seconds, seconds))


def digest(path: Path) -> str:
    return _digest(path)


def _digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(READ_SIZE), b""):
            hasher.update(chunk)
    return hasher.hexdigest()
