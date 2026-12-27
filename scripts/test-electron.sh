#!/usr/bin/env bash
# Run from a clean Linux x86_64 checkout with the Python environment installed.
set -euo pipefail
cd "$(dirname "$0")/.."
archive=electron-v45.7.0-linux-x64.zip
sha=12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
if [[ -n ${ELECTRON_ARCHIVE:-} ]]; then
    cp -- "$ELECTRON_ARCHIVE" "$tmp/$archive"
else
    curl -fsSL "https://github.com/electron/electron/releases/download/v45.7.0/$archive" -o "$tmp/$archive"
fi
(cd "$tmp" && echo "$sha  $archive" | sha256sum --check && unzip -q "$archive")
if [[ -v RW_ELECTRON_HELPER ]]; then
    helper=$RW_ELECTRON_HELPER
    [[ $helper =~ ^/usr/lib/roadwatch-[[:alnum:]]{10}/chrome-sandbox$ ]]
    [[ $(realpath -e "$helper") == "$helper" ]]
    [[ $(stat -c '%u:%g:%a' "${helper%/*}") == 0:0:755 ]]
    [[ $(stat -c '%u:%g:%a' "$helper") == 0:0:4755 && -x $helper ]]
    cmp "$tmp/chrome-sandbox" "$helper"
    ln -sfT "$helper" "$tmp/chrome-sandbox"
    echo 'Verified protected Electron sandbox helper'
fi
export PYTHON="${PYTHON:-$PWD/.venv/bin/python}"
run_suite() {
    xvfb-run -a -s '-screen 0 2200x1300x24' "$tmp/electron" --disable-gpu "$@"
    if [[ -n ${RW_CHECK_DIR:-} ]]; then
        echo "$1" >> "$RW_CHECK_DIR/browser"
    fi
}
if [[ ${1:-} == sdk ]]; then
    run_suite tests/sdk_browser.cjs
elif [[ ${1:-} == sdk-launcher ]]; then
    xvfb-run -a "$PYTHON" tests/sdk_launcher.py "$tmp/electron" "$2"
elif [[ ${1:-} == offline ]]; then
    run_suite tests/swarm_browser.cjs --offline-only
elif [[ ${1:-} == mock ]]; then
    run_suite tests/development_browser.cjs --mock-only
elif [[ ${1:-} == closed-loop ]]; then
    run_suite tests/closed_loop_browser.cjs
elif [[ ${1:-} == external-dashboard ]]; then
    run_suite tests/external_dashboard_browser.cjs
elif [[ ${1:-} == work-orders ]]; then
    run_suite tests/work_orders_browser.cjs
elif [[ ${1:-} == fusion01 ]]; then
    RW_FUSION_PROFILE="$tmp/browser" run_suite tests/fusion01_browser.cjs
elif [[ ${1:-} == telemetry ]]; then
    run_suite tests/telemetry_browser.cjs
elif [[ ${1:-} == parity ]]; then
    run_suite tests/development_browser.cjs
else
    for suite in swarm swarm_live robot_camera missions development closed_loop external_dashboard work_orders telemetry; do
        echo "Starting $suite"
        time run_suite "tests/${suite}_browser.cjs"
    done
fi
