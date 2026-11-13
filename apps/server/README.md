# Umbra server

One script that installs a private, hard-to-block VPN server and then becomes the `umbra`
command for managing it.

```bash
curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
```

**New to this? Follow the [interactive setup guide](https://swiftakira.github.io/umbra/setup/)** or the
[written one](../../docs/server-setup.md). They cover home vs. cloud, installing Ubuntu, router port
forwarding, CGNAT and dynamic IPs.

## What you get

| In the app | Protocol | Port |
| --- | --- | --- |
| Stealth | VLESS + REALITY + XTLS Vision | TCP 443 |
| Stealth+ | VLESS + XHTTP + REALITY (fallback on the same port) | TCP 443 |
| Turbo | Hysteria2 + Salamander, self-signed cert pinned in the link | UDP 443 |
| Turbo Hop *(after `umbra hop on`)* | The same, hopping to a new port every 10–30 s | UDP 20000–20255 |
| Relay *(after `umbra cdn on <name>`)* | VLESS + XHTTP + TLS through Cloudflare: works when the server's IP is blocked | TCP 2053 (only from Cloudflare) |

All three run in a single Xray-core process (`systemctl status umbra`). The server refuses
connections to private/home-network addresses, to Chinese IPs and BitTorrent.

## Commands

```
sudo umbra share [device]   link + QR code (default: me)
sudo umbra add <device>     new link for another device / person
sudo umbra remove <device>  revoke a device
sudo umbra list             devices
sudo umbra status           running? address? version?
sudo umbra doctor           checks the service, ports, public IP, CGNAT and config, and explains problems
sudo umbra address <host>   change the address in links (IP, domain or "auto")
sudo umbra hop on|off       port hopping for Turbo (forward UDP 20000-20255 too)
sudo umbra cdn on|off       a relay through Cloudflare (docs/server-setup.md, "a relay through Cloudflare")
sudo umbra logs             live log
sudo umbra update           update Xray + this tool
sudo umbra repair           rebuild config, restart
sudo umbra uninstall        remove everything
```

## Options

Set before running the installer, e.g. `curl … | sudo UMBRA_PORT=8443 bash`:

| Variable | Default | |
| --- | --- | --- |
| `UMBRA_PORT` | `443` | Listening port (TCP + UDP). Non-443 ports are easier to spot. |
| `UMBRA_ADDRESS` | detected public IP | Address or domain put into links |
| `UMBRA_NAME` | `Home` | Server name shown in the app |
| `UMBRA_TARGET` | random from a vetted list | REALITY cover site |
| `UMBRA_HOP_PORTS` | off | UDP range for port hopping, e.g. `20000-20255` (same as `umbra hop on`) |
| `UMBRA_NONINTERACTIVE` | `0` | `1` = never ask questions |
| `UMBRA_INSTALLER_SHA256` | not checked | SHA-256 the tool must have when it downloads itself (`curl … \| bash`, `umbra update`); anything else is refused |

Files: `/usr/local/etc/umbra` (config, keys, devices; private) and `/usr/local/lib/umbra` (Xray).

## Testing

`test/e2e.sh` runs the real installer in a sandbox, starts the server it generated, turns its
links into client configs with the app's own code, and downloads a file through every protocol:

```
✓ Stealth: 3 MB through the tunnel
✓ Stealthplus: 3 MB through the tunnel
✓ Turbo: 3 MB through the tunnel
✓ automatic: 3 MB through the tunnel
```
