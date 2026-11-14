<div align="center">

# Umbra

**Your own private VPN, built to get through.**<br/>
Run the server at home in one command. Connect from your phone or laptop, even from inside China.

[**Website**](https://swiftakira.github.io/umbra/) &nbsp;·&nbsp; [**Set up a server**](https://swiftakira.github.io/umbra/setup/) &nbsp;·&nbsp; [**Get the app**](#get-the-app) &nbsp;·&nbsp; [**How it gets through**](docs/anti-censorship.md)

<br/><br/>

<img src="docs/images/phones.webp" alt="Umbra on three phones: the servers list with automatic failover, the eclipse home screen while protected, and usage history" width="100%" />

</div>

This is Umbra's public home on GitHub: every release of the apps, the guides, and a place to
report problems. The source code isn't published.

## Set up your server

On any computer running Ubuntu, Debian or Raspberry Pi OS:

```bash
curl -fsSL https://swiftakira.github.io/umbra/install.sh | sudo bash
```

Two minutes later it prints your connection links and a QR code. Running it at home? Forward
**TCP + UDP port 443** on your router: the [setup guide](https://swiftakira.github.io/umbra/setup/)
shows how, router by router. Everything the server can do is in
[docs/server-setup.md](docs/server-setup.md).

## Get the app

| Platform | Download |
| --- | --- |
| **Android** | [**Umbra-Android.apk**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Android.apk) · [how to install](docs/mobile.md#installing-the-apk) |
| **macOS** | [**Apple silicon**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-macOS-AppleSilicon.dmg) (M1 and later) · [Intel](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-macOS-Intel.dmg) |
| **Windows** | [**Installer**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Windows-Setup.exe) · [.msi](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Windows.msi) |
| **Linux** | [**AppImage**](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Linux.AppImage) · [.deb](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-Linux.deb) |
| **iOS** | [Unsigned build](https://github.com/SwiftAkira/umbra/releases/latest/download/Umbra-iOS-unsigned.ipa) to sign with your own Apple developer account ([why](docs/mobile.md#sideloading-on-ios-read-this-first)) |

All files, checksums and release notes: [latest release](https://github.com/SwiftAkira/umbra/releases/latest).
Once installed, the apps update themselves.

> [!IMPORTANT]
> **Mac says “Umbra Not Opened”?** The apps aren't notarized by Apple yet, so macOS blocks the
> first launch. Click **Done**, open **System Settings → Privacy & Security**, scroll down to
> **Security** and click **Open Anyway** next to *“Umbra” was blocked*.
>
> **Windows** may show *Windows protected your PC*: click **More info → Run anyway**.

## Connect

Open Umbra → **Add a server** → paste all three links → tap the big button.

> [!IMPORTANT]
> Install the app and import your links **before** you travel, and test once on mobile data
> (not your home Wi-Fi).

## Guides

- [Setting up a server](docs/server-setup.md): the installer, your router, the `umbra` command, the relay through Cloudflare
- [Phones](docs/mobile.md): installing on Android, and what's possible on iPhone
- [How Umbra gets through](docs/anti-censorship.md): what the firewall looks for and what Umbra does about it
- [What changed in each version](CHANGELOG.md)

## Problems and ideas

Open an [issue](https://github.com/SwiftAkira/umbra/issues). Never post share links
(`vless://…`, `hysteria2://…`), account numbers or your server's address: anyone who has them can
use your server or your account.

Found a security problem? Please don't open an issue: [report it privately](SECURITY.md).

## License

Free for personal use under [PolyForm Noncommercial 1.0.0](LICENSE.md). Umbra is built on
[Xray-core](https://github.com/XTLS/Xray-core); see [NOTICE](NOTICE).
