#!/usr/bin/env bash
# Run each group in a separate full clone. Keep every failure for diagnosis.
set -euo pipefail
: "${SOURCE:?}" "${REV:?}"
evidence=$(mktemp -d)
echo "$evidence"
failed=()
for group in backend frontend integration; do
    # A new shell preserves errexit inside the sourced setup even in an if.
    if ! bash -euo pipefail -c '
        git clone --no-local --no-checkout "$1" "$3/$4"
        cd "$3/$4"
        git checkout --detach "$2"
        export HOME="$3/$4-home"
        mkdir -m 700 "$HOME"
        source scripts/ci-setup.sh "$4"
        "$PYTHON" -m scripts.check --group "$4" --expected-revision "$2" --report "$3/$4.json"
        GITHUB_SHA="$2" GITHUB_OUTPUT="$3/$4.outputs" GITHUB_STEP_SUMMARY="$3/$4.summary" \
            "$PYTHON" -m scripts.ci_report "$4" "$3/$4.json"
    ' bash "$SOURCE" "$REV" "$evidence" "$group" >"$evidence/$group.log" 2>&1; then
        failed+=("$group")
    fi
done
if (( ${#failed[@]} )); then
    echo "Failed groups: ${failed[*]}" >&2
    exit 1
fi
python3.11 - "$evidence" <<'PY'
import json, sys
from pathlib import Path

def digest(group):
    return json.loads((Path(sys.argv[1]) / (group + '.json')).read_text())['build_digest']

if digest('frontend') != digest('integration'):
    raise SystemExit('Build digest mismatch')
print(digest('frontend'))
PY
