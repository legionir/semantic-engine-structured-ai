#!/usr/bin/env bash
# Produce an unpublished, reviewed fixture tarball for a manual target run.
set -euo pipefail
if [[ $(uname -s) != Linux || $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ || ! -d $2 ]]; then
    printf '%s\n' 'Usage on Linux: bash ci/agent-os-reviewed-package.sh EXACT_SOURCE_SHA EXISTING_PRIVATE_OUTPUT_PARENT' >&2
    exit 2
fi
parent=$(realpath -- "$2")
cd "$(dirname -- "$0")/.."
source_root="$PWD"
case "$parent/" in "$source_root/"*) printf '%s\n' 'Choose an output parent outside the checkout.' >&2; exit 1 ;; esac
[[ $(git rev-parse HEAD) == "$1" && -z $(git status --porcelain --untracked-files=all) ]] || { printf '%s\n' 'Expected a clean checkout at the reviewed SHA.' >&2; exit 1; }
[[ $(stat -c '%u:%a' "$parent") == "$(id -u):700" ]] || { printf '%s\n' 'Use an existing mode-0700 operator-owned output parent.' >&2; exit 1; }
umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/agent-os-stage.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
stage=$(umask 022; node ci/agent-os-pack-candidate.js "$source_root" "$scratch")
mkdir "$scratch/packed" "$scratch/home" "$scratch/cache"
touch "$scratch/user.npmrc" "$scratch/global.npmrc"
(umask 022; cd "$stage" && env -i PATH="$PATH" HOME="$scratch/home" npm pack . --offline --ignore-scripts \
    --userconfig "$scratch/user.npmrc" --globalconfig "$scratch/global.npmrc" --cache "$scratch/cache" \
    --no-update-notifier --pack-destination "$scratch/packed" --json) > "$scratch/inventory.json"
node ci/agent-os-pack-review.js "$scratch/inventory.json" --verify-private-candidate > "$scratch/inventory-review.json"
archive=$(node -e 'const [row] = require(process.argv[1]); if (!/^[a-z0-9][a-z0-9._-]+\.tgz$/.test(row?.filename)) process.exit(1); console.log(row.filename);' "$scratch/inventory.json")
python3 ci/agent-os-pack-audit.py "$scratch/packed/$archive" "$scratch/inventory.json" "$1" > "$scratch/archive-audit.json"
[[ $(git rev-parse HEAD) == "$1" && -z $(git status --porcelain --untracked-files=all) ]] || { printf '%s\n' 'The checkout changed during preparation.' >&2; exit 1; }
output=$(mktemp -d "$parent/agent-os-reviewed.XXXXXXXX")
install -m 600 "$scratch/packed/$archive" "$scratch/inventory.json" "$scratch/inventory-review.json" "$scratch/archive-audit.json" "$output/"
printf 'Private candidate files: %s\n' "$output"
cat "$output/archive-audit.json"
