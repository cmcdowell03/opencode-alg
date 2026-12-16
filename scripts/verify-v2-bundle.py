#!/usr/bin/env python3
"""Check the reviewed offline package against its source snapshot, even in a ZIP export."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


REPO = Path(__file__).resolve().parent.parent
V2 = REPO / "packages/v2-preview"
RECEIPT = REPO / "scripts/v2-bundle.json"
FILES = {"package.json", "dist/index.js", "dist/tui.tsx", "dist/activity.ts"}


def source_hash():
    # V2 shares persistence, investigation and other runtime code with V1.
    # Git checkout settings can change line endings without changing source.
    paths = [REPO / name for name in ("package.json", "package-lock.json", "bun.lock")]
    paths.extend(V2 / name for name in ("build.ts", "package.json", "package-lock.json"))
    for folder in (REPO / "src", V2 / "src", V2 / "core"):
        paths.extend(folder.rglob("*.ts"))
        paths.extend(folder.rglob("*.tsx"))
    digest = hashlib.sha256()
    for path in sorted(paths, key=lambda p: p.relative_to(REPO).as_posix()):
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Expected a regular source file at {path}")
        digest.update(path.relative_to(REPO).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).digest())
    return digest.hexdigest()


def snapshot(runtime):
    if runtime.is_symlink() or not runtime.is_dir():
        raise ValueError("Missing offline runtime directory")
    files = {}
    for path in runtime.rglob("*"):
        name = path.relative_to(runtime).as_posix()
        if path.is_symlink():
            raise ValueError(f"Unexpected link in offline runtime at {name}")
        if name == "dist" and path.is_dir():
            continue
        if name not in FILES or not path.is_file():
            raise ValueError(f"Unexpected offline runtime entry at {name}")
        files[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    if set(files) != FILES:
        raise ValueError("Incomplete offline runtime")
    for name in ("activity.ts", "tui.tsx"):
        if (runtime / "dist" / name).read_bytes().replace(b"\r\n", b"\n") != (V2 / "src" / name).read_bytes().replace(b"\r\n", b"\n"):
            raise ValueError(f"Offline TUI differs from {name}")
    runtime_meta = json.loads((runtime / "package.json").read_bytes())
    source = json.loads((V2 / "package.json").read_bytes())
    if any(runtime_meta.get(key) != source[key] for key in ("name", "version", "engines", "exports")):
        raise ValueError("Offline package identity differs from its source")
    return {"version": source["version"], "source_sha256": source_hash(), "files": files}


def rebuild():
    # Never re-pin whatever happens to be in offline/. Only record the output
    # of a successful clean build against an unchanged checkout.
    with tempfile.TemporaryDirectory(prefix="alg-package-") as tmp:
        output = Path(tmp) / "runtime"
        before = source_hash()
        subprocess.run(["bun", "--no-install", str(V2 / "build.ts"), str(output)], check=True, cwd=REPO)
        receipt = snapshot(output)
        if receipt["source_sha256"] != before:
            raise ValueError("Source changed during build")
        destination = V2 / "offline"
        if destination.is_symlink() or (destination / "dist").is_symlink():
            raise ValueError("Refusing to write through a link")
        (destination / "dist").mkdir(parents=True, exist_ok=True)
        for name in sorted(FILES):
            target = destination / name
            if target.is_symlink() or (target.exists() and target.stat().st_nlink != 1):
                raise ValueError(f"Refusing to replace linked file {target}")
            shutil.copyfile(output / name, target)
        if snapshot(destination) != receipt:
            raise ValueError("Unable to reproduce the new package")
        RECEIPT.write_text(json.dumps(receipt, sort_keys=True, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, nargs="?", default=V2 / "offline")
    parser.add_argument("--rebuild", action="store_true", help="maintainers only, rebuild and pin from locked dependencies")
    args = parser.parse_args()
    if args.rebuild:
        if args.runtime != V2 / "offline":
            parser.error("rebuild always targets the checked-in offline package")
        rebuild()
    actual = snapshot(args.runtime)
    expected = json.loads(RECEIPT.read_bytes())
    if expected != actual:
        raise ValueError("Offline package or source differs from the release receipt. "
                         "Use a complete, matching release or ask its maintainer to rebuild.")
    print(f"ALG {actual['version']} | server SHA-256 {actual['files']['dist/index.js']}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"ALG package verification failed: {error}")
