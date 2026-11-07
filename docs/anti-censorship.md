# How Umbra gets through the Great Firewall

Notes on what works in mainland China (as of November 2026), what Umbra uses, and what to fall
back to. Sources are linked next to each claim. Peer-reviewed measurements and Xray maintainer
statements are the most trustworthy; anecdotes are marked as such.

## TL;DR: the fallback ladder

The server installer sets up rungs 1, 2 and 4 on a single port (443). The app imports them
as one group and **automatically** uses the fastest one that works (Xray's `leastPing`
balancer + observatory), so if one gets blocked, traffic just moves to the next.

| # | Method | Why | In Umbra |
| --- | --- | --- | --- |
| 1 | **VLESS + REALITY + XTLS Vision** (TCP 443) | Borrows a real website's TLS handshake; Vision removes the "TLS inside TLS" fingerprint. Still the most resilient common setup. | ✅ "Stealth" |
| 2 | **VLESS + XHTTP + REALITY** (same port) | Traffic really *is* HTTP/2, which is where the GFW's checks are heading. Different traffic shape from rung 1. | ✅ "Stealth+" |
| 3 | **VLESS + XHTTP + TLS via a CDN** (e.g. Cloudflare) | Survives your server's IP being blocked, because China won't block whole CDN ranges. Slow from China. | 🔜 planned (needs a domain) |
| 4 | **Hysteria2 + Salamander** (UDP 443) | Completely different layer (QUIC/UDP). Salamander makes packets look random, so there's no SNI to read. Would have survived the 2025 TCP/443 reset incident. | ✅ "Turbo" |
| 5 | **Rungs 1–2 on a second server** (different network) | Structural diversity beats any single trick. | ✅ add more servers |

All of these run inside **Xray-core**, so the app needs only one engine.

## What gets servers blocked

The main risk is **IP blocking, not protocol detection**.

