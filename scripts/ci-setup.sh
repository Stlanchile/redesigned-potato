# Source in a fresh Linux checkout. Keep acquisition separate from verification.
set -euo pipefail
[[ $(uname -sm) == 'Linux x86_64' && $(python3.11 -V) == 'Python 3.11.16' ]]
group=${1:?expected verification group}
export PYTHON=python3.11
if [[ $group != frontend ]]; then
    python3.11 -m venv .venv
    export PYTHON="$PWD/.venv/bin/python"
    "$PYTHON" -m pip install --only-binary=:all: --require-hashes -r requirements-swarm-linux-cp311.txt
fi
if [[ $group != backend ]]; then
    [[ $(node --version) == v26.2.0 ]]
    tools=$(mktemp -d)
    curl -fsSL https://registry.npmjs.org/npm/-/npm-12.0.1.tgz -o "$tools/npm.tgz"
    [[ $(openssl dgst -sha512 -binary "$tools/npm.tgz" | openssl base64 -A) == 'L5T9i/YAQWQWqTS/xZxJkei/9zcu99hCeE4qi41IyBVV7mRQad3qc2JfuOktwmH+qwGI/V2rbCL+/UYxb1+RQA==' ]]
    tar -xzf "$tools/npm.tgz" -C "$tools"
    ln -s "$tools/package/bin/npm-cli.js" "$tools/npm"
    export PATH="$tools:$PATH"
    [[ $(npm --version) == 12.0.1 ]]
    npm --prefix frontend ci --ignore-scripts --no-audit
    npm --prefix packages/roadwatch-sdk ci --ignore-scripts --no-audit
    archive=electron-v45.7.0-linux-x64.zip
    export ELECTRON_ARCHIVE="$tools/$archive"
    curl -fsSL "https://github.com/electron/electron/releases/download/v45.7.0/$archive" -o "$ELECTRON_ARCHIVE"
    echo "12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d  $ELECTRON_ARCHIVE" | sha256sum --check
fi
