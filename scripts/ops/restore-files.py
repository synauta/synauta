# SPDX-License-Identifier: AGPL-3.0-only
# Licensing updated; previously distributed under Apache-2.0. See NOTICE.
"""Restore the flat local object store; reject links, nested paths and oversized input."""
import os
import re
import sys
import tarfile
from pathlib import Path

OBJECT = re.compile(r"(?:\./)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\.part)?$")

def members(archive):
    total = 0
    entries = []
    names = set()
    for entry in archive:
        if entry.name in (".", "./") and entry.isdir():
            continue
        if not entry.isfile() or not OBJECT.fullmatch(entry.name) or entry.name.removeprefix("./") in names:
            raise ValueError("Invalid attachment archive entry")
        if entry.size < 0 or entry.size > 20 * 1024 * 1024:
            raise ValueError("Oversized attachment archive entry")
        names.add(entry.name.removeprefix("./"))
        total += entry.size
        if total > 1100 * 1024 * 1024 or len(names) > 8192:
            raise ValueError("Attachment archive exceeds local storage allowance")
        entries.append(entry)
    return entries

def restore(source, destination=None):
    with tarfile.open(source, "r:gz") as archive:
        entries = members(archive)
        if destination is None:
            return
        root = Path(destination)
        if root.is_symlink() or not root.is_dir() or any(root.iterdir()):
            raise ValueError("Restore requires an empty attachment directory")
        for entry in entries:
            path = root / entry.name.removeprefix("./")
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as output, archive.extractfile(entry) as content:
                while chunk := content.read(65536):
                    output.write(chunk)

if __name__ == "__main__":
    try:
        if len(sys.argv) not in (2, 3):
            raise ValueError("Usage: restore-files.py ARCHIVE [EMPTY_DIRECTORY]")
        restore(*sys.argv[1:])
    except (ValueError, OSError, tarfile.TarError):
        print("Attachment archive validation or restore failed", file=sys.stderr)
        sys.exit(1)
