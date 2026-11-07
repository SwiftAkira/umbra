# Set up your Umbra server

This guide takes you from "I have an old laptop" to "Instagram works in China" in about 30 minutes.
You don't need to be a developer. If you can copy and paste, you can do this.

> **The short version:** put Ubuntu on a computer that stays on, run **one command**, forward
> **one port** on your router, and paste the link it gives you into the Umbra app.

---

## Contents

1. [Pick where your server lives](#1-pick-where-your-server-lives) (home vs. cloud)
2. [Install Ubuntu](#2-install-ubuntu)
3. [Run the installer](#3-run-the-installer)
4. [Open the door on your router](#4-open-the-door-on-your-router)
5. [Add it to the app](#5-add-it-to-the-app)
6. [Test it before you travel](#6-test-it-before-you-travel)
7. [If your home IP address changes](#7-if-your-home-ip-address-changes-dynamic-ip)
8. [Add family and friends](#8-add-family-and-friends)
9. [Keep it healthy](#9-keep-it-healthy)
10. [Troubleshooting](#10-troubleshooting)
11. [Staying under the radar](#11-staying-under-the-radar)

---

## 1. Pick where your server lives

Your server is the computer your phone talks to from China. Websites will think you are wherever it is.

### ⭐ Recommended: at home, on your own internet connection

China blocks proxy servers mostly by **IP address**, and it goes after the address ranges of
cloud and VPS providers first: those are well known and full of other VPN servers. In the
March 2026 blocking wave, blocked servers clustered on popular VPS providers
([details](anti-censorship.md#what-gets-servers-blocked)).

A **home (residential) internet connection** looks like an ordinary household. It's on no list of
"server" addresses, so it is **much less likely to get blocked**. Bonus: Instagram, banks and
streaming apps see a normal home connection from your country, not a data center.

**What about speed?** When you're in China, everything you download comes *up* from your home
connection, so your home **upload** speed is what counts, not the advertised download speed.

- **Fiber** (common across much of Europe and East Asia) is usually **symmetric**: a 1 Gbit/s plan
  uploads at 1 Gbit/s too. Your home line won't be the limit.
- **Cable and DSL** are usually **asymmetric**: upload is often only a tenth of download. That can
  be the bottleneck, so check yours at [speedtest.net](https://www.speedtest.net) and look at **Upload**.

| Home connection | Typical upload | What it feels like in China |
| --- | --- | --- |
| Fiber, symmetric (e.g. 1000/1000) | 300–1000 Mbit/s | Limited only by the route into China (see below) |
| Cable (e.g. 1000/100 or 500/40) | 40–100 Mbit/s | Great for social media and HD video |
| DSL / older plans (e.g. 50/10) | 5–10 Mbit/s | Messaging and browsing; video may buffer |

With a fast home line, the real limit is the **international link into China**. It gets congested
in the evenings (China time), so expect tens of Mbit/s at peak hours and much more off-peak, whatever
your plan. **Turbo** (Hysteria2) copes best with those congested links. Distance adds a little delay
(Europe → China is ~200–300 ms vs. ~50–100 ms from Japan), which you'll hardly notice on Instagram
or messaging.

**Home server checklist**

- [ ] A computer that can stay on 24/7. An old laptop, a mini PC or a **Raspberry Pi 4/5** all work.
  Use a wired (Ethernet) connection if you can.
- [ ] Your internet has a **public IP address** (most do; see [CGNAT](#cgnat-the-one-thing-that-can-stop-a-home-server)).
- [ ] You can log into your **router** (the password is often on a sticker on the router).

### Alternative: a cloud server (VPS)

A small Linux server from a cloud provider (~$5/month). It's faster to set up (no router step)
and often faster in China if it's in Tokyo, Seoul, Singapore or Hong Kong. But it's **more likely
to get blocked**, especially on popular, cheap VPS brands. If you go this way, pick a less popular
provider and expect that you may need to move to a new IP now and then. The installer works the same.

> **Best of both:** set up two servers (say, home + a friend's home, or home + VPS) and add both
> to the app. Automatic mode always uses whichever works best.

---

## 2. Install Ubuntu

Umbra's installer runs on **Ubuntu 22.04 / 24.04**, **Debian 11 / 12** and **Raspberry Pi OS** (64-bit recommended).

**On a PC or laptop**

1. Download **Ubuntu Server 24.04 LTS** from [ubuntu.com/download/server](https://ubuntu.com/download/server).
2. Write it to a USB stick with [balenaEtcher](https://etcher.balena.io).
3. Boot the computer from the USB stick and follow the installer. When asked, tick
   **"Install OpenSSH server"**. That lets you control it from your own laptop later.
4. Remember the **username** and **password** you choose.

**On a Raspberry Pi**

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your laptop.
2. Choose **Raspberry Pi OS Lite (64-bit)**, click the ⚙️ settings, set a username/password and
   **enable SSH**. Write the SD card, put it in the Pi, plug in Ethernet and power.

**Connect to it from your laptop** (optional, but copy-paste is easier). Open *Terminal* (Mac) or
*PowerShell* (Windows):

```bash
ssh yourname@<the server's local IP>
```

You can find the local IP in your router's list of devices, or by typing `hostname -I` on the server.

---

## 3. Run the installer

Copy this, paste it into the server's terminal and press Enter:

```bash
curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
```

It will ask two things:

1. **A name for this server**: shown in the app, e.g. `Home` or `Amsterdam`.
2. **An address**: just press Enter to use your public IP. (Got a domain name? Type it here.
   See [section 7](#7-if-your-home-ip-address-changes-dynamic-ip).)

About two minutes later you'll see **three links and a QR code**. That's your key to the server.
Keep this window open for step 5.

<details>
<summary>What the installer actually does (for the curious)</summary>

- Downloads [Xray-core](https://github.com/XTLS/Xray-core) (checksum-verified) and installs it as a
  service called `umbra` that starts automatically.
- Creates fresh encryption keys that never leave your server, except inside your links.
- Picks a well-known "cover" website. To anyone watching, your connection looks like a visit to it.
- Sets up three ways in, all on port 443:
  - **Stealth**: VLESS + REALITY + XTLS Vision over TCP. The main one.
  - **Stealth+**: VLESS + XHTTP + REALITY on the same port. Real HTTP/2 traffic, a backup.
  - **Turbo**: Hysteria2 with Salamander obfuscation over UDP. Fast on bad networks, and it still
    works if TCP port 443 is disturbed.
- Blocks connections from the server to your home network (so a leaked link can't reach your
  other devices), to Chinese IPs, and BitTorrent.
- Turns on BBR (faster TCP) and opens port 443 in the local firewall if one is active.

Everything lives in `/usr/local/etc/umbra` and `/usr/local/lib/umbra`. `sudo umbra uninstall`
removes it all.
</details>

---

## 4. Open the door on your router

*(Skip this if your server is a cloud VPS.)*

Right now your router doesn't know that connections from the internet should go to your server.
You tell it with **port forwarding**. The installer printed your server's local IP, e.g.
`192.168.1.50`.

1. Open your router's admin page in a browser. Usually it's
   [http://192.168.1.1](http://192.168.1.1) or [http://192.168.0.1](http://192.168.0.1)
   (check the sticker on the router).
2. Log in. The password is often on the same sticker.
3. Find **Port Forwarding**. Depending on the brand it may be called *Virtual Server*, *NAT*,
   *Applications & Gaming* or *Port Mapping*.
4. Add **two rules** (or one rule with protocol "Both / TCP+UDP"):

   | Name | Protocol | External port | Internal IP | Internal port |
   | --- | --- | --- | --- | --- |
   | umbra | **TCP** | 443 | 192.168.1.50 | 443 |
   | umbra-udp | **UDP** | 443 | 192.168.1.50 | 443 |

5. While you're there, give the server a **fixed local IP**. Look for *DHCP reservation* /
   *Static lease* / *Address reservation* and pin it to the server, so the rule keeps working after
   a reboot.

Then on the server, run:

```bash
sudo umbra doctor
```

### CGNAT: the one thing that can stop a home server

Some internet providers share one public IP between many customers ("CGNAT"). Port forwarding
can't work then. To check, compare the **WAN / Internet IP** shown in your router with your
public IP at [whatismyip.com](https://www.whatismyip.com). If they're different, or the router shows
something starting with `100.64`–`100.127`, you're behind CGNAT. Options:

- Ask your provider for a **public IPv4 address**. Often free or a few euros a month, just call.
- Use a cloud VPS instead (see section 1).

---

## 5. Add it to the app

1. Install Umbra on your phone or computer ([downloads](../README.md#get-the-app)).
2. Open **Umbra → Add a server → Paste from clipboard**.
3. Paste **all three links at once**. The app adds them as one group and uses
   **Automatic** mode: the fastest one that works, switching by itself if one gets blocked.

**Getting the links onto your phone safely**

- Easiest: scan the QR code with your phone's camera, then copy the text and paste it into Umbra.
- Or show them again any time with `sudo umbra share`, and send them to yourself through something
  end-to-end encrypted. Don't post them anywhere public: **anyone with the links can use your server.**

Each device should get its own link (see [section 8](#8-add-family-and-friends)) so you can revoke one without touching the others.

---

## 6. Test it before you travel

Do this at home, **not** on your home Wi-Fi (many routers can't loop back to themselves):

1. Turn off Wi-Fi on your phone, so you're on mobile data.
2. Open Umbra and tap the big button. It should say **Protected** within a few seconds.
3. The "Websites see you in" card should show your home city.
4. Open a browser and visit any website.

If it doesn't connect, run `sudo umbra doctor` on the server and see [Troubleshooting](#10-troubleshooting).

> Install the app and import your links **before** you go to China: the app stores and downloads
> can be hard to reach from there.

---

## 7. If your home IP address changes (dynamic IP)

Most home connections get a new public IP now and then (often after a router restart). Your links
contain the IP, so they'd stop working.

**Quick fix:** run this on the server and re-import the links in the app:

```bash
sudo umbra address auto
```

**Permanent fix:** give your server a **name** that always points to your current IP (dynamic DNS):

- **Your own domain** (most reliable from China): buy a cheap domain, put its DNS at a provider
  with an API (e.g. Cloudflare, *DNS only*, grey cloud), and run a small DDNS updater on the server
  (e.g. [`ddclient`](https://ddclient.net)). Then: `sudo umbra address home.yourdomain.com`.
- **Free DDNS** like [DuckDNS](https://www.duckdns.org) also works and is easier, but some free DDNS
  domains are unreliable inside China. Keep the IP-based link as a backup.

Many routers have built-in DDNS (look for *DDNS* in the router settings), which is the easiest option of all.

---

## 8. Add family and friends

```bash
sudo umbra add moms-phone     # prints links + QR for a new device
sudo umbra list               # see all devices
sudo umbra remove moms-phone  # instantly revoke that device
```

Remember: everyone you add uses **your home upload speed**.

---

## 9. Keep it healthy

```bash
sudo umbra update    # newest pinned Xray + this tool (do this every month or two)
sudo umbra status    # is it running?
sudo umbra logs      # live log, Ctrl+C to quit
```

Also keep Ubuntu itself updated: `sudo apt update && sudo apt upgrade`, or turn on automatic
security updates with `sudo apt install unattended-upgrades`.

The server restarts Umbra automatically after a reboot or power cut.

---

## 10. Troubleshooting

| What you see | What to do |
| --- | --- |
| App says *Couldn't connect* / times out | `sudo umbra doctor` on the server. Most often: port forwarding (step 4) or the public IP changed (step 7). |
| Works on home Wi-Fi but not on mobile data | Port forwarding isn't set up, or you're behind CGNAT (step 4). |
| Works on mobile data but not on home Wi-Fi | Normal: many routers can't loop back. It will work everywhere else. |
| Stealth stopped working in China, Turbo still works | Normal during blocking waves. Automatic mode already switched for you. |
| Nothing works in China at all | Your IP may be blocked. Ask your provider for a new IP (or restart the router if your IP is dynamic), then `sudo umbra address auto` and re-import. A second server is the best insurance. |
| Slow in China | Evenings in China are congested on every route; try the *Turbo* server in the app. On cable/DSL, check your home **upload** speed (section 1). |
| `Port 443 is already used by another program` | Something else (usually a web server) uses 443. Stop it, or install with `UMBRA_PORT=8443` (non-443 ports are a bit easier to spot). |
| `sudo: umbra: command not found` | Run the install command again; it's safe to repeat. |

Still stuck? [Open an issue](https://github.com/SwiftAkira/umbra/issues) with the output of
`sudo umbra doctor` (it never prints your keys).

---

## 11. Staying under the radar

- **Don't log into your server over SSH from inside China.** Connect to Umbra first, then SSH.
- **Don't share your links publicly.** One server, a few trusted people.
- **Expect waves.** Blocking gets stricter around sensitive dates (early March, October). A second
  server is the best insurance.
- **Keep the defaults.** Port 443, a big cover website and a Chrome fingerprint are the least
  suspicious combination. The [anti-censorship notes](anti-censorship.md) explain why.

---

<sub>Using circumvention tools may be restricted where you are. You're responsible for how you use
this software. See the [license](../LICENSE.md).</sub>
