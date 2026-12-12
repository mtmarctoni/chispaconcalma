#!/usr/bin/env bash
set -euo pipefail

if ! command -v actionlint >/dev/null 2>&1; then
  echo "actionlint is not installed; see docs/developer-tooling.md" >&2
  exit 127
fi

cd "${BASH_SOURCE[0]%/*}/../.."
# Disable optional ShellCheck consistently, regardless of host installation.
# No file arguments means every workflow; explicit arguments support fixtures.
exec actionlint -shellcheck= "$@"
