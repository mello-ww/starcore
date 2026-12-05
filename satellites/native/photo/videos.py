"""Video inspection with the standard library, and optional thumbnail rendering.

Mirrors images.py's own approach and its "dependency-free by default" promise:
dimensions and duration are read straight from the container's own box/element
structure (no dependency for that), and rendering a poster-frame thumbnail is
the one thing that genuinely needs an external tool - ffmpeg, when it happens
to be on this machine's PATH - with the gallery falling back to no thumbnail
(just like images.py falls back to serving the original when Pillow isn't
installed) rather than failing the import.

Scope: MP4/MOV/M4V/3GP - the ISOBMFF family, which is what phone cameras
(Android and iPhone alike) actually record in. A phone almost never produces
WEBM/Matroska video, so that format isn't read here; a WEBM file simply isn't
recognized by probe() and is rejected the same way an unsupported image is.
"""

from datetime import datetime
from pathlib import Path
import os
import re
import shutil
import struct
import subprocess
import time

FORMATS = {
    ".mp4": "mp4",
    ".m4v": "mp4",
    ".mov": "mov",
    ".3gp": "3gp",
}

EXTENSIONS = {
    "mp4": ".mp4",
    "mov": ".mov",
    "3gp": ".3gp",
}

CONTENT_TYPES = {
    "mp4": "video/mp4",
    "mov": "video/quicktime",
    "3gp": "video/3gpp",
}

# raised whenever probe() starts measuring a video's size differently, so the library
# measures again, once, every video an older probe recorded (library.py's _load);
# 2 reads the track's rotation, so an upright phone video is portrait
SIZE_PROBE = 2

# how far into the clip to grab the poster frame - a fixed second in, capped to
# the clip's own length, so a very short video still gets a real frame instead
# of nothing (seeking past the end simply fails and thumbnail() reports that)
POSTER_OFFSET_SECONDS = 1.0

_ffmpeg = None

# an MP4 box counts time from 1904-01-01 UTC; a recording time before 1971 is a clock never set
_MP4_EPOCH = 2082844800
_EARLIEST = 365 * 86400


class UnsupportedVideo(Exception):
    pass


def probe(path) -> dict:
    """Returns format, width, height and duration (seconds, may be None), or
    raises UnsupportedVideo. Reads the ISOBMFF box tree directly - the same
    structure MP4, MOV, M4V and 3GP all share - looking only for the two boxes
    that carry what the library needs (moov/mvhd for duration, moov/trak/tkhd
    for the first video track's display size).

    Recognized by content, not by filename - the same way images.probe()
    sniffs JPEG/PNG/WEBP by magic bytes rather than trusting an extension.
    That matters here because an upload reaches add_file() under a
    generic temp filename (no extension at all); probe() still has to work
    from the bytes alone, exactly like it does for a photo upload.
    """
    with open(path, "rb") as file:
        major_brand = _isobmff_major_brand(file)
        if major_brand is None:
            raise UnsupportedVideo("not a recognizable MP4-family video")

        file.seek(0)
        moov = _find_box(file, b"moov")
        if moov is None:
            raise UnsupportedVideo("the video has no 'moov' box (it may still be recording, or is corrupt)")

    duration = _duration_seconds(moov)
    width, height = _track_size(moov)

    return {"format": _format_for_brand(major_brand), "width": width, "height": height, "duration": duration,
            "captured_at": _recorded_at(moov)}


def _format_for_brand(major_brand: bytes) -> str:
    if major_brand.startswith(b"qt"):
        return "mov"
    if major_brand.startswith(b"3g"):
        return "3gp"
    return "mp4"  # isom/mp41/mp42/M4V /avc1/... - everything else in this family


def duration_label(seconds) -> str:
    """A short mm:ss (or h:mm:ss) label - the one place this formatting is
    written, so the web panel and any future consumer agree on it."""
    if not isinstance(seconds, (int, float)) or seconds < 0:
        return ""

    total = round(seconds)
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def thumbnails_available() -> bool:
    return _load_ffmpeg() is not None


