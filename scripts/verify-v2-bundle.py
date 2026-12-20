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


def sources():
    """Hash each source file, so that a mismatch can name the files behind it."""
    # V2 shares persistence, investigation and other runtime code with V1.
    # Git checkout settings can change line endings without changing source.
    paths = [REPO / name for name in ("package.json", "package-lock.json", "bun.lock")]
    paths.extend(V2 / name for name in ("build.ts", "package.json", "package-lock.json"))
    for folder in (REPO / "src", V2 / "src", V2 / "core"):
        paths.extend(folder.rglob("*.ts"))
        paths.extend(folder.rglob("*.tsx"))
    found = {}
    for path in paths:
        name = path.relative_to(REPO).as_posix()
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError(f"Expected a regular source file at {name}")
        if path.exists():
            found[name] = hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    return found


def listing(names):
    return ", ".join(sorted(names)[:8]) + (f" and {len(names) - 8} more" if len(names) > 8 else "")


def compare(expected, actual):
    """Reject anything that differs from the receipt. Return source files it does not know."""
    bundled = [name for name in FILES if expected["files"].get(name) != actual["files"][name]]
    if bundled:
        raise ValueError(f"These bundled files are not the released ones: {listing(bundled)}. The import or a merge "
                         "changed them. Copy packages/v2-preview/offline again from the release.")
    if expected["version"] != actual["version"]:
        raise ValueError(f"The receipt is for {expected['version']} and the package is {actual['version']}. "
                         "Copy scripts/v2-bundle.json again from the release.")
    stale = [name for name, digest in expected["sources"].items() if actual["sources"].get(name) != digest]
    if stale:
        raise ValueError(f"These source files are missing or differ from release {actual['version']}: {listing(stale)}. "
                         "The folder mixes two versions, or a source edit was not rebuilt into the package. "
                         "Import the whole release again, or have its maintainer run this script with --rebuild.")
    # Unzipping over an older tree leaves files that the release deleted.
    # Nothing in the release refers to them, so they cannot affect it.
    return sorted(set(actual["sources"]) - set(expected["sources"]))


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
        raise ValueError(f"The offline package lacks {listing(FILES - set(files))}")
    for name in ("activity.ts", "tui.tsx"):
        if (runtime / "dist" / name).read_bytes().replace(b"\r\n", b"\n") != (V2 / "src" / name).read_bytes().replace(b"\r\n", b"\n"):
            raise ValueError(f"Offline TUI differs from {name}")
    runtime_meta = json.loads((runtime / "package.json").read_bytes())
    source = json.loads((V2 / "package.json").read_bytes())
    if any(runtime_meta.get(key) != source[key] for key in ("name", "version", "engines", "exports")):
        raise ValueError("Offline package identity differs from its source")
    return {"version": source["version"], "sources": sources(), "files": files}


def rebuild():
    # Never re-pin whatever happens to be in offline/. Only record the output
    # of a successful clean build against an unchanged checkout.
    with tempfile.TemporaryDirectory(prefix="alg-package-") as tmp:
        output = Path(tmp) / "runtime"
        before = sources()
        subprocess.run(["bun", "--no-install", str(V2 / "build.ts"), str(output)], check=True, cwd=REPO)
        receipt = snapshot(output)
        if receipt["sources"] != before:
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
    unknown = compare(json.loads(RECEIPT.read_bytes()), actual)
    print(f"ALG {actual['version']} | server SHA-256 {actual['files']['dist/index.js']}")
    if unknown:
        print(f"Ignored source files left over from another version: {listing(unknown)}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"ALG package verification failed: {error}")
