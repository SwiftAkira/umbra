# xraybridge

A tiny Go wrapper that embeds [Xray-core](https://github.com/XTLS/Xray-core) (v26.12.22)
into the umbra **mobile** apps. It is compiled with `gomobile` into:

| Platform | Output | Used by |
| --- | --- | --- |
| Android | `tauri-plugin-vpn/android/libs/xraybridge.aar` | `UmbraVpnService` (VpnService) |
| iOS | `tauri-plugin-vpn/ios/Frameworks/XrayBridge.xcframework` | `PacketTunnelProvider` (Network Extension) |

macOS uses `cmd/umbra-xray` as its single bundled sidecar. Run
`pnpm --filter @umbra/client fetch-core` from the repository root with Go 1.27+.
This launcher supports `version` and `run [-test] -c stdin:` or a local config file.
Windows and Linux use the upstream binary.

## Build

```bash
./build-android.sh   # needs Android SDK + NDK
./build-ios.sh       # needs macOS + Xcode
```

Both scripts install `gomobile` if it's missing.

## API

| Go | Kotlin (`xraybridge.Xraybridge`) | Swift |
| --- | --- | --- |
| `Start(config, assetDir string, tunFd int, p SocketProtector) error` | `start(String, String, Long, SocketProtector?)` *(throws)* | `XraybridgeStart(_:_:_:_:_:) -> Bool` + `NSErrorPointer` |
| `Stop() error` | `stop()` *(throws)* | `XraybridgeStop(&err) -> Bool` |
| `IsRunning() bool` | `isRunning(): Boolean` | `XraybridgeIsRunning() -> Bool` |
| `Version() string` | `version(): String` | `XraybridgeVersion() -> String` |
| `QueryMetrics() string` | `queryMetrics(): String` | `XraybridgeQueryMetrics() -> String` |
| `MeasureDelay(url string, timeoutMs int) int64` | `measureDelay(String, Long): Long` | `XraybridgeMeasureDelay(_:_:) -> Int64` |
| `HttpGet(url string, timeoutMs int) (string, error)` | `httpGet(String, Long): String` *(throws)* | `XraybridgeHttpGet(_:_:_:) -> String` |
| `SetMemoryLimit(mb int)` | `setMemoryLimit(Long)` | `XraybridgeSetMemoryLimit(_:)` |
| `FreeMemory()` | `freeMemory()` | `XraybridgeFreeMemory()` |
| `RecentLogs() string` | `recentLogs(): String` | `XraybridgeRecentLogs() -> String` |
| `SocketProtector { Protect(fd int) bool }` | `interface SocketProtector { fun protect(fd: Long): Boolean }` | `XraybridgeSocketProtectorProtocol` |

Notes:

- `Start` sets `XRAY_LOCATION_ASSET` (geo files) and `XRAY_TUN_FD` (the TUN file
  descriptor) **from Go** before the config is loaded, so Xray is guaranteed to see them.
  Pass `tunFd = -1` for configs without a `tun` inbound.
- On Android the `SocketProtector` must call `VpnService.protect(fd)`; otherwise Xray's
  own connection to the server would loop back into the VPN.
- `QueryMetrics` returns the same JSON shape as Xray's `/debug/vars`
  (`{"stats":{"outbound":{"proxy-0":{"uplink":…,"downlink":…}}},"observatory":{…}}`),
  read in-process — no local HTTP port is opened on the phone.
- Core logs go to an in-memory ring buffer (`RecentLogs`) instead of stdout.

## Test

```bash
go test ./...
```

Starts a real Xray instance with a SOCKS inbound, pushes traffic through it with
`HttpGet`/`MeasureDelay`, and checks counters, the protector hook, and Stop/restart.

## Adaptive Stealth+ scheduling

The app adds a top-level `umbraAdaptive` list of eligible outbound tags on opt-in.
The default config stays usable by stock Xray. Only VLESS with REALITY, default
encryption and XHTTP in auto or stream-one mode qualifies. A link with custom
XHTTP extra settings keeps its own behavior.

Before startup, `internal/adaptive` wraps each selected Xray outbound. Four private
handlers share its tag and traffic counters. Each has an independent XMUX client
with maxConnections set to 1 and the normal rotation policy. No sockets open until
a stream needs them. The target of four applies to each eligible route. Rotation,
draining and fallback can temporarily overlap and exceed that target.

- Overlapping starts favor the least busy of three shared pools. A first reply
  ends the pending count, even if the app keeps its stream open.
- Every 64 KiB on a stream marks the pool busy for two seconds. Buffered uploads
  extend that estimate by 500 ms per 64 KiB, capped at ten seconds. These windows
  steer new traffic without pacing uploads or waking an idle radio.
- Under load, proxied DNS and isolated TCP starts can use the fourth pool.
  A 400 ms gap limits bursts. If the reserve becomes busy, subsequent starts
  return to the shared pools. No host list or packet inspection is used.
- Two early errors within 15 seconds sideline a pool for 20 seconds. A second
  sidelined pool or three consecutive slow small TCP starts on the reserve
  (at least 2.5 seconds to first reply within 45 seconds) return new streams
  to that server's original Xray handler for the rest of the core session.
  First reply times include application delays. Existing streams stay put.
- Local `stats.adaptive` counters report shared and reserved starts, cooldowns
  and fallback per proxy tag. They are separate from traffic totals. The
  opt-in 24-hour report records changes and first use of the reserve. It
  excludes addresses, app names, raw traffic and server identifiers.

Run `go test -race ./...` on a supported host. Tests cover the app's config
fixture, real loopback Stealth+ traffic, recovery, accounting and switching back.
On-device checks should compare off and on with the same route, concurrent
uploads and downloads, phone handover, Mac sleep/wake and the same bypasses.