def thumbnail(source, destination, size: int, duration=None) -> bool:
    """Renders a downscaled poster frame with ffmpeg. Returns False when that
    is not possible (ffmpeg missing, or it could not read this file) - the
    caller then serves no thumbnail for this video, exactly as images.py does
    for an image it cannot render one for."""
    ffmpeg = _load_ffmpeg()
    if ffmpeg is None:
        return False

    offset = min(POSTER_OFFSET_SECONDS, duration / 2) if duration else 0

    try:
        result = subprocess.run(
            [
                ffmpeg, "-y", "-ss", f"{offset:.3f}", "-i", str(source),
                "-frames:v", "1", "-vf", f"scale='min({size},iw)':'min({size},ih)':force_original_aspect_ratio=decrease",
                "-q:v", "3",
                # forced explicitly: the destination is a ".part" staging file
                # (see thumbnail_path()), not something ending in .jpg, so
                # ffmpeg can't infer the output format from its name
                "-f", "mjpeg", str(destination),
            ],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"[WARNING]: video thumbnail for {source} could not be generated ({error}).")
        return False

    if result.returncode != 0 or not Path(destination).is_file():
        print(f"[WARNING]: video thumbnail for {source} could not be generated "
              f"({result.stderr.decode(errors='replace').strip()[-200:]}).")
        return False

    return True


def _load_ffmpeg():
    global _ffmpeg

    # only a found binary is remembered: one installed after startup is picked up
    if not _ffmpeg:
        _ffmpeg = shutil.which("ffmpeg") or False

    return _ffmpeg or None


# ---------- a lighter version ----------
#
# One version of a video (versions.py's PROFILES): the picture scaled down to the profile's
# short side and encoded again under a capped bit rate, the sound taken over as it is.

# what the sound is encoded to, only when an MP4 can't hold the original's as it is
VERSION_AUDIO_FALLBACK = ["-c:a", "aac", "-b:a", "192k"]
# x264's quality target by profile: the peak below is what keeps a busy scene within a
# connection's reach, this is what a quiet one is allowed to save
_VERSION_QUALITY = {"high": "23", "main": "24"}
# HDR (PQ or HLG) to SDR, for an FFmpeg built with zimg: without it the picture is converted
# plainly, and reads flatter than the original
_TONE_MAP = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
             "zscale=t=bt709:m=bt709:r=tv")
_HDR_TRANSFERS = (b"smpte2084", b"arib-std-b67")
# the sound every browser and phone plays from an MP4: only these are taken over as they are.
# A recent FFmpeg can also put uncompressed sound in an MP4, which most players then can't read.
_COPIED_AUDIO = (b"aac", b"mp3")
_AUDIO_STREAM = re.compile(rb"Stream #\d+:\d+[^\r\n]*?: Audio: (\w+)")

_tone_mapping = {}


def version_arguments(ffmpeg: str, source, destination, profile: dict, copy_audio: bool, tone_map: bool = False) -> list:
    """FFmpeg's arguments for one version: never a shell, only the two paths it is given.

    The scale reads the frame as it is shown (FFmpeg has already applied a rotation tag by
    then, and writes none), sets its short side to the profile's without ever enlarging it,
    and keeps both sides even, as 4:2:0 needs."""
    short = int(profile["short"])
    scale = (f"scale=w='if(lt(iw,ih),min({short},iw),-2)':h='if(lt(iw,ih),-2,min({short},ih))'"
             ":flags=bicubic,setsar=1")
    filters = f"{_TONE_MAP},{scale}" if tone_map else scale
    peak = int(profile["peak_kbps"])
    return [
        ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-protocol_whitelist", "file", "-i", f"file:{source}",
        # the first picture and the first sound (if any), nothing else of the file
        "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
        "-vf", filters,
        "-c:v", "libx264", "-profile:v", profile["h264"], "-preset", "veryfast",
        "-crf", _VERSION_QUALITY.get(profile["h264"], "23"),
        "-maxrate", f"{peak}k", "-bufsize", f"{peak * 2}k", "-pix_fmt", "yuv420p",
        *(["-c:a", "copy"] if copy_audio else VERSION_AUDIO_FALLBACK),
        # the index first, so a player starts on the first bytes it gets
        "-movflags", "+faststart",
        # forced: the destination is a ".part" staging file, with no extension to infer it from
        "-f", "mp4", f"file:{destination}",
    ]


def encode_version(source, destination, profile: dict, duration=None, started=None) -> bool:
    """Writes one version of `source` at `destination`. The sound is copied when it is one an
    MP4 is played with everywhere (_COPIED_AUDIO), and encoded otherwise, or when FFmpeg
    refuses the copy. `started` is given each FFmpeg process as it begins, so a caller can stop
    it; when it answers False, the process is stopped at once and no other is started.

    False, with nothing left at `destination`, when FFmpeg is missing, fails both times, is
    stopped, or takes too long."""
    ffmpeg = _load_ffmpeg()
    destination = Path(destination)
    if ffmpeg is None or not Path(source).is_file():
        return False

    description = _describe(ffmpeg, source, started)
    if description is None:
        return False
    tone_map = any(transfer in description for transfer in _HDR_TRANSFERS) and _can_tone_map(ffmpeg)
    sound = _AUDIO_STREAM.search(description)
    detail = ""
    for copy_audio in ((True, False) if sound is None or sound.group(1) in _COPIED_AUDIO else (False,)):
        arguments = version_arguments(ffmpeg, source, destination, profile, copy_audio, tone_map)
        state, detail = _run_quietly(arguments, _version_timeout(duration), started)
        if state == "done" and destination.is_file() and destination.stat().st_size > 0:
            return True
        destination.unlink(missing_ok=True)
        if state != "failed":
            # stopped by the caller, or far too long: a second run would only do the same
            break

    print(f"[WARNING]: a lighter version of {source} could not be made ({detail[-200:] or 'FFmpeg failed'}).")
    return False


