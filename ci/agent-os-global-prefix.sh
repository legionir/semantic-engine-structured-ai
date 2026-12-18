#!/usr/bin/env bash
# Linux fixture only: install the current private tarball into a disposable
# prefix. npm may read existing public dependencies, with hooks disabled.
set -euo pipefail
if [[ $(uname -s) != Linux || $# != 1 || $1 != --public-registry-deps ]]; then
    printf '%s\n' 'Usage on Linux: bash ci/agent-os-global-prefix.sh --public-registry-deps' >&2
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
fixture_npm pack . --offline --ignore-scripts --pack-destination "$fixture/pack" --json > "$fixture/inventory.json"
node ci/agent-os-pack-review.js "$fixture/inventory.json" --verify-preview
archive=$(node -e '
    const item = require(process.argv[1])[0];
    if (item?.name !== "structured-ai" || !/^[a-z0-9][a-z0-9._-]+\.tgz$/.test(item.filename) || !require("./package.json").private) process.exit(1);
    process.stdout.write(item.filename);
' "$fixture/inventory.json")
cd "$fixture"
fixture_npm install --global "$fixture/pack/$archive" --prefix "$fixture/prefix" \
    --registry https://registry.npmjs.org/ --ignore-scripts --omit=dev --fetch-retries=0 --fetch-timeout=10000
fixture_npm ls --global --prefix "$fixture/prefix" --all
bash "$source_root/ci/test-network.sh" node "$source_root/test/agent-os/headless.test.js" \
    "$fixture/prefix/lib/node_modules/structured-ai" "$fixture/prefix/bin/agent"
printf '%s\n' 'Linux disposable global prefix and legacy CLI verified. No Windows, native dependency setup, service install, or publication proof.'
