#!/usr/bin/env bash
# Builds xraybridge.aar for the Android plugin.
# Needs: Go, the Android SDK + NDK (ANDROID_HOME / ANDROID_NDK_HOME), gomobile.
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

OUT=../../tauri-plugin-vpn/android/libs
mkdir -p "$OUT"
# -checklinkname=0: Xray's Android interface helper (wlynxg/anet) links against Go
# internals; newer Go versions refuse that unless the check is turned off.
gomobile bind \
  -target=android \
  -androidapi 24 \
  -ldflags "-s -w -buildid= -checklinkname=0" \
  -trimpath \
  -o "$OUT/xraybridge.aar" \
  .
rm -f "$OUT/xraybridge-sources.jar"

# A library module can't depend on a local .aar (AGP refuses to bundle it),
# so unpack it: the Java classes become a plain jar, the .so files become jniLibs.
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
unzip -q -o "$OUT/xraybridge.aar" -d "$TMP"
cp "$TMP/classes.jar" "$OUT/xraybridge.jar"
JNI=../../tauri-plugin-vpn/android/src/main/jniLibs
rm -rf "$JNI"
cp -R "$TMP/jni" "$JNI"

echo "✔ $OUT/xraybridge.aar"
echo "✔ $OUT/xraybridge.jar + $JNI/<abi>/libgojni.so"