def _version_timeout(duration) -> float:
    """Generous: the work runs at a lowered priority, possibly from a 4K original."""
    if isinstance(duration, (int, float)) and duration > 0:
        return max(900.0, duration * 30)
    return 3600.0


def _run_quietly(arguments: list, timeout: float, started=None) -> tuple:
    """Runs a process below the server's own priority: (how it ended, what it said on its error
    stream). How it ended is "done", "failed", "timeout", or "stopped" when `started`, which is
    given the process as it begins, answered False: it is then killed before it does anything."""
    options = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.PIPE}
    if os.name == "nt":
        options["creationflags"] = subprocess.BELOW_NORMAL_PRIORITY_CLASS
    else:
        nice = shutil.which("nice")
        if nice:
            arguments = [nice, "-n", "10", *arguments]
    try:
        process = subprocess.Popen(arguments, **options)
    except OSError as error:
        return "failed", str(error)
    try:
        if started is not None and started(process) is False:
            process.kill()
            process.communicate()
            return "stopped", ""
        _, errors = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        return "timeout", "it took too long"
    return ("done" if process.returncode == 0 else "failed"), errors.decode(errors="replace").strip()


def _describe(ffmpeg: str, source, started=None):
    """What FFmpeg says of the file's streams (it needs no ffprobe): read for the sound's
    codec and for an HDR picture. Empty when it can't be asked, None when `started` stopped it:
    this look holds the file open too, so a caller can stop it like an encode."""
    state, said = _run_quietly([ffmpeg, "-nostdin", "-hide_banner", "-protocol_whitelist", "file", "-i", f"file:{source}"],
                               60, started)
    if state == "stopped":
        return None
    # with no output named FFmpeg ends "badly", having said what was asked of it
    return said.encode() if state in ("done", "failed") else b""


def _can_tone_map(ffmpeg: str) -> bool:
    if ffmpeg not in _tone_mapping:
        try:
            answer = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-filters"], stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
            names = {line.split()[1] for line in answer.stdout.decode(errors="replace").splitlines() if len(line.split()) > 2}
        except (OSError, subprocess.TimeoutExpired):
            names = set()
        _tone_mapping[ffmpeg] = {"zscale", "tonemap"} <= names
    return _tone_mapping[ffmpeg]


# ---------- ISOBMFF box parsing ----------
#
# An ISOBMFF file (MP4/MOV/M4V/3GP) is a flat sequence of boxes, each an
# 8-byte header (a big-endian uint32 size, then a 4-character type) followed
# by that many bytes of payload - which, for a "container" box like moov or
# trak, is itself a sequence of boxes. Only the handful of boxes the library
# actually needs are descended into; everything else is skipped over by size
# without being interpreted.

_CONTAINER_BOXES = {b"moov", b"trak", b"mdia", b"minf", b"stbl"}


def _isobmff_major_brand(file):
    """The 4-byte major_brand from the leading 'ftyp' box (e.g. b'isom',
    b'qt  ', b'3gp4'), or a generic fallback brand for the small number of
    older QuickTime .mov files that skip 'ftyp' entirely and start straight
    with 'moov'/'free'/'wide'/'mdat' - or None when this isn't an ISOBMFF
    file at all."""
    header = file.read(16)
    if len(header) < 8:
        return None

    box_type = header[4:8]
    if box_type == b"ftyp" and len(header) == 16:
        return header[8:12]  # major_brand sits right after the box's own size+type header
    if box_type in (b"moov", b"free", b"mdat", b"wide"):
        return b"qt  "  # no ftyp brand to read - assume the QuickTime family

    return None


