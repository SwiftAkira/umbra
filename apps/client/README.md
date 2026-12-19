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

`fetch-core` downloads the pinned Xray release (`v26.11.9`), [Loyalsoldier's](https://github.com/Loyalsoldier/v2ray-rules-dat)
China-tuned `geoip.dat`/`geosite.dat` (a pinned release too, `GEO_RELEASE` in the script) and, on Windows, [Wintun](https://www.wintun.net). Every file is
checked against its SHA-256. Use `--target <rust-triple>` to fetch for another platform (e.g. when
building a universal macOS app).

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
