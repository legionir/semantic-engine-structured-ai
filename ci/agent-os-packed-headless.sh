#!/usr/bin/env bash
# Local Linux acceptance for the packed file payload, not npm install -g or publish.
# Requires dependencies to be cached already. All writes are to a private fixture.
set -euo pipefail
cd "$(dirname -- "$0")/.."
source_root="$PWD"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/agent os packed headless.XXXXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/archive" "$fixture/extract"
npm pack . --offline --ignore-scripts --pack-destination "$fixture/archive" --json > "$fixture/manifest.json"
if ! node ci/agent-os-pack-review.js "$fixture/manifest.json" --verify-preview > "$fixture/pack-review.json"; then
    cat "$fixture/pack-review.json"
    exit 1
fi
archive_name=$(node -e 'const m = require(process.argv[1]); const f = m[0]?.filename; if (m.length !== 1 || !/^[a-z0-9][a-z0-9._-]+\.tgz$/.test(f)) process.exit(1); process.stdout.write(f)' "$fixture/manifest.json")
tar -xzf "$fixture/archive/$archive_name" -C "$fixture/extract"
extracted="$fixture/extract/package"
# npm excludes package-lock.json from archives. Use the exact checkout lock
# solely for this fixture; do not modify the package or its published metadata.
cp -- "$source_root/package-lock.json" "$extracted/package-lock.json"
(cd "$extracted" && npm ci --offline --ignore-scripts --omit=dev --no-audit --no-fund)
AGENT_ENV_FILE=none bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/headless.test.js" "$extracted"
printf '%s\n' 'Linux packed payload start, project activity and Notes persistence, and clean restart passed.'
