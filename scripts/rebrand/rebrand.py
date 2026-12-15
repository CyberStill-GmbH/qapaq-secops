#!/usr/bin/env python3
"""Deterministic and idempotent B89 -> QAPAQ rebrand of the whole repository.

    python scripts/rebrand/rebrand.py            # rename paths (git index) and rewrite contents
    python scripts/rebrand/rebrand.py --dry-run  # only report what would change
    python scripts/rebrand/rebrand.py --check    # exit 1 if unapproved B89 references remain
    python scripts/rebrand/rebrand.py --finish   # regenerate artifacts and format what changed
                                                 # (needs `pnpm install` and PyYAML)

The rules live in mapping.py. Files are handled as bytes: line endings, encoding and a missing
final newline are kept. Renames keep the file mode and are staged, as `git mv` does; content
edits are left in the working tree. A second run changes nothing.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import mapping  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LEFTOVER = re.compile(rb"b89|bunny", re.I)
MASK = re.compile(rb"\x00(\d+)\x00")


def git(*args: str, stdin: bytes | None = None) -> bytes:
    done = subprocess.run(["git", "-C", str(ROOT), *args], input=stdin, capture_output=True)
    if done.returncode != 0:
        raise SystemExit(f"git {args[0]} failed: {done.stderr.decode('utf-8', 'replace').strip()}")
    return done.stdout


def compiled(pattern: str) -> re.Pattern[bytes]:
    return re.compile(pattern.encode("utf-8"))


EXCLUDE = [re.compile(p) for p in mapping.EXCLUDE_PATHS]
PROTECTED = [compiled(p) for p in mapping.PROTECTED]
FILE_RULES = [
    (re.compile(p), [(a.encode("utf-8"), b.encode("utf-8")) for a, b in pairs])
    for p, pairs in mapping.FILE_RULES
]
RULES = [(compiled(p), r.encode("utf-8")) for p, r, _ in mapping.RULES]
DROP = [re.compile(p) for p in mapping.DROP]
RESTORE = [re.compile(p) for p in mapping.RESTORE]
ALLOW_CONTENT = [(re.compile(p), compiled(line), why) for p, line, why in mapping.ALLOW_CONTENT]
ALLOW_PATHS = [(re.compile(p), why) for p, why in mapping.ALLOW_PATHS]


def mask(data: bytes) -> tuple[bytes, list[bytes]]:
    """Replaces the protected spans that hold a match with placeholders."""
    kept: list[bytes] = []

    def hide(found: re.Match[bytes]) -> bytes:
        if not LEFTOVER.search(found.group(0)):
            return found.group(0)
        kept.append(found.group(0))
        return b"\x00%d\x00" % (len(kept) - 1)

    for pattern in PROTECTED:
        data = pattern.sub(hide, data)
    return data, kept


def rewrite(data: bytes, path: str) -> bytes:
    for pattern, pairs in FILE_RULES:
        if pattern.search(path):
            for old, new in pairs:
                data = data.replace(old, new)
    if not LEFTOVER.search(data):
        return data
    data, kept = mask(data)
    for pattern, replacement in RULES:
        data = pattern.sub(replacement, data)
    return MASK.sub(lambda m: kept[int(m.group(1))], data)


def rename(path: str) -> str:
    data = path.encode("utf-8")
    for pattern, replacement in RULES:
        data = pattern.sub(replacement, data)
    return data.decode("utf-8")


def excluded(path: str) -> bool:
    return any(p.search(path) for p in EXCLUDE)


def tracked() -> dict[str, tuple[str, str]]:
    """path -> (mode, blob) of the index, without symlinks or submodules."""
    files = {}
    for entry in git("ls-files", "-s", "-z").split(b"\0"):
        if not entry:
            continue
        meta, _, name = entry.partition(b"\t")
        mode, blob, stage = meta.decode().split()
        if stage != "0":
            raise SystemExit(f"Unmerged path, resolve it first: {name.decode()}")
        if mode.startswith("100"):
            files[name.decode("utf-8")] = (mode, blob)
    return files


def is_binary(data: bytes) -> bool:
    return b"\0" in data[:8000]


def evidence_files() -> dict[str, str]:
    """path -> blob of the files that must be identical to the evidence commit."""
    listing = subprocess.run(
        ["git", "-C", str(ROOT), "ls-tree", "-r", "-z", mapping.EVIDENCE], capture_output=True
    )
    if listing.returncode != 0:
        raise SystemExit(f"Commit {mapping.EVIDENCE} is not available: fetch the full history.")
    result = {}
    for entry in listing.stdout.split(b"\0"):
        if entry:
            meta, _, name = entry.partition(b"\t")
            path = name.decode("utf-8")
            if any(p.search(path) for p in RESTORE):
                result[path] = meta.decode().split()[2]
    return result


def same_content(a: bytes, b: bytes) -> bool:
    return a.replace(b"\r\n", b"\n") == b.replace(b"\r\n", b"\n")


def plan_renames(files: dict[str, tuple[str, str]], keep_existing: bool):
    moves, drops, problems, sources = [], [], [], {}
    for path in files:
        new = path if excluded(path) else rename(path)
        if any(p.search(new) for p in DROP):
            drops.append((path, "removed, B89 art"))
            continue
        if new == path:
            continue
        if new in sources:
            problems.append(f"{path} and {sources[new]} -> {new}")
        elif new not in files:
            sources[new] = path
            moves.append((path, new))
        else:
            source = rewrite((ROOT / path).read_bytes(), new)
            if keep_existing or same_content(source, (ROOT / new).read_bytes()):
                drops.append((path, f"{new} already exists"))
            else:
                problems.append(f"{path} -> {new} already exists with other content")
    return moves, drops, problems


def apply_renames(files, moves, drops) -> None:
    index = b""
    for old, new in moves:
        mode, blob = files[old]
        target = ROOT / new
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(ROOT / old, target)
        index += f"0 {'0' * 40}\t{old}\0".encode() + f"{mode} {blob} 0\t{new}\0".encode()
    for old, _ in drops:
        (ROOT / old).unlink()
        index += f"0 {'0' * 40}\t{old}\0".encode()
    if index:
        git("update-index", "-z", "--index-info", stdin=index)
    for parent in sorted({(ROOT / old).parent for old, _ in moves + drops}, reverse=True):
        while parent != ROOT:
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent


def run(dry_run: bool, keep_existing: bool) -> int:
    files = tracked()
    missing = [p for p in files if not (ROOT / p).is_file()]
    if missing:
        raise SystemExit(f"{len(missing)} tracked files are missing, e.g. {missing[0]}")
    evidence = evidence_files()
    moves, drops, problems = plan_renames(files, keep_existing)
    if problems:
        print("Path collisions:", *problems, sep="\n  ", file=sys.stderr)
        print("Resolve them, or use --keep-existing to keep the QAPAQ file.", file=sys.stderr)
        return 2
    for old, why in drops:
        print(f"dropped {old}: {why}")
    if not dry_run:
        apply_renames(files, moves, drops)
    moved, dropped = dict(moves), dict(drops)
    edited = restored = 0
    present = set()
    for path in files:
        if path in dropped or excluded(path):
            continue
        new = moved.get(path, path)
        present.add(new)
        on_disk = ROOT / (path if dry_run else new)
        data = on_disk.read_bytes()
        if new in evidence:
            wanted = git("cat-file", "blob", evidence[new])
            if not same_content(wanted, data):
                restored += 1
                if not dry_run:
                    on_disk.write_bytes(wanted)
            continue
        if is_binary(data):
            continue
        result = rewrite(data, new)
        if result != data:
            edited += 1
            if not dry_run:
                on_disk.write_bytes(result)
    for path in sorted(set(evidence) - present):
        restored += 1
        print(f"added {path} from {mapping.EVIDENCE[:8]}")
        if not dry_run:
            target = ROOT / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(git("cat-file", "blob", evidence[path]))
            git("add", "--", path)
    verb = "would be" if dry_run else "were"
    print(f"{len(moves)} paths renamed, {len(drops)} dropped, {edited} files edited and "
          f"{restored} restored from {mapping.EVIDENCE[:8]} {verb} processed.")
    return 0


def check() -> int:
    failures, accepted, used = [], 0, set()
    evidence = evidence_files()
    files = tracked()
    for path in files:
        if excluded(path):
            continue
        if LEFTOVER.search(path.encode("utf-8")):
            rule = next((p for p, _ in ALLOW_PATHS if p.search(path)), None)
            if rule is None:
                failures.append(f"{path}: old name in the path")
            used.add(rule)
        if any(p.search(path) for p in DROP):
            failures.append(f"{path}: B89 art")
        data = (ROOT / path).read_bytes()
        if path in evidence:
            if not same_content(git("cat-file", "blob", evidence[path]), data):
                failures.append(f"{path}: differs from {mapping.EVIDENCE[:8]}")
            continue
        if is_binary(data):
            continue
        if not LEFTOVER.search(data):
            continue
        for number, line in enumerate(mask(data)[0].split(b"\n"), 1):
            if not LEFTOVER.search(line):
                continue
            rule = next((c for p, c, _ in ALLOW_CONTENT if p.search(path) and c.search(line)), None)
            if rule is None:
                text = line.strip()[:140].decode("utf-8", "replace")
                failures.append(f"{path}:{number}: {text}")
            else:
                accepted += 1
                used.add(rule)
    for path in sorted(set(evidence) - set(files)):
        failures.append(f"{path}: missing, it exists in {mapping.EVIDENCE[:8]}")
    for pattern, line, _ in ALLOW_CONTENT:
        if line not in used:
            print(f"note: allowlist entry without matches: {pattern.pattern}", file=sys.stderr)
    for failure in failures:
        print(failure)
    print(f"{len(failures)} unapproved B89 references, {accepted} allowed.")
    return 1 if failures else 0


def finish(base: str) -> int:
    """Regenerates derived files and formats the ones that were formatted before the rebrand."""
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    for command in mapping.REGENERATE:
        print("$", " ".join(command), flush=True)
        program = sys.executable if command[0] == "python" else command[0]
        if subprocess.run([program, *command[1:]], cwd=ROOT, env=env).returncode != 0:
            return 1
    for command in mapping.FORMATTERS:
        if shutil.which(command[0]) is None:
            print(f"skipped, {command[0]} is not installed: {' '.join(command)}", file=sys.stderr)
        elif subprocess.run(command, cwd=ROOT).returncode != 0:
            return 1
    files = tracked()
    old_names = [n for n in git("ls-tree", "-r", "-z", "--name-only", base).decode().split("\0") if n]
    pairs = [[old, rename(old)] for old in old_names if not excluded(old) and rename(old) in files]
    script = Path(__file__).with_name("format-changed.mjs")
    return subprocess.run(
        ["node", str(script), base], cwd=ROOT, input=json.dumps(pairs).encode()
    ).returncode


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="report without writing")
    mode.add_argument("--check", action="store_true", help="fail if B89 references remain")
    mode.add_argument("--finish", action="store_true", help="regenerate and format")
    parser.add_argument("--keep-existing", action="store_true",
                        help="on a path collision keep the QAPAQ file and drop the B89 one")
    parser.add_argument("--base", default="HEAD", help="commit before the rebrand, for --finish")
    options = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    if options.check:
        return check()
    if options.finish:
        return finish(options.base)
    return run(options.dry_run, options.keep_existing)


if __name__ == "__main__":
    raise SystemExit(main())
