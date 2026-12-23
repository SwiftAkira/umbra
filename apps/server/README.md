# Umbra server

One script that installs a private, hard-to-block VPN server and then becomes the `umbra`
command for managing it.

```bash
curl -fsSL https://swiftakira.github.io/umbra/install.sh | sudo bash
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
sudo umbra latency status   show the listener's configured TCP unsent threshold
sudo umbra latency off      revert to the system default and restart
sudo umbra latency on       re-enable the 64 KiB threshold and restart
sudo umbra latency watch    sample queues, RTT and CPU for ten minutes
sudo umbra repair           rebuild config, restart
sudo umbra uninstall        remove everything
```

## Server update and latency

Run `sudo umbra update` over a management connection that survives a VPN restart.
The command fetches the published tool and pinned Xray release, keeps device
credentials and restarts Umbra. If the restart or listener checks fail, it
attempts to restore the previous engine and configuration. The management
script itself stays updated. Check with `sudo umbra version` and `sudo umbra status`.

On supported Linux kernels the shared Stealth and Stealth+ TCP listener defaults
to a 64 KiB TCP_NOTSENT_LOWAT threshold. It limits queued unsent bytes during
bulk downloads. It leaves congestion control, the system-wide queue settings,
Relay and Turbo unchanged. This can improve interactive requests sharing a
busy connection. It cannot prevent client-side or upstream congestion.
The off setting persists across updates and repairs.

The optional monitor uses Python 3 and iproute2. It prints aggregate statistics
for the configured TCP port every two seconds. No client addresses or traffic
contents are printed. RTT is the kernel's estimate to the immediate TCP peer.
RTO is a retransmission timer. The app's HTTPS checks include more of the path.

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

## Experimental Stealth+ bonding

On a personal Linux server with Python 3.9+ run these from SSH. Both update and enable restart Umbra. Have an alternate connection available.

~~~sh
sudo umbra update
sudo umbra bond on
sudo umbra bond status
~~~

Existing Stealth+ links work unchanged. The optional helper runs as umbra under systemd.
Keep TCP 48571 and 48572 local. Never forward them. A dedicated VLESS outbound
authenticates the local handoff for Stealth+ only. After joining the three streams
the helper sends the ordered stream into a separate authenticated VLESS inbound,
so Xray still applies its normal egress policies. No direct destination dial by
the helper. This mode is unavailable on fleet and onboarding servers.

Turn off the switch on the device and reconnect, then run `sudo umbra bond off` to
remove the helper and its local routes. The SSH service and keys are unchanged.
