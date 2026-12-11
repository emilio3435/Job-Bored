#!/bin/bash
# Build a Finder/Dock app that opens this checkout's workflow.
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
checkout="$(cd "$source_dir/../.." && pwd)"
destination="${1:-$checkout/JobBored.app}"
[[ "$destination" = *.app && ! -e "$destination" ]] || { echo "Choose a new .app destination." >&2; exit 1; }
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/JobBored.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources"
xcrun clang -fobjc-arc -framework AppKit -mmacosx-version-min=12 -Os "$source_dir/main.m" -o "$app/MacOS/JobBored"
cp "$source_dir/JobBored.icns" "$app/Resources/JobBored.icns"
/usr/bin/python3 - "$app/Info.plist" "$checkout/JobBored.command" <<'PY'
import plistlib, sys
info = {
    "CFBundleName": "JobBored", "CFBundleDisplayName": "JobBored",
    "CFBundleIdentifier": "ai.imaginethat.jobbored.workflow-launcher",
    "CFBundleExecutable": "JobBored", "CFBundlePackageType": "APPL",
    "CFBundleShortVersionString": "1.0", "CFBundleVersion": "1",
    "CFBundleIconFile": "JobBored.icns", "NSHighResolutionCapable": True,
    "LSMinimumSystemVersion": "12.0", "JBPreviewLauncher": sys.argv[2],
}
with open(sys.argv[1], "wb") as dest:
    plistlib.dump(info, dest)
PY
/usr/bin/codesign --force --sign - "$stage/JobBored.app"
/usr/bin/codesign --verify --strict "$stage/JobBored.app"
mkdir -p "$(dirname "$destination")"
mv "$stage/JobBored.app" "$destination"
