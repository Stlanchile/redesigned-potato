# Sourced only by the GitHub-hosted browser jobs after archive verification.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $GROUP == frontend || $GROUP == integration ]]
[[ $EUID != 0 && -f $ELECTRON_ARCHIVE ]]

# Keep the privileged copy outside the checkout and runner-writable temp tree.
# Only the runner user unpacks the archive. Verify the protected bytes before setuid.
sandbox_dir=$(sudo -n mktemp -d /usr/lib/roadwatch-XXXXXXXXXX)
readonly sandbox_dir
readonly RW_ELECTRON_HELPER="$sandbox_dir/chrome-sandbox"
cleanup_sandbox() {
    sudo -n rm -f -- "$RW_ELECTRON_HELPER"
    sudo -n rmdir -- "$sandbox_dir"
}
trap cleanup_sandbox EXIT
unzip -p "$ELECTRON_ARCHIVE" chrome-sandbox | sudo -n tee "$RW_ELECTRON_HELPER" >/dev/null
sudo -n chmod 0644 "$RW_ELECTRON_HELPER"
sudo -n chmod 0755 "$sandbox_dir"
helper_sha=f16e2562837856845cfc8ebf4aa7f78b57fdadc6b69130509b1db87ce5d2f869
echo "$helper_sha  $RW_ELECTRON_HELPER" | sha256sum --check
sudo -n chmod 4755 "$RW_ELECTRON_HELPER"
export RW_ELECTRON_HELPER
