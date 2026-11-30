"""Photo's only background work: making the lighter versions of its videos (versions.py)."""

from .library import library


def start(engine, satellite):
    library(satellite).versions.start()


def stop(engine, satellite):
    library(satellite).versions.stop()
