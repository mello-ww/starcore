"""The Engine and Satellite tests. The update check (starcore/updates.py) is a real outgoing
request, so no test run may make it."""

import os

os.environ.setdefault("STARCORE_UPDATE_CHECK", "0")
