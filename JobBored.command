#!/bin/bash
# Open the local workflow preview from Finder.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
exec /usr/bin/python3 scripts/start-workflow-preview.py "$@"
