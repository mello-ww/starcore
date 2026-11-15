"""os.replace() that rides out Windows briefly holding a file it just wrote.

Every atomic save in the Engine writes a temporary file next to the real one
and then swaps it in with os.replace(). On Windows that swap can fail with
PermissionError (WinError 5, "Access denied") for a moment right after the
temporary file is created: an antivirus scanner or the search indexer opens
the new file to inspect it, and a rename onto or from a file someone else has
open is refused. The hold is gone a few milliseconds later, so the swap is
simply tried again, a bounded number of times, before the last error is
raised as it would have been. Anywhere else os.replace() is called once, as
before - a PermissionError there is a real one.
"""

import os
import time

# about half a second in all: 10 tries, with 9 pauses of 50 ms between them
ATTEMPTS = 10
DELAY_SECONDS = 0.05

RETRY_ON_PERMISSION_ERROR = os.name == "nt"


def replace(source, target) -> None:
    """os.replace(source, target), retried on a transient Windows lock."""
    if not RETRY_ON_PERMISSION_ERROR:
        os.replace(source, target)
        return

    for attempt in range(1, ATTEMPTS + 1):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == ATTEMPTS:
                raise
            time.sleep(DELAY_SECONDS)
