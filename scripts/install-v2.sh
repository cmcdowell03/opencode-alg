#!/bin/sh
set -eu

if ! command -v python3 >/dev/null 2>&1; then
    echo "install-v2: python3 is required" >&2
    exit 1
fi

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec python3 "$script_dir/install-v2.py" "$@"
