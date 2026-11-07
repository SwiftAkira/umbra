<div align="center">

<img src="apps/client/public/icon.svg" width="88" alt="" />

# Umbra

**Your own private VPN, built for getting online from inside China.**<br/>
Run the server at home in one command. Connect from your phone or laptop with an app that's calm, quiet and actually nice to look at.

[Set up a server](docs/server-setup.md) · [Get the app](#get-the-app) · [How it gets through](docs/anti-censorship.md)

<br/>

<img src="docs/images/desktop.png" alt="Umbra on desktop: connected, with live download and upload speeds, a live traffic graph, session data, latency and the location websites see" width="860" />

</div>

<br/>

<table>
<tr>
<td width="50%"><img src="docs/images/mobile.png" alt="Umbra on a phone, connected" /></td>
<td width="50%"><img src="docs/images/desktop-usage.png" alt="Usage history with per-day bars" /></td>
</tr>
</table>

## Why Umbra

- **No company in the middle.** You run the server on your own computer at home (or a cloud server).
  Nobody else has your traffic, and there's no subscription.
- **Hard to block.** The server speaks three ways at once: **Stealth** (VLESS + REALITY + XTLS Vision),
  **Stealth+** (VLESS + XHTTP + REALITY) and **Turbo** (Hysteria2 + Salamander over UDP). The app
  always uses the fastest one that works and **switches automatically** when one gets blocked.
  [Why these three →](docs/anti-censorship.md)
- **Home IPs are hard to block.** China blocks servers mostly by IP range, and cloud/VPS
  ranges are hit first. A normal home connection is much less likely to end up on a list.
  [The trade-offs →](docs/server-setup.md#1-pick-where-your-server-lives)
- **Smart routing.** Chinese apps and sites (WeChat, Alipay, Taobao…) connect directly, so they stay fast and
  keep working. Everything else goes through your server.
- **Everything at a glance.** Live download/upload speed, a 90-second traffic graph, latency,
  data used per session/day/month, and the location websites see.
- **Discreet by design.** A neutral name, a soft clay accent instead of neon, and an option to hide your IP on screen.

## How it works

```
 your phone in China                                   your home (or a cloud server)
┌──────────────────┐   looks like a visit to a big   ┌─────────────────────────────┐
│ Umbra app        │   website / random UDP noise    │ Umbra server (Xray-core)    │
│  · Chinese sites ─┼──► direct                       │  :443 TCP  Stealth/Stealth+ │──► Instagram,
│  · everything    ─┼═════════════════════════════════►│  :443 UDP  Turbo            │    Google, …
│    else          │      Great Firewall              │                             │
└──────────────────┘                                  └─────────────────────────────┘
```

## Get started

<a id="set-up-a-server"></a>

### 1 · Set up your server (≈ 30 minutes, no coding)

On a computer running Ubuntu, Debian or Raspberry Pi OS:

```bash
curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
```

It prints three links and a QR code. If the server is at home, forward **TCP + UDP port 443** on your
router. **[Step-by-step guide →](docs/server-setup.md)**

<a id="get-the-app"></a>

### 2 · Get the app

| Platform | How |
| --- | --- |
| **macOS** | Download the `.dmg` from [Releases](https://github.com/SwiftAkira/umbra/releases) |
| **Windows** | Download the `.exe` installer from [Releases](https://github.com/SwiftAkira/umbra/releases) |
| **Android** | Sideload the `.apk` from [Releases](https://github.com/SwiftAkira/umbra/releases) ([how](docs/mobile.md#installing-the-apk)) |
| **iOS** | Build and sideload yourself, needs a paid Apple developer account ([why and how](docs/mobile.md#sideloading-on-ios-read-this-first)) |
| **Linux** | `.AppImage` / `.deb` from [Releases](https://github.com/SwiftAkira/umbra/releases) |

> **No release yet, or want the newest build?** Every push builds all the apps. Sign in to GitHub,
> open the latest green run under [Actions → Build apps](https://github.com/SwiftAkira/umbra/actions/workflows/build.yml),
> and download from **Artifacts** at the bottom of the page.

### 3 · Connect

Open Umbra → **Add a server** → paste the three links → tap the big button. That's it.

> **Before you travel:** install the app and import your links *before* you arrive in China, and test
> once on mobile data (not your home Wi-Fi).

## Project layout

This is a monorepo with a client and a server:

```
apps/
  client/                 the Umbra app: Tauri 2 + React + Motion
    src/                  UI (screens, components, stores, mock engine for browser preview)
    src-tauri/            desktop/mobile app shell
    tauri-plugin-vpn/     VPN engine: Rust (desktop) · Kotlin VpnService · Swift Packet Tunnel
    native/xraybridge/    Go wrapper that embeds Xray-core on Android & iOS (gomobile)
  server/
    install.sh            one-command installer + the `umbra` management tool
    test/e2e.sh           installs a server in a sandbox and tunnels through every protocol
packages/
  xray-config/            share-link parser + Xray config builder (shared, tested against real Xray)
docs/                     server guide, anti-censorship notes, mobile build guide
```

### Develop

```bash
pnpm install
pnpm dev                       # UI in your browser with a simulated VPN (try /?demo&connect)
pnpm --filter @umbra/client fetch-core   # download Xray + rule files for your platform
pnpm tauri dev                 # the real desktop app
pnpm test                      # unit tests
apps/server/test/e2e.sh        # full server ⇄ client tunnel test
```

Tech: [Tauri 2](https://tauri.app), React 19, [Motion](https://motion.dev), Zustand,
[Xray-core](https://github.com/XTLS/Xray-core) v26.10.31, Bricolage Grotesque.
See [apps/client/README.md](apps/client/README.md) and [docs/mobile.md](docs/mobile.md) for builds.

## License

Umbra is **free to use, modify and share for any noncommercial purpose** under the
[PolyForm Noncommercial License 1.0.0](LICENSE). **Selling it, or running it as a paid service, is
not allowed.** Third-party components keep their own licenses (see [NOTICE](NOTICE)), notably
Xray-core (MPL-2.0).

> Required Notice: Copyright (c) 2026 SwiftAkira (https://github.com/SwiftAkira/umbra)

<sub>Umbra is a privacy tool. Laws about VPNs and circumvention differ by country, and you're responsible for how you use it.
This project is not affiliated with Project X / XTLS.</sub>
