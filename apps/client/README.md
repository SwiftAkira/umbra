# Umbra app

Tauri 2 + React 19 + [Motion](https://motion.dev). One codebase for **macOS, Windows, Linux, Android and iOS**.

## Run it

```bash
pnpm install                 # from the repo root
pnpm dev                     # browser preview with a simulated VPN
                             #   http://localhost:1420/?demo           example servers + usage history
                             #   http://localhost:1420/?demo&connect   …and connected
                             #   http://localhost:1420/?demo&android   …as the Android app (apps that skip the VPN)
pnpm fetch-core              # Xray binary + geo rules + (Windows) Wintun for this machine
pnpm tauri dev               # the real desktop app
```

`fetch-core` prepares Xray **v26.12.22** and the pinned
[Loyalsoldier](https://github.com/Loyalsoldier/v2ray-rules-dat) routing lists.
Windows and Linux use the release binary. Windows also bundles [Wintun](https://www.wintun.net).
Downloads are checked against SHA-256. On macOS, install Go 1.27+ first. The script builds
the sidecar from [the same pinned module](native/xraybridge) as the mobile bridge, with
dependencies verified by Go against `go.sum`. Rerun it after editing the native Go code.
Use `--target <rust-triple>` to prepare another platform.

## Adaptive connections (experimental)

In **Settings → Connection** on Android or macOS, enable **Adaptive connections**.
The switch defaults to off and takes effect on the next connection. To apply it immediately,
choose **Reconnect now**. That briefly interrupts the VPN. To undo, switch it off and reconnect.

On compatible Stealth+ routes, Umbra can spread new app streams over three connections
and use a fourth for new, likely small requests during transfers. The switch leaves your
selected server, automatic server choice, DNS, direct sites and app exclusions alone.
Expert mode shows how often the reserve was used. A single stream stays on its original
connection. An interrupted transfer may still need a retry. Extra connections can use more
battery, and a shared bandwidth limit still applies.

To compare both settings, start a 24-hour recording under **Settings → About →
Connection diagnostics**. Use the same Stealth+ server and network, then repeat
the same transfer with the other setting. The report groups app checks by mode.
Each group includes a separate line for checks that started during transfers
of at least 64 KiB/s. These are existing HTTP checks and can reuse a connection.
No extra traffic is generated and no transfer sizes or destinations are recorded.

## Build installers

```bash
pnpm fetch-core
pnpm tauri build             # .dmg / .msi+.exe / .AppImage+.deb for this OS
```

Mobile (Android APK, iOS) is covered in [docs/building-mobile.md](../../docs/building-mobile.md).

## How it fits together

```
React UI ──builds──► Xray JSON config (@umbra/xray-config)
   │
   └─ invoke("plugin:vpn|connect", { config, mode, ports })
          │
          ├─ desktop (Rust, tauri-plugin-vpn/src/desktop)
          │    · spawns the bundled xray, config over stdin (never written to disk)
          │    · "Apps & browsers": sets the OS system proxy → restored even after a crash
          │    · "Whole device": TUN mode; Windows needs admin, macOS/Linux ask for the password once
          │    · reads live traffic from Xray's metrics endpoint
          │
          └─ mobile
               · Android: Kotlin VpnService → Xray (gomobile) reads the TUN fd, sockets protected
               · iOS: Swift plugin → NEPacketTunnelProvider extension → Xray (gomobile)
```

Several servers in one connection become a `leastPing` balancer with an observatory, so traffic
always takes the fastest working server and fails over automatically.

## Design

- **Palette:** warm charcoal + oat, plus one soft accent (clay by default; sage, sky and sand in
  Settings → Appearance). Tokens live in `src/styles/tokens.css`.
- **Type:** Bricolage Grotesque (one family with optical sizes), JetBrains Mono for IPs and logs.
- **Motion:** slow, soft easing (`cubic-bezier(0.16, 1, 0.3, 1)`), an organic "breathing"
  connect button, and an ordered-dither (8×8 Bayer) light field and skeleton loaders
  (`src/lib/dither.ts`, `src/components/Dither.tsx`). Respects *reduce motion*.

## Multi-tunnel bonding (experimental)

Opt in on a personal server first (see the server README). On macOS or Android,
select an individual Stealth+ profile in Expert mode. In Settings → Connection,
enable Multi-tunnel bonding and reconnect. Start a TCP download and check the
bonded count. This setting applies to one saved entry. To revert, switch
bonding off and reconnect.

To keep short exchanges responsive during uploads, enable Dynamic traffic
prioritisation on the same profile. One reconnect applies both switches. The
bonded count confirms that the relay accepted a transfer. The paced byte
counter shows how much upload traffic went through the shared rate controller.
Uploads may take longer. Neither switch changes the saved Adaptive connections
preference. Turning both off restores it on the next reconnect.

The first eligible stream probes three XHTTP pools. Before all three have joined,
other streams continue without bonding. After a failed join, new streams use
priority mode if enabled, otherwise regular Stealth+, until reconnect. Up to eight TCP sessions can
use the experiment at once. DNS on port 53 and UDP stay on their original path.

UB01 uses a random 32-byte session identifier and a lane index within each
encrypted stream. The peer sends UBOK on all three before the client consumes
application data. Each direction has its own 32-frame window, 16 KiB maximum
payload and big-endian uint32 sequence and length. Length zero is ordered FIN.
Length 0xffffffff acknowledges all frames before the specified sequence. The
first upload frame carries the VLESS port and address. A closed lane triggers
resending outstanding frames within the same session, with receiver deduplication.
A slow lane can still hold up delivery. Loss of all lanes ends the connection.
The client never retries an already submitted request as a new transfer.

Extra handshakes, data and battery use are possible. Three TCP connections
share the same physical network. Diagnostics group checks by session mode. A bonded session can also carry
unbonded streams.
