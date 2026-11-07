<div align="center">

<img src="docs/images/banner.webp" alt="umbra: your own private VPN, built to get through" width="100%" />

<br/>

[![Build apps](https://github.com/SwiftAkira/umbra/actions/workflows/build.yml/badge.svg)](https://github.com/SwiftAkira/umbra/actions/workflows/build.yml)
[![CI](https://github.com/SwiftAkira/umbra/actions/workflows/ci.yml/badge.svg)](https://github.com/SwiftAkira/umbra/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SwiftAkira/umbra?color=de8a6a&label=release)](https://github.com/SwiftAkira/umbra/releases/latest)
[![License](https://img.shields.io/badge/license-free%20for%20personal%20use-de8a6a)](LICENSE.md)
[![Core](https://img.shields.io/badge/core-Xray%2026.10.31-3b3935)](https://github.com/XTLS/Xray-core)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20Android%20%C2%B7%20iOS-3b3935)](#get-the-app)
[![Stars](https://img.shields.io/github/stars/SwiftAkira/umbra?color=de8a6a)](https://github.com/SwiftAkira/umbra/stargazers)

**Your own private VPN, built to get through.**<br/>
Run the server at home in one command. Connect from your phone or laptop, even from inside China.

[**Website**](https://swiftakira.github.io/umbra/) &nbsp;·&nbsp; [**Set up a server**](docs/server-setup.md) &nbsp;·&nbsp; [**Get the app**](#get-the-app) &nbsp;·&nbsp; [**How it gets through**](docs/anti-censorship.md) &nbsp;·&nbsp; [**FAQ**](#faq)

<br/>

<img src="docs/images/demo.gif" alt="Umbra connecting: the moon slides across the sun into a total eclipse, the corona lights up, live speeds appear and websites now see Tokyo instead of Shanghai; then the servers and usage screens" width="100%" />

</div>

<br/>

## Why Umbra

<table>
<tr>
<td width="33%" valign="top">

### 🕶️ Hard to block
Your server speaks three disguises on one port: **Stealth** (VLESS + REALITY + Vision) looks like a visit to a big website, **Stealth+** (XHTTP) is real HTTP/2, and **Turbo** (Hysteria2 + Salamander) runs over UDP.

</td>
<td width="33%" valign="top">

### 🔀 Fails over by itself
Paste all three links and **Automatic** mode always uses the fastest one that works. If one gets blocked, traffic moves to the next before you notice.

</td>
<td width="33%" valign="top">

### 🏠 Yours, not a company's
No accounts, no subscription, nobody in the middle. The server runs on an old laptop, a Raspberry Pi or a cloud VPS, and installs with **one command**.

</td>
</tr>
<tr>
<td valign="top">

### 🧭 Made for China
Smart routing sends WeChat, Alipay and Taobao direct (fast, and they keep working) and everything else through your server. DNS can't be poisoned or leaked.

</td>
<td valign="top">

### 📈 Everything at a glance
Live download and upload speeds, a 90-second traffic graph, latency, data per session, day and month, and the location websites see.

</td>
<td valign="top">

### 🤫 Discreet by design
A neutral name, a calm low-glow look that doesn't light up a screen in public, and a switch to hide your IP for screenshots.

</td>
</tr>
</table>

<div align="center">
<img src="docs/images/phones.webp" alt="Umbra on three phones: the servers list with automatic failover, the eclipse home screen while protected, and usage history" width="100%" />
</div>

## Get started

<a id="set-up-a-server"></a>

### 1 · Set up your server

On any computer running Ubuntu, Debian or Raspberry Pi OS:

```bash
curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
```

Two minutes later it prints your connection links and a QR code. Running it at home? Forward **TCP + UDP port 443** on your router.

> [!TIP]
> **A home internet connection is the best place for your server.** China blocks cloud and VPS IP ranges first; a normal household IP is far less likely to end up on a list. The [interactive setup guide](https://swiftakira.github.io/umbra/setup/) walks you through it step by step and fills in the commands for you. The [written guide](docs/server-setup.md) has the same steps, plus CGNAT, dynamic IPs and troubleshooting.

<a id="get-the-app"></a>

### 2 · Get the app

| Platform | Download |
| --- | --- |
| **Android** | [**Umbra-Android.apk**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Android.apk) · [how to install](docs/mobile.md#installing-the-apk) |
| **macOS** | [**Apple silicon**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-macOS-AppleSilicon.dmg) (M1 and later) · [Intel](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-macOS-Intel.dmg) |
| **Windows** | [**Installer**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Windows-Setup.exe) · [.msi](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Windows.msi) |
| **Linux** | [**AppImage**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Linux.AppImage) · [.deb](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Linux.deb) |
| **iOS** | [Unsigned build](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-iOS-unsigned.ipa) to sign with your own Apple developer account ([why](docs/mobile.md#sideloading-on-ios-read-this-first)) |

All files, checksums and release notes: [latest release](https://github.com/SwiftAkira/umbra/releases/latest).

<a id="mac-not-opened"></a>

> [!IMPORTANT]
> **Mac says “Umbra Not Opened”?** The apps aren't notarized by Apple yet (that takes a paid developer account), so macOS blocks the first launch. To open it:
> 1. Click **Done** (not *Move to Bin*).
> 2. Open **System Settings → Privacy & Security**, scroll down to **Security** and click **Open Anyway** next to *“Umbra” was blocked*. The button only shows for about an hour after you tried to open the app.
> 3. Confirm with your password (and **Open Anyway** again if it asks). After that it opens normally.
>
> Comfortable with Terminal? This does the same in one go: `xattr -dr com.apple.quarantine /Applications/Umbra.app`
>
> **Windows** may show *Windows protected your PC*: click **More info → Run anyway**.

> [!NOTE]
> **Want the very latest?** Every push builds every app. Sign in to GitHub, open the newest green run under [Actions → Build apps](https://github.com/SwiftAkira/umbra/actions/workflows/build.yml) and download from **Artifacts** at the bottom.

### 3 · Connect

Open Umbra → **Add a server** → paste all three links → tap the big button. That's it.

> [!IMPORTANT]
> Install the app and import your links **before** you travel, and test once on mobile data (not your home Wi-Fi).

## How it works

```mermaid
flowchart LR
    A["📱 Umbra app<br/>in China"] -->|"WeChat, Alipay, Taobao…<br/>go direct"| CN["Chinese sites"]
    A ==>|"Stealth · Stealth+ · Turbo<br/>looks like ordinary web traffic"| G{{"Great Firewall"}}
    G ==> S["🏠 Your Umbra server<br/>Xray-core"]
    S --> W["🌍 Instagram, Google, …"]
```

| In the app | Protocol | Why it gets through |
| --- | --- | --- |
| **Stealth** | VLESS + REALITY + XTLS Vision · TCP 443 | Borrows a real website's TLS handshake; no "TLS inside TLS" fingerprint |
| **Stealth+** | VLESS + XHTTP + REALITY · same port | Genuinely HTTP/2, a different traffic shape than Stealth |
| **Turbo** | Hysteria2 + Salamander · UDP 443 | A different layer entirely; fast on lossy networks |

Everything runs inside one engine, [Xray-core](https://github.com/XTLS/Xray-core). The research behind these choices, with sources, is in [How Umbra gets through the Great Firewall](docs/anti-censorship.md).

## On the desktop

<table>
<tr>
<td width="50%"><img src="docs/images/desktop.webp" alt="Umbra on desktop, protected: the eclipse with live speeds, and a traffic graph beside it" /></td>
<td width="50%"><img src="docs/images/usage.webp" alt="Usage history with per-day halftone bars" /></td>
</tr>
</table>

## Umbra vs. the alternatives

| | **Umbra** | Commercial VPN | DIY Xray panel |
| --- | :---: | :---: | :---: |
| Built for use in China | ✅ | Hit or miss | ✅ |
| Who can see your traffic | Only you | The VPN company | Only you |
| Setup | One command + an app | Sign up | Hours of config |
| Automatic failover between protocols | ✅ | Rarely | Manual |
| Live stats, usage history | ✅ | Varies | ❌ |
| Cost | Free (your own computer) | $5–15 / month | VPS + your time |

## Roadmap

- [x] Desktop apps for macOS, Windows and Linux
- [x] Android app
- [x] One-command server with Stealth, Stealth+ and Turbo
- [x] Automatic failover, smart routing for China
- [x] Every app built and tested on every push
- [x] First release
- [ ] CDN fallback (XHTTP through Cloudflare) for when a server IP gets blocked
- [ ] Scan a QR code in the app
- [ ] Per-app routing on Android
- [ ] 中文 translation
- [ ] iOS via TestFlight

Ideas welcome: [open an issue](https://github.com/SwiftAkira/umbra/issues/new/choose).

## FAQ

<details>
<summary><b>Is it really free?</b></summary>

Yes, for personal and other noncommercial use: run your own server, use the apps, change the code, share it. Selling Umbra, running it as a paid service or using it in a business needs a commercial license from the author. [The license, in plain words](LICENSE.md).
</details>

<details>
<summary><b>Why run the server at home instead of a cloud server?</b></summary>

China blocks proxy servers mostly by IP address, and cloud/VPS ranges get hit first. A home connection looks like any other household. On symmetric fiber your home line won't be the bottleneck; on cable or DSL your *upload* speed sets the pace in China. [More in the guide](docs/server-setup.md#1-pick-where-your-server-lives).
</details>

<details>
<summary><b>Does it work on iPhone?</b></summary>

The iOS app builds, but iPhone VPN apps need Apple's Network Extension entitlement, which requires a paid Apple developer account to sign. Without one, your Umbra server's links also work in App Store clients that support VLESS/Hysteria2; the Turbo link is the most widely compatible. [Details](docs/mobile.md#sideloading-on-ios-read-this-first).
</details>

<details>
<summary><b>What if my server gets blocked?</b></summary>

Automatic mode switches to whichever method still works. If the IP itself is blocked, get a new IP from your provider (or restart your router if it's dynamic), run `sudo umbra address auto` and re-import. Two servers in different places is the best insurance.
</details>

<details>
<summary><b>Does it update itself?</b></summary>

On macOS, Windows and Linux, yes: it downloads new versions in the background and installs them when you quit, or right away with **Restart** in the sidebar. You can switch that off in Settings. On Android, install the new APK over the old one. [How updates work](docs/updates.md).
</details>

<details>
<summary><b>Does Umbra collect any data?</b></summary>

No accounts, no analytics, no telemetry. The app only talks to your own server, plus two public IP-lookup services (through your tunnel) to show which location websites see.
</details>

<details>
<summary><b>Is this legal?</b></summary>

Laws about VPNs and circumvention differ by country. You're responsible for how you use it. Umbra is a privacy tool.
</details>

## Under the hood

```
apps/
  client/                 the app: Tauri 2 + React + Motion, one codebase for 5 platforms
    src/                  UI, with a simulated engine so it runs in a plain browser
    src-tauri/            app shell
    tauri-plugin-vpn/     VPN engine: Rust (desktop) · Kotlin VpnService · Swift Packet Tunnel
    native/xraybridge/    Xray-core as a library for Android and iOS (gomobile)
  server/
    install.sh            the one-command installer, which then becomes the `umbra` tool
    test/e2e.sh           installs a server in a sandbox and tunnels through every protocol
  web/                    the website (GSAP + Lenis), deployed to GitHub Pages
packages/
  xray-config/            share-link parser + Xray config builder, validated against real Xray
docs/                     server guide · anti-censorship research · mobile builds
```

```bash
pnpm install
pnpm dev                    # the UI in your browser with a simulated VPN (try /?demo&connect)
pnpm web                    # the website at http://localhost:5180
pnpm tauri dev              # the real desktop app (run `pnpm fetch-core` once first)
pnpm test                   # unit tests; set XRAY_BIN to validate configs with real Xray
apps/server/test/e2e.sh     # full server ⇄ app tunnel test
```

Built with [Tauri 2](https://tauri.app), React 19, [Motion](https://motion.dev), Zustand and
[Xray-core](https://github.com/XTLS/Xray-core). See [CONTRIBUTING.md](CONTRIBUTING.md) to get involved.

## Star history

<a href="https://star-history.com/#SwiftAkira/umbra&Date">
  <img src="https://api.star-history.com/svg?repos=SwiftAkira/umbra&type=Date" alt="Star history" width="100%" />
</a>

## Thanks

[Project X / Xray-core](https://github.com/XTLS/Xray-core) for the engine and REALITY ·
[Loyalsoldier/v2ray-rules-dat](https://github.com/Loyalsoldier/v2ray-rules-dat) for the China routing lists ·
[GFW Report](https://gfw.report) and [net4people](https://github.com/net4people/bbs) for the research ·
[Tauri](https://tauri.app) and [Motion](https://motion.dev) for making a beautiful cross-platform app possible ·
[Bricolage Grotesque](https://fonts.google.com/specimen/Bricolage+Grotesque) for the type.

## License

Free for personal and other noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).
Selling Umbra, running it as a paid service or using it in a business needs a
[commercial license](LICENSE.md#commercial-licenses).
Third-party components keep their own licenses; see [NOTICE](NOTICE).

> Required Notice: Copyright (c) 2026 SwiftAkira (https://github.com/SwiftAkira/umbra)

<sub>Umbra is a privacy tool. Laws about VPNs and circumvention differ by country, and you're responsible for how you use it. Not affiliated with Project X / XTLS.</sub>
