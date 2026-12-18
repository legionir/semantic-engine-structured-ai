#!/usr/bin/env bash
# Linux fixture only: install the current private tarball into a disposable
# prefix. npm may read existing public dependencies, with hooks disabled.
set -euo pipefail
if [[ $(uname -s) != Linux || $# -lt 1 || $# -gt 2 || $1 != --public-registry-deps || ($# -eq 2 && $2 != --private-candidate) ]]; then
    printf '%s\n' 'Usage on Linux: bash ci/agent-os-global-prefix.sh --public-registry-deps [--private-candidate]' >&2
    exit 2
fi
cd "$(dirname -- "$0")/.."
source_root="$PWD"
umask 077
fixture=$(mktemp -d "${TMPDIR:-/tmp}/agent os npm global.XXXXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/pack" "$fixture/home" "$fixture/cache" "$fixture/prefix"
touch "$fixture/user.npmrc" "$fixture/global.npmrc"
fixture_npm() {
    env -i PATH="$PATH" HOME="$fixture/home" npm "$@" \
        --userconfig "$fixture/user.npmrc" --globalconfig "$fixture/global.npmrc" \
        --cache "$fixture/cache" --no-audit --no-fund --no-update-notifier
}
package_root="$source_root"
review=--verify-preview
if [[ $# -eq 2 ]]; then
    if [[ -n $(git status --porcelain) ]]; then
        printf '%s\n' 'The private candidate requires a clean checkout.' >&2
        exit 1
    fi
    package_root=$(node ci/agent-os-pack-candidate.js "$source_root" "$fixture")
    review=--verify-private-candidate
fi
(cd "$package_root" && fixture_npm pack . --offline --ignore-scripts --pack-destination "$fixture/pack" --json) > "$fixture/inventory.json"
node ci/agent-os-pack-review.js "$fixture/inventory.json" "$review"
cmp "$source_root/package.json" "$package_root/package.json"
archive=$(node -e '
    const item = require(process.argv[1])[0];
    if (item?.name !== "structured-ai" || !/^[a-z0-9][a-z0-9._-]+\.tgz$/.test(item.filename) || !require("./package.json").private) process.exit(1);
    process.stdout.write(item.filename);
' "$fixture/inventory.json")
if [[ $review == --verify-private-candidate ]]; then
    python3 ci/agent-os-pack-audit.py "$fixture/pack/$archive" "$fixture/inventory.json" "$(git rev-parse HEAD)"
fi
cd "$fixture"
fixture_npm install --global "$fixture/pack/$archive" --prefix "$fixture/prefix" \
    --registry https://registry.npmjs.org/ --ignore-scripts --omit=dev --fetch-retries=0 --fetch-timeout=10000
fixture_npm ls --global --prefix "$fixture/prefix" --all
bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/headless.test.js" \
    "$fixture/prefix/lib/node_modules/structured-ai" "$fixture/prefix/bin/agent"
printf '%s\n' 'Linux disposable global prefix and legacy CLI verified. No Windows, native dependency setup, service install, or publication proof.'