- **March 2026 wave ("Two Sessions").** Lots of REALITY servers were blocked, but Xray's lead
  developer says REALITY itself wasn't the main cause. Many REALITY servers survived, and AnyTLS
  and NaiveProxy servers were hit even harder. Blocks clustered on IP ranges of popular proxy
  hosting providers, on implausible cover sites (e.g. `itunes.apple.com` on a cheap VPS) and on
  non-443 ports. [M] [t.me/projectXtls/1631](https://t.me/projectXtls/1631)
- **His risk heuristic**, admittedly speculative [M]
  ([t.me/projectXtls/1633](https://t.me/projectXtls/1633)):
  popular VPS host (+50), panel over plain HTTP (+50), server not blocking traffic back to China
  (+40), SSH logins from inside China (+30), obscure SNI / SNI not matching the server's network /
  non-443 port (+20), non-Chrome TLS fingerprint (+10). The GFW is moving toward checking whether
  traffic after the handshake looks like real HTTP/2.
- **Xray now warns about it.** Since v26.3.27, Xray prints warnings for Apple/iCloud cover
  sites and non-443 ports, and probes the cover site's TLS behavior at startup to close a
  detection gap. [M] [release notes](https://github.com/XTLS/Xray-core/releases/tag/v26.3.27)
- **User reports.** Hundreds of REALITY IPs blocked in March 2026 with "non-native" SNIs [A]
  ([#5758](https://github.com/XTLS/Xray-core/discussions/5758)). A Japanese VPS on a non-443 port
  blocked within 2 days in Oct 2026 [A] ([#7285](https://github.com/XTLS/Xray-core/issues/7285)).

**How Umbra responds:** port 443 always, a mainstream cover site that isn't Apple or behind a CDN
(chosen at random from a vetted list, so not every Umbra server looks alike), Chrome fingerprint,
the server blocks traffic to Chinese IPs, and the guide recommends a **home connection**
over popular VPS providers and warns against SSH from inside China.

## Known detection techniques

- **Fully encrypted traffic heuristic** (USENIX Security 2023). Looks at the first packet of a
  TCP connection. Traffic that starts like TLS or HTTP is exempt, so REALITY and XHTTP aren't
  affected; plain Shadowsocks is. It only targeted popular VPS ranges and left UDP alone. [P]
  [gfw.report](https://gfw.report/publications/usenixsecurity23/en/)
- **TLS-in-TLS detection.** Tunnelling a TLS handshake inside another TLS connection is detectable
  even with padding [P] ([USENIX Sec '24](https://www.usenix.org/conference/usenixsecurity24/presentation/xue)).
  Cross-layer round-trip times can fingerprint proxies in general [P]
  ([NDSS](https://www.ndss-symposium.org/ndss-paper/the-discriminative-power-of-cross-layer-rtts-in-fingerprinting-proxy-traffic)).
  XTLS Vision exists specifically to defeat the first; plain Trojan doesn't have it.
- **SNI-based QUIC blocking** (USENIX Security 2025). Since April 2024 the GFW decrypts QUIC
  Initial packets and blocks by SNI. [P] [gfw.report](https://gfw.report/publications/usenixsecurity25/en/)
  Hysteria2 with **Salamander** scrambles every packet, so there's no SNI to read.
- **20 August 2025: unconditional TCP/443 resets.** For about 74 minutes, every TCP connection on
  port 443 was reset regardless of content, whether REALITY, CDN or plain HTTPS. Other ports and UDP
  were fine. [P] [gfw.report](https://gfw.report/blog/gfw_unconditional_rst_20250820/en/)
  This is why Umbra always ships a **UDP** fallback.
- **UDP throttling.** Some Chinese ISPs throttle or block long-lived UDP flows, often per port. [M]
  [Hysteria docs](https://v2.hysteria.network/docs/advanced/Port-Hopping/). Port hopping helps.
  No systematic 2025–2026 measurements exist; mostly anecdotes.

## Other protocols, briefly

| Protocol | Status in China | In Xray? |
| --- | --- | --- |
| Trojan | TLS-in-TLS without Vision; mass-blocked in Oct 2022 [P] ([gfw.report](https://gfw.report/blog/blocking_of_tls_based_circumvention_tools/en/)) | yes (deprecated) |
| Shadowsocks-2022 | Random-looking first packet → target of the fully-encrypted heuristic | yes |
| VMess | Old and fingerprintable | yes (deprecated) |
| ShadowTLS v3 | Considered flawed by the community [A] | no |
| AnyTLS | Blocked "even harder" in March 2026 [M/A] | no |
| TUIC v5 | QUIC, same SNI/UDP exposure as Hysteria2 but no Salamander | no |
| NaiveProxy | Also hit in March 2026 [A] | no |
| WireGuard | Fixed handshake sizes, easily blocked [A] | yes (needs extra obfuscation) |
| VLESS Encryption (ML-KEM) | Not meant for direct bypass; useful **inside** a CDN path to hide the UUID [M] ([#5067](https://github.com/XTLS/Xray-core/pull/5067)) | yes |

The Umbra app can still import Trojan, VMess and Shadowsocks links (useful for existing
subscriptions), but the server only sets up the three methods above.

## Choosing a REALITY cover site

From the [REALITY docs](https://github.com/XTLS/REALITY) [M]:

- A real, foreign website with **TLS 1.3 and HTTP/2**, no redirect.
- Ideally on the same network as your server (hard for home servers; a mainstream site is the next best thing).
- **Never** a site behind Cloudflare/Fastly: your server would effectively proxy Cloudflare.
- Avoid Apple/iCloud (flagged by Xray since v26.3.27).
- Keep the Chrome fingerprint; Go's default TLS fingerprint is not allowed.

The installer tests a shortlist (`xray tls ping` + an HTTP/2 check) and picks one at random.

---

**Legend:** [P] peer-reviewed / GFW Report measurement · [M] Xray maintainer, official docs or
release notes · [A] anecdotal user report. Research compiled November 2026; this changes fast.
Check [net4people/bbs](https://github.com/net4people/bbs) and [gfw.report](https://gfw.report)
for the latest.
