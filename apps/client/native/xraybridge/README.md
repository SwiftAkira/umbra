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
  to that server's original Xray handler. On Android the next request after
  30 seconds can use the pools again. Other platforms keep the original
  handler until reconnect. A failed initialisation always stays on standard.
  First reply times include application delays. Existing streams stay put.
- Local `stats.adaptive` counters report shared and reserved starts, cooldowns
  and fallback per proxy tag. They are separate from traffic totals. The
  opt-in 24-hour report records changes and first use of the reserve. It
  excludes addresses, app names, raw traffic and server identifiers.

Run `go test -race ./...` on a supported host. Tests cover the app's config
fixture, real loopback Stealth+ traffic, recovery, accounting and switching back.
On-device checks should compare off and on with the same route, concurrent
uploads and downloads, phone handover, Mac sleep/wake and the same bypasses.

### Android recovery on unstable links

When every available shared Stealth+ pool has unanswered starts, Android
can send a new TCP or DNS request to the idle reserve immediately if it
has replied in the past 30 seconds. Otherwise it becomes eligible once
the oldest pool backlog reaches 200 ms. This check runs on arrival only.
Earlier requests proceed immediately on their selected path. No payload
is duplicated or moved, and there is no extra keepalive traffic.

The separate two-second threshold marks a pool with no first replies as
stalled. A reply, the backlog clearing or 20 seconds ends avoidance. The
original handler remains the last option. These changes only apply to
the experimental pools. There is no location permission or speed threshold.

Android sets TCP_USER_TIMEOUT to 12 seconds on these pool sockets unless
already configured. Long periods of unacknowledged data or zero-window
stalls can break an active transfer, allowing later starts to use a fresh
socket. This does not bound every application delay or close idle sockets.

A failed join after a successful bond allows one retry on new traffic
after 30 seconds once earlier bonds finish. If it fails again or the relay
never worked, reconnect to try again. The fallback and relay-miss indicators
clear on recovery. No application request is resubmitted.

### Dynamic traffic prioritisation

On macOS or Android select one personal Stealth+ profile and enable the
experiment under Settings → Connection. Reconnect to apply. Priority alone
works without the relay. It can also run alongside bonding on a server with
the existing UB01 relay enabled. Turning both off restores the previously
selected adaptive setting.

The top-level `umbraPriority` flag requires a single eligible adaptive route.
Without bonding, this mode accounts for concurrent streams when selecting a pool. It never
migrates an open stream or assigns a destination to a preferred class.
It exempts DNS, UDP and short bursts from upload pacing. Once a TCP burst
exceeds 32 KiB the unbonded reader splits pending output into up to 4 KiB pieces.
After a 350 ms gap the next burst gets a new allowance. Large uploads share
a clock per outbound, starting at 400,000 bytes/s after inactivity. Every
200 ms at most, delay relative to the recent TCP baseline or to previous
small exchanges on the same stream can lower the rate by 30% or grow it by
20% (at least 50,000 bytes/s). The rate has a floor of 350,000 bytes/s.
When feedback disappears the pacing rate increases. This trades some
upload speed for responsiveness. The rate is neither a guaranteed speed
nor a strict bandwidth cap. Downloads remain under server control.

### Bonding with prioritisation

With both flags set, all sustained TCP uploads for that outbound share the
same pacer, including streams that cannot join a bond. The producer waits
before submitting payloads to the stripe loop. Acknowledgements, recovery
and downloads can continue during those waits. New bulk frames use 4, 8 or
16 KiB according to the shared rate. Recovery reuses a bounded pending window
without charging the application twice for retransmitted bytes.

All three lanes join before the first application byte, as required by UB01.
Short bursts prefer lane zero. Bulk uploads start on the other two lanes and
can also use lane zero with 64 KiB outstanding or after a lane fails. The
client weights queue sizes by smoothed completion times for individual
frames. Cumulative ACKs can arrive on another lane, so this estimate includes
return-path delay. Batched ACKs and retries are excluded from timing. The
relay still distributes downloads round-robin. Diagnostics distinguish a
pending join, a confirmed combined session and a fallback to priority alone.

### Reading the measurements

The native core samples existing TCP sockets opened to numeric VLESS
endpoints. It uses TCP_CONNECTION_INFO on macOS and TCP_INFO on Android.
The dial callback records a bounded set of RawConn references. It never
opens a probe socket or alters the VPN routes. The largest smoothed RTT
of recently active sockets is shown for each endpoint, expiring after
20 seconds of inactivity. A TCP intermediary can shorten the observed RTT.
The app leaves unavailable readings blank. TCP retransmissions indicate
recovery attempts and do not measure end-to-end packet loss.

Internet latency comes from the existing HTTPS check through Umbra. Jitter
is the mean absolute change between adjacent successful primary checks,
up to 30 checks on the same route. The app counts replies of at least
300 ms and primary misses separately, even if the backup succeeded.
Opt-in diagnostics record server readings alongside web checks and group
priority sessions separately. No payloads or destination names are logged.
