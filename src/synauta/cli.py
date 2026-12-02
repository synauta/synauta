# SPDX-License-Identifier: Apache-2.0
"""Create and validate configuration without launching agents."""
import argparse
import json
import re
import sys
from pathlib import Path

from . import __version__, create_config, validate_config


def _reject_constant(value):
    raise ValueError(f"invalid JSON constant: {value}")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="synauta", description="Initialize and validate AI agent collaboration projects.")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)
    init = sub.add_parser("init", help="Create synauta.json without replacing an existing file")
    init.add_argument("directory", nargs="?", default=".")
    init.add_argument("--name", help="Project identifier; defaults to a slug of the directory name")
    init.add_argument("--goal", default="", help="Shared goal for the project")
    check = sub.add_parser("validate", help="Check a synauta.json file")
    check.add_argument("file", nargs="?", default="synauta.json")
    check.add_argument("--json", action="store_true", help="Print a machine-readable validation result")
    args = parser.parse_args(argv)
    try:
        if args.command == "init":
            directory = Path(args.directory).resolve()
            slug = re.sub(r"[^a-z0-9_-]+", "-", directory.name.lower()).strip("-_")[:64] or "synauta-project"
            config = create_config(args.name if args.name is not None else slug, args.goal)
            directory.mkdir(parents=True, exist_ok=True)
            path = directory / "synauta.json"
            with path.open("x", encoding="utf-8", newline="\n") as output:
                output.write(json.dumps(config, indent=2, ensure_ascii=False) + "\n")
            print(f"Created {path}")
            return 0
        path = Path(args.file)
        config = json.loads(path.read_text(encoding="utf-8"), parse_constant=_reject_constant)
        errors = validate_config(config)
        if args.json:
            print(json.dumps({"valid": not errors, "errors": errors}, ensure_ascii=False))
        elif errors:
            print("\n".join(f"- {error}" for error in errors), file=sys.stderr)
        else:
            print(f"Valid: {path}")
        return 1 if errors else 0
    except (OSError, UnicodeError, ValueError) as error:
        if args.command == "validate" and args.json:
            print(json.dumps({"valid": False, "errors": [str(error)]}, ensure_ascii=False))
        else:
            print(f"synauta: {error}", file=sys.stderr)
        return 2
