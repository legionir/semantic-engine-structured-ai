#!/usr/bin/env bash
# Local disposable verification of the exact standalone owner archive.
set -euo pipefail
case "${1:-}" in
  '') pdf=0 ;;
  --pdf) pdf=1 ;;
  *) printf '%s\n' 'Usage: bash ci/agent-os-native-owner-smoke.sh [--pdf]' >&2; exit 2 ;;
esac
if (( $# > 1 )); then
  printf '%s\n' 'Usage: bash ci/agent-os-native-owner-smoke.sh [--pdf]' >&2
  exit 2
fi
umask 077
source_root=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
fixture=$(mktemp -d /tmp/agent-os-native-owner-smoke.XXXXXXXX)
trap 'rm -rf -- "$fixture"' EXIT
archive="$fixture/owner-files.tar.gz"
root="$fixture/extracted"
local_app="$root/local/owner-files"
tests="$root/test/local-owner-files"
python=/usr/bin/python3
mkdir -p -- "$root/local" "$tests" "$fixture/home" "$fixture/runtime"
export HOME="$fixture/home" XDG_CONFIG_HOME="$fixture/config" XDG_CACHE_HOME="$fixture/cache"
export XDG_DATA_HOME="$fixture/data" XDG_STATE_HOME="$fixture/state" XDG_RUNTIME_DIR="$fixture/runtime"
export GDK_BACKEND=x11 GSETTINGS_BACKEND=memory NO_AT_BRIDGE=1
export DBUS_SESSION_BUS_ADDRESS="unix:path=$fixture/no-session-bus"
export OWNER_FILES_SMOKE_PDF="$pdf"
unset WAYLAND_DISPLAY SSH_CONNECTION SSH_CLIENT SSH_TTY LAUNCHER_SMOKE_SHOT
if [[ -n ${OWNER_FILES_SMOKE_SHOTS:-} ]]; then
  if [[ ! -d $OWNER_FILES_SMOKE_SHOTS ]] || [[ -n $(find "$OWNER_FILES_SMOKE_SHOTS" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    printf '%s\n' 'Choose an existing, empty screenshot directory.' >&2
    exit 2
  fi
fi
"$python" -B "$source_root/ci/agent-os-native-owner-pack.py" "$archive"
"$python" -B "$source_root/ci/agent-os-native-owner-pack.py" --verify "$archive"
tar -xzf "$archive" -C "$root/local"
mv -- "$root/local/agent-os-owner-files" "$local_app"
cp -- "$source_root"/test/local-owner-files/{storage_test,image_fixtures,image_preview_test,window_smoke,launcher_smoke,pdf_fixtures,pdf_preview_test}.py "$tests/"
"$python" -B "$source_root/test/local-owner-files/native_pack_test.py"
"$python" -B "$tests/storage_test.py"
"$python" -B "$tests/image_preview_test.py"
if (( pdf )); then
  "$python" -B "$tests/pdf_preview_test.py" \
    PDFPreviewTest.test_real_poppler_renders_bounded_static_pages \
    PDFPreviewTest.test_input_and_output_limits_fail_closed \
    PDFPreviewTest.test_page_count_rejects_duplicate_or_arbitrary_metadata_and_fails_soft \
    PDFPreviewTest.test_missing_sandbox_refuses_without_parser_fallback
fi
xvfb-run -a -s '-screen 0 1150x800x24 -nolisten tcp' "$python" -B "$tests/window_smoke.py" --enable-owner-files
xvfb-run -a -s '-screen 0 1150x800x24 -nolisten tcp' "$python" -B "$tests/launcher_smoke.py" "$local_app"
printf 'PASS: built, verified and exercised the exact private native owner archive (PDF: %s).\n' "$pdf"
