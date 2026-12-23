#!/usr/bin/env bash
# Checks that each packaged macOS app contains native code for its own
# architecture. CI builds both apps on Intel and never launches the arm64 one.
# Usage: check-mac-binaries.sh <electron-builder output directory>
set -euo pipefail

check_app() {
  local app="$1" arch="$2" node_arch="$3" pty dir file archs
  pty=$(find "$app/Contents/Resources" -type d -path '*/node_modules/node-pty' -print -quit)
  [[ -n "$pty" ]] || { echo "::error::node-pty is missing from $app"; return 1; }
  # Same order node-pty uses when it loads its native module.
  dir="$pty/build/Release"
  [[ -f "$dir/pty.node" ]] || dir="$pty/prebuilds/darwin-$node_arch"
  for file in "$app/Contents/MacOS/SproutGit" "$dir/pty.node" "$dir/spawn-helper"; do
    archs=$(lipo -archs "$file")
    echo "$file: $archs"
    [[ " $archs " == *" $arch "* ]] || { echo "::error::$file is $archs, expected $arch"; return 1; }
    # Apple silicon refuses to run code with no signature at all.
    [[ "$arch" != arm64 ]] || codesign -d "$file" || { echo "::error::$file is not signed"; return 1; }
  done
}

check_app "$1/mac-arm64/SproutGit.app" arm64 arm64
check_app "$1/mac/SproutGit.app" x86_64 x64
