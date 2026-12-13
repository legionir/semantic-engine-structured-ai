#!/usr/bin/env bash
# Run ordinary Linux test jobs with loopback for local mock servers but no
# external network. Do not silently fall back if a runner cannot isolate it.
set -euo pipefail
exec unshare --user --map-root-user --net --pid --fork --mount-proc --kill-child sh -c '
    ip link set lo up
    exec setpriv --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs "$@"
' sh "$@"
