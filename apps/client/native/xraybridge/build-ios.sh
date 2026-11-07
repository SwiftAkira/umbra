#!/usr/bin/env bash
# Builds XrayBridge.xcframework for the iOS app + PacketTunnel extension.
# Needs: macOS, Xcode command line tools, Go, gomobile.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v gomobile >/dev/null 2>&1; then
  echo "Installing gomobile…"
  go install golang.org/x/mobile/cmd/gomobile@latest
  go install golang.org/x/mobile/cmd/gobind@latest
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
