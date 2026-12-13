"""Prints what an image records of the checkout it is built from, as JSON: {commit, build, date}.

    python build_info.py <git directory>

Run by the Dockerfile's build-info stage, which is given the checkout's .git and nothing else
of it, and whose only output kept in the image is this JSON (as /app/BUILD_INFO, read by
engine/starcore/build_info.py). The values are the ones the Engine reads from Git itself when
it runs from a checkout: the short commit, the number of commits leading to it, its date.

A build context without history (a source archive, a folder that is not a repository) prints
{} and the build goes on: the Engine then shows nothing rather than a guess.
"""

import json
import subprocess
import sys


def git(directory: str, *args: str):
    try:
        result = subprocess.run(["git", "--git-dir", directory, *args], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    answer = result.stdout.strip()
    return answer if result.returncode == 0 and answer else None


def read(directory: str) -> dict:
    commit = git(directory, "rev-parse", "--short=7", "HEAD")
    if not commit:
        return {}
    build = git(directory, "rev-list", "--count", "HEAD")
    return {
        "commit": commit,
        "build": int(build) if build and build.isdigit() else None,
        "date": git(directory, "log", "-1", "--format=%cI", "HEAD"),
    }


if __name__ == "__main__":
    print(json.dumps(read(sys.argv[1]) if len(sys.argv) > 1 else {}))
