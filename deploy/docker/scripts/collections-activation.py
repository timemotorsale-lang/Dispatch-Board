#!/usr/bin/env python3
"""Manage a dedicated, non-secret Collections activation file outside the checkout."""
import os
from pathlib import Path
import stat
import sys
import tempfile

MODES = {"OFF", "REVIEW", "PILOT", "LIVE"}


def settings(mode):
    if mode not in MODES:
        raise ValueError("Invalid Collections mode.")
    return f"COLLECTIONS_MODULE={mode}\nCOLLECTIONS_SMS_SENDING=OFF\nCOLLECTIONS_EMAIL_SENDING=OFF\n"


def read(path):
    if path.parent.is_symlink() or path.is_symlink():
        raise ValueError("Collections configuration must not be a symlink.")
    if not path.exists():
        return "PRESERVE"
    if not path.is_file():
        raise ValueError("Collections configuration must be a regular file.")
    if os.name == "posix" and (stat.S_IMODE(path.parent.stat().st_mode) & 0o077 or stat.S_IMODE(path.stat().st_mode) & 0o077):
        raise ValueError("Managed Collections configuration must be private.")
    content = path.read_text(encoding="utf-8")
    for mode in MODES:
        if content == settings(mode):
            return mode
    raise ValueError("Invalid managed Collections configuration.")


def prepare(path, mode):
    settings(mode)
    read(path)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    if path.parent.is_symlink() or not path.parent.is_dir():
        raise ValueError("Collections configuration directory must be a real directory.")
    if os.name == "posix" and stat.S_IMODE(path.parent.stat().st_mode) & 0o077:
        raise ValueError("Collections configuration directory must be private.")
    # Verify atomic write capability before changing the running app.
    with tempfile.NamedTemporaryFile(dir=path.parent):
        pass


def candidate(path, mode):
    prepare(path, mode)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".collections-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(settings(mode))
            stream.flush()
            os.fsync(stream.fileno())
        return temporary
    except BaseException:
        os.unlink(temporary)
        raise


def write(path, mode):
    temporary = candidate(path, mode)
    try:
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    try:
        action, name, *args = sys.argv[1:]
        path = Path(name)
        if action == "read" and not args:
            print(read(path))
        elif action == "prepare" and len(args) == 1:
            prepare(path, args[0])
        elif action == "candidate" and len(args) == 1:
            print(candidate(path, args[0]))
        elif action == "write" and len(args) == 1:
            write(path, args[0])
        else:
            raise ValueError("Invalid Collections activation command.")
    except (OSError, UnicodeError, ValueError):
        # Never echo configuration, file contents or unrelated environment values.
        print("Collections activation configuration check failed.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
