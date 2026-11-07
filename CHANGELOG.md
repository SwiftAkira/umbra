# Changelog

What changed in each Umbra release. Versions follow [semantic versioning](https://semver.org).

## [0.1.0] - 2026-11-07

The first release: your own private VPN, built to get through the Great Firewall.

### Server

- One command installs everything on Ubuntu, Debian or Raspberry Pi OS and prints your links with a QR code
- Three ways in on one port: **Stealth** (VLESS + REALITY + Vision), **Stealth+** (XHTTP over REALITY) and **Turbo** (Hysteria2 + Salamander over UDP)
- The `umbra` tool adds and removes devices, shares links, explains problems (`umbra doctor`), updates and repairs
- Refuses connections to your home network, Chinese IPs and BitTorrent out of the box

### Apps

- macOS, Windows, Linux and Android, plus an unsigned iOS build for your own developer account
- **Automatic** mode uses the fastest server that works and moves traffic over if one gets blocked
- Smart routing for China: WeChat, Alipay and Taobao go direct, and DNS can't be poisoned or leaked
- Live download and upload speeds, a 90-second traffic graph, latency, usage per session, day and month, and the location websites see
- On desktop, protect just apps and browsers (system proxy) or the whole device
- Four calm accent colours, and a switch that hides your IP for screenshots

### Under the hood

- Xray-core 26.10.31 in the server and every app
- Every app is built and tested on every push; the Android app is signed with a permanent key, so updates install over it

[0.1.0]: https://github.com/SwiftAkira/umbra/releases/tag/v0.1.0
