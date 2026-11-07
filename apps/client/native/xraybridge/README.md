# xraybridge

A tiny Go wrapper that embeds [Xray-core](https://github.com/XTLS/Xray-core) (v26.10.31)
into the umbra **mobile** apps. It is compiled with `gomobile` into:

| Platform | Output | Used by |
| --- | --- | --- |
| Android | `tauri-plugin-vpn/android/libs/xraybridge.aar` | `UmbraVpnService` (VpnService) |
| iOS | `tauri-plugin-vpn/ios/Frameworks/XrayBridge.xcframework` | `PacketTunnelProvider` (Network Extension) |

Desktop builds do **not** use this; they run the official Xray binary as a sidecar.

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
