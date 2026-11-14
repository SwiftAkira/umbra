#!/usr/bin/env bash
# Builds XrayBridge.xcframework for the iOS app + PacketTunnel extension.
# Needs: macOS, Xcode command line tools, Go, gomobile.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v gomobile >/dev/null 2>&1; then
  # The version go.mod pins (and go.sum checks), not whatever is newest today
  v="$(awk '$1 == "golang.org/x/mobile" { print $2 }' go.mod)"
  [ -n "$v" ] || { echo "golang.org/x/mobile isn't in go.mod" >&2; exit 1; }
  echo "Installing gomobile $v…"
  go install "golang.org/x/mobile/cmd/gomobile@$v"
  go install "golang.org/x/mobile/cmd/gobind@$v"
fi
gomobile init

OUT=../../tauri-plugin-vpn/ios/Frameworks
mkdir -p "$OUT"
rm -rf "$OUT/XrayBridge.xcframework"
gomobile bind \
  -target=ios,iossimulator \
  -iosversion 15.0 \
  -ldflags "-s -w -buildid=" \
  -trimpath \
  -o "$OUT/XrayBridge.xcframework" \
  .
echo "✔ $OUT/XrayBridge.xcframework"
