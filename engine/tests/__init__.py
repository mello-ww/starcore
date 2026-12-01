"""The Engine and Satellite tests. The update check (starcore/updates.py) is a real outgoing
request, so no test run may make it.

Nor may a test run read or write this machine's own data dir (runtime_paths.data_dir()): the
add-ons installed there would be discovered by every test engine. Every run gets a
disposable one, removed at exit, even when the shell already sets STARCORE_DATA_DIR (that one
may be a real data dir)."""

import atexit
import os
import shutil
import tempfile

os.environ.setdefault("STARCORE_UPDATE_CHECK", "0")

_data_dir = tempfile.mkdtemp(prefix="starcore-tests-data-")
os.environ["STARCORE_DATA_DIR"] = _data_dir
atexit.register(shutil.rmtree, _data_dir, ignore_errors=True)
