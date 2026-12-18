#!/usr/bin/env bash
# Local Linux acceptance for the packed file payload, not npm install -g or publish.
# With --private-candidate, pack a temporary allowlisted runtime tree from Git.
# Requires dependencies to be cached already. All writes are to a private fixture.
set -euo pipefail
cd "$(dirname -- "$0")/.."
source_root="$PWD"
if [[ $# -gt 1 || ($# -eq 1 && $1 != --private-candidate) ]]; then
    printf '%s\n' 'Usage: bash ci/agent-os-packed-headless.sh [--private-candidate]' >&2
    exit 2
fi
fixture=$(mktemp -d "${TMPDIR:-/tmp}/agent os packed headless.XXXXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/archive" "$fixture/extract"
package_root="$source_root"
review=--verify-preview
if [[ $# -eq 1 ]]; then
    if [[ -n $(git status --porcelain) ]]; then
        printf '%s\n' 'The private candidate requires a clean checkout.' >&2
        exit 1
    fi
    # mktemp already created a private outer directory. Keep tracked modes
    # inside it regardless of the operator's inherited umask.
    package_root=$(umask 022; node ci/agent-os-pack-candidate.js "$source_root" "$fixture")
    review=--verify-private-candidate
fi
if [[ ${AGENT_OS_PACKED_BROWSER_FILES:-0} == 1 && $review != --verify-private-candidate ]]; then
    printf '%s\n' 'The browser File Manager check requires --private-candidate.' >&2
    exit 2
fi
cmp "$source_root/package.json" "$package_root/package.json"
(umask 022; cd "$package_root" && npm pack . --offline --ignore-scripts --pack-destination "$fixture/archive" --json) > "$fixture/manifest.json"
if ! node ci/agent-os-pack-review.js "$fixture/manifest.json" "$review" > "$fixture/pack-review.json"; then
    cat "$fixture/pack-review.json"
    exit 1
fi
if [[ $review == --verify-private-candidate ]]; then cat "$fixture/pack-review.json"; fi
archive_name=$(node -e 'const m = require(process.argv[1]); const f = m[0]?.filename; if (m.length !== 1 || !/^[a-z0-9][a-z0-9._-]+\.tgz$/.test(f)) process.exit(1); process.stdout.write(f)' "$fixture/manifest.json")
if [[ $review == --verify-private-candidate ]]; then
    python3 ci/agent-os-pack-audit.py "$fixture/archive/$archive_name" "$fixture/manifest.json" "$(git rev-parse HEAD)"
fi
tar -xzf "$fixture/archive/$archive_name" -C "$fixture/extract"
extracted="$fixture/extract/package"
# npm excludes package-lock.json from archives. Use the exact checkout lock
# solely for this fixture; do not modify the package or its published metadata.
cp -- "$source_root/package-lock.json" "$extracted/package-lock.json"
(cd "$extracted" && npm ci --offline --ignore-scripts --omit=dev --no-audit --no-fund)
AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/headless.test.js" "$extracted"
if [[ $review == --verify-private-candidate && $(uname -s) == Linux ]]; then
    AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/creator-installed-backup.test.js" "$extracted"
    AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/creator-portability.test.js" "$extracted"
    AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/security-gate.test.js" "$extracted"
    AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/project-validation-admission.test.js" "$extracted"
    if [[ ${AGENT_OS_PACKED_BROWSER_FILES:-0} == 1 ]]; then
        AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/ci/visual/agent-os-packed-files.js" "$extracted"
    fi
    if [[ $(node -p 'process.versions.node.split(".")[0]') == 22 ]]; then
        AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/ci/agent-os-terminal-smoke.js" "$(git -C "$source_root" rev-parse HEAD)" script "$extracted"
    fi
fi
printf '%s\n' 'Linux packed payload start, from-scratch static card, disabled portability, scoped refusals, project activity, Notes persistence, and clean restart passed.'
