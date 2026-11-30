"""A video's lighter versions: copies at a lower resolution and a capped bit rate, made in
advance so a video plays on a connection its original is too heavy for (UI contract 1.2,
change 21; docs/satellites/photo.md, "Video versions").

The rules are here, as pure functions of a library record: which versions a video gets, when
its original is light enough to stand in for one, and what fits under the disk limit.
"""

PROFILES = {
    "720p": {"short": 720, "video_kbps": 2500, "peak_kbps": 3000, "h264": "high"},
    "480p": {"short": 480, "video_kbps": 1000, "peak_kbps": 1200, "h264": "main"},
}
# the order they are offered and made in: the larger first
NAMES = ("720p", "480p")
# an original whose own bit rate is within this much of a version's is played in its place
LIGHT_FACTOR = 1.2
# the sound is the original's own, copied; this is only what it is assumed to weigh in an estimate
AUDIO_ESTIMATE_KBPS = 160


def short_side(photo: dict):
    """The smaller of the width and height it is shown at, or None without both."""
    width, height = photo.get("width"), photo.get("height")
    if not _positive(width) or not _positive(height):
        return None
    return min(width, height)


def names_for(photo: dict) -> list:
    """The versions this video gets: those smaller than it is, the larger first. None for an
    image, or a video whose size isn't known - a version is never an enlargement."""
    if photo.get("media_type") != "video":
        return []
    short = short_side(photo)
    if short is None:
        return []
    return [name for name in NAMES if PROFILES[name]["short"] < short]


def is_light(photo: dict, name: str) -> bool:
    """Whether the original already weighs about what this version would: it is then played
    in the version's place, and none is made. Unknown without a duration, so not light."""
    duration, size = photo.get("duration"), photo.get("size")
    if not _positive(duration) or not _positive(size):
        return False
    return size * 8 / duration <= LIGHT_FACTOR * PROFILES[name]["video_kbps"] * 1000


def estimate_bytes(photo: dict, name: str) -> int:
    """About what this version will weigh once made: nothing when the original stands in for
    it, and nothing that can be told without a duration."""
    duration = photo.get("duration")
    if not _positive(duration) or is_light(photo, name):
        return 0
    return int((PROFILES[name]["video_kbps"] + AUDIO_ESTIMATE_KBPS) * 1000 / 8 * duration)


def taken_key(photo: dict) -> str:
    return photo.get("captured_at") or photo.get("imported_at") or ""


def inside_limit(videos: list, actual: dict, limit_bytes: int) -> set:
    """The ids of the videos whose versions fit under the disk limit: the newest first, each
    counted at what its versions weigh (`actual`, by (id, name), for one already made, the
    estimate otherwise), until one doesn't fit. Every older one is then left out too, so what
    is kept is always the most recent stretch of the library and never changes with the order
    the versions happened to be made in."""
    kept, total = set(), 0
    for photo in sorted(videos, key=lambda photo: (taken_key(photo), photo["id"]), reverse=True):
        total += sum(actual.get((photo["id"], name), estimate_bytes(photo, name)) for name in names_for(photo))
        if total > limit_bytes:
            break
        kept.add(photo["id"])
    return kept


def _positive(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0