def _find_box(file, name: bytes, end=None):
    """The first top-level box of the given name, read fully into memory (a
    moov box is metadata only - at most a few hundred KB even for a long
    video, never the media data itself, which lives in a sibling 'mdat')."""
    if end is None:
        file.seek(0, 2)
        end = file.tell()
        file.seek(0)

    while file.tell() < end:
        box_start = file.tell()
        header = file.read(8)
        if len(header) < 8:
            return None

        size, box_type = struct.unpack(">I4s", header)
        if size == 1:  # 64-bit "largesize" extension
            large = file.read(8)
            if len(large) < 8:
                return None
            size = struct.unpack(">Q", large)[0]
            header_len = 16
        elif size == 0:  # box extends to end of file
            size = end - box_start
            header_len = 8
        else:
            header_len = 8

        if size < header_len or box_start + size > end:
            return None

        if box_type == name:
            file.seek(box_start + header_len)
            return file.read(size - header_len)

        file.seek(box_start + size)

    return None


def _iter_boxes(data: bytes):
    offset = 0
    while offset + 8 <= len(data):
        size, box_type = struct.unpack(">I4s", data[offset:offset + 8])
        header_len = 8
        if size == 1:
            if offset + 16 > len(data):
                return
            size = struct.unpack(">Q", data[offset + 8:offset + 16])[0]
            header_len = 16
        elif size == 0:
            size = len(data) - offset

        if size < header_len or offset + size > len(data):
            return

        yield box_type, data[offset + header_len:offset + size]
        offset += size


def _duration_seconds(moov: bytes):
    for box_type, payload in _iter_boxes(moov):
        if box_type != b"mvhd" or len(payload) < 4:
            continue

        version = payload[0]
        try:
            if version == 1:
                # creation_time/modification_time are 8 bytes each in v1
                timescale = struct.unpack(">I", payload[20:24])[0]
                duration = struct.unpack(">Q", payload[24:32])[0]
            else:
                timescale, duration = struct.unpack(">II", payload[12:20])
        except struct.error:
            return None

        return round(duration / timescale, 2) if timescale else None

    return None


def _recorded_at(moov: bytes):
    """When the clip was recorded, from mvhd's creation time (seconds since 1904, UTC), as the
    server's local time with no zone - the way an EXIF date and a phone's date are kept. None
    when the box has no time: zero (an editor, a camera with no clock), before 1971 or in the
    future (a clock that was never set)."""
    for box_type, payload in _iter_boxes(moov):
        if box_type != b"mvhd" or len(payload) < 4:
            continue
        try:
            if payload[0] == 1:
                created = struct.unpack(">Q", payload[4:12])[0]
            else:
                created = struct.unpack(">I", payload[4:8])[0]
        except struct.error:
            return None
        unix = created - _MP4_EPOCH
        if unix < _EARLIEST or unix > time.time() + 86400:
            return None
        return datetime.fromtimestamp(unix).isoformat(timespec="seconds")
    return None


def _track_size(moov: bytes):
    """The display width/height of the first video track. A 'tkhd' box always
    carries a size (even for an audio-only track, where it's 0x0), so this
    also has to peek at whether the track actually contains a video media
    handler ('vide') before trusting its size - otherwise an audio track
    listed before the video one could win by simply coming first."""
    for box_type, trak in _iter_boxes(moov):
        if box_type != b"trak":
            continue

        if not _is_video_track(trak):
            continue

        size = _tkhd_size(trak)
        if size is not None:
            return size

    return (None, None)


def _is_video_track(trak: bytes) -> bool:
    for box_type, payload in _iter_boxes(trak):
        if box_type == b"mdia":
            for inner_type, inner in _iter_boxes(payload):
                if inner_type == b"hdlr" and len(inner) >= 12 and inner[8:12] == b"vide":
                    return True
    return False


def _tkhd_size(trak: bytes):
    for box_type, payload in _iter_boxes(trak):
        if box_type != b"tkhd" or len(payload) < 4:
            continue

        version = payload[0]
        try:
            # width/height sit right after the fixed 9-value transform matrix,
            # whose own offset depends on whether the times/duration fields
            # above it are 32-bit (version 0) or 64-bit (version 1)
            offset = 88 if version == 1 else 76
            a, b, _, c, d = struct.unpack(">5i", payload[offset - 36:offset - 16])
            width_fixed, height_fixed = struct.unpack(">II", payload[offset:offset + 8])
        except struct.error:
            return None

        # 16.16 fixed-point, as ISOBMFF stores every "unity matrix" dimension
        width, height = (width_fixed >> 16) or None, (height_fixed >> 16) or None
        # a phone held upright stores a landscape frame with a quarter-turn matrix
        # (a = d = 0): it plays, and must be laid out, at the swapped size
        if abs(b) > abs(a) and abs(c) > abs(d):
            width, height = height, width
        return width, height

    return None
