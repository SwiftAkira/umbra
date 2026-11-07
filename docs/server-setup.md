# Set up your Umbra server

This guide takes you from "I have an old laptop" to "Instagram works in China" in about 30 minutes.
You don't need to be a developer. If you can copy and paste, you can do this.

> **The short version:** put Ubuntu on a computer that stays on, run **one command**, forward
> **one port** on your router, and paste the links it gives you into the Umbra app.
>
> Prefer clicking through it? The [interactive guide on the website](https://swiftakira.github.io/umbra/setup/)
> walks you through the same steps and fills in the commands for you.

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
provider and expect that you may need to move to a new IP now and then. Choose **Ubuntu** when you
create it; the installer works the same. Many providers also have their own firewall in the web
dashboard (*Security group*, *Firewall*, *Security list*): open **TCP 443** and **UDP 443** there.

> **Best of both:** set up two servers (say, home + a friend's home, or home + VPS) and add both
> to the app. Automatic mode always uses whichever works best.

---

## 2. Install Ubuntu

Umbra's installer runs on **Ubuntu 22.04 or newer**, **Debian 11 or newer** and **Raspberry Pi OS**
(64-bit recommended), on any Intel/AMD or ARM computer. *(Skip this step on a cloud server: it
comes with Ubuntu.)*

**On a PC or laptop**

1. Download the latest **Ubuntu Server LTS** from [ubuntu.com/download/server](https://ubuntu.com/download/server).
2. Write it to a USB stick with [balenaEtcher](https://etcher.balena.io).
3. Plug the USB stick into the computer, turn it on and open its boot menu (usually by tapping
   **F12**, **F11**, **F10** or **Esc** right after power-on). Pick the USB stick and follow the installer.
   Ubuntu replaces whatever is on the computer, so copy off anything you want to keep first.
4. When it asks about SSH, tick **"Install OpenSSH server"**. That lets you control the server from
   your own laptop later.
5. Remember the **username** and **password** you choose.

**On a Raspberry Pi**

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your laptop.
2. Choose your Pi model, then **Raspberry Pi OS Lite (64-bit)**, then your SD card.
3. When Imager offers to **customise** the OS (called *OS customisation* or *Edit settings*,
   depending on the version), set a username and password and **turn on SSH**.
4. Write the SD card, put it in the Pi, plug in Ethernet and power.

**Make it stay on**

- **Laptop:** keep it plugged in and stop it from sleeping when the lid is closed:

  ```bash
  sudo mkdir -p /etc/systemd/logind.conf.d
  printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\n' | sudo tee /etc/systemd/logind.conf.d/lid.conf
  sudo systemctl restart systemd-logind
  ```

- **Any PC:** look in its BIOS/UEFI settings for *Restore on AC power loss* (or *Power on after
  power failure*) and set it to **On**, so it starts by itself after a power cut. A Raspberry Pi
  always does this.

**Connect to it from your laptop** (recommended: copying and pasting is much easier). Open
*Terminal* (Mac) or *PowerShell* (Windows) on your laptop and type:

```bash
ssh yourname@<the server's local IP>
```

Type `yes` the first time, then your password (it stays invisible while you type). You can find the
local IP in your router's list of devices, or by typing `hostname -I` on the server itself (the
first number, e.g. `192.168.1.50`).

---

## 3. Run the installer

Copy this, paste it into the server's terminal and press Enter:

```bash
curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
```

It asks for your password once, then two questions:

1. **A name for this server**: shown in the app, e.g. `Home` or `Amsterdam`. Enter keeps `Home`.
2. **An address**: just press Enter to use your public IP. (Got a domain name? Type it here.
   See [section 7](#7-if-your-home-ip-address-changes-dynamic-ip).)

About two minutes later you'll see **three links and a QR code**. That's your key to the server.

On a home server you'll also see this. It's expected, and it's the next step:

```
! This computer is behind a router. One more step on your router:
    forward TCP 443 and UDP 443 to 192.168.1.50
```

Write down that local IP (`192.168.1.50` here; yours will differ). You need it in step 4.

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
- Installs the `umbra` command you'll use to manage it.

Everything lives in `/usr/local/etc/umbra` and `/usr/local/lib/umbra`. `sudo umbra uninstall`
removes it all. Running the installer again is safe: it keeps your keys and devices.
</details>

---

## 4. Open the door on your router

*(Cloud server? Skip this. Just make sure TCP and UDP 443 are open in your provider's firewall.)*

Right now your router doesn't know that connections from the internet should go to your server.
You tell it with **port forwarding**. Use the local IP the installer printed in step 3, e.g.
`192.168.1.50`.

1. Open your router's admin page in a browser. Usually it's
   [http://192.168.1.1](http://192.168.1.1) or [http://192.168.0.1](http://192.168.0.1)
   (check the sticker on the router).
2. Log in. The password is often on the same sticker.
3. Find **Port Forwarding**. Depending on the brand it may be called *Virtual Server*, *NAT*,
   *Applications & Gaming* or *Port Mapping*, often under *Advanced*.
4. Add **two rules** (or one rule with protocol "Both / TCP+UDP"):

   | Name | Protocol | External port | Internal IP | Internal port |
   | --- | --- | --- | --- | --- |
   | umbra | **TCP** | 443 | 192.168.1.50 | 443 |
   | umbra-udp | **UDP** | 443 | 192.168.1.50 | 443 |

5. While you're there, give the server a **fixed local IP**. Look for *DHCP reservation* /
   *Static lease* / *Address reservation* and pin it to the server, so the rule keeps working after
   a reboot.

Then, on the server, run:

```bash
sudo umbra doctor
```

It checks the server side: the service, the ports, your public IP and CGNAT (below). It can't see
your router from the outside, so the real proof is the test in [step 6](#6-test-it-before-you-travel).

### CGNAT: the one thing that can stop a home server

Some internet providers share one public IP between many customers ("CGNAT"). Port forwarding
can't work then. `sudo umbra doctor` looks for it and tells you. To check by hand, compare the
**WAN / Internet IP** shown in your router with your public IP at
[whatismyip.com](https://www.whatismyip.com). If they're different, or the router's starts with
`100.64` to `100.127`, you're behind CGNAT. Options:

- Ask your provider for a **public IPv4 address**. Often free or a few euros a month, just call.
- Use a cloud VPS instead (see section 1).

---

## 5. Add it to the app

1. Install Umbra on your phone or computer ([downloads](../README.md#2--get-the-app)).
2. Get the three links onto that device:
   - **Easiest:** in your SSH window on the laptop, select all three lines and copy them. Send them
     to yourself through something end-to-end encrypted (e.g. Signal's *Note to Self*, or AirDrop).
   - **Or scan the QR code** with your phone's camera (or any QR app) and copy the text it shows.
   - Lost the window? `sudo umbra share` shows them again.
3. Copy all three links, open Umbra and tap **Add your server** (or **Add** on the *Servers* tab).
4. Tap **Paste from clipboard**. If that doesn't work, paste into the box and tap **Add server**.

The app says **"3 servers added. Automatic mode will use the fastest one."** You'll see them as
*Home · Stealth*, *Home · Stealth+* and *Home · Turbo*. Leave **Automatic** selected: it uses the
fastest one that works and switches by itself if one gets blocked.

**Anyone with the links can use your server**, so treat them like a password: don't post them
anywhere public. Each device should get its own link (see [section 8](#8-add-family-and-friends))
so you can revoke one without touching the others.

---

## 6. Test it before you travel

Do this at home, but **not on your home Wi-Fi** (many routers can't loop back to themselves):

1. Turn off Wi-Fi on your phone, so you're on mobile data.
2. Open Umbra and tap the big button. It should say **Protected** within a few seconds.
3. Wait about 15 seconds. It should **stay** on *Protected*, with a latency number under the
   server name. If it switches to **Server not answering**, your phone can't reach the server:
   check port forwarding and CGNAT (step 4).
4. The **Websites see you in** card should show your home city.
5. Open a browser and visit any website.

If it doesn't connect, run `sudo umbra doctor` on the server and see [Troubleshooting](#10-troubleshooting).

> Install the app and import your links **before** you go to China: app stores and GitHub can be
> hard to reach from there.

---

## 7. If your home IP address changes (dynamic IP)

Most home connections get a new public IP now and then (often after a router restart). Your links
contain the IP, so they'd stop working. `sudo umbra doctor` tells you when this happened.

**Quick fix:** run this on the server:

```bash
sudo umbra address auto
```

It prints new links. In the app, remove the old ones (*Servers* → tap a server → **Remove server**)
and paste the new ones.

**Permanent fix:** give your server a **name** that always points to your current IP (dynamic DNS):

- **Your router** may have it built in: look for *DDNS* in the router settings. The easiest option.
- **Your own domain** (most reliable from China): buy a cheap domain, put its DNS at a provider
  with an API (e.g. Cloudflare, *DNS only*, grey cloud), and run a small DDNS updater on the server
  (e.g. [`ddclient`](https://ddclient.net)).
- **Free DDNS** like [DuckDNS](https://www.duckdns.org) also works and is easier, but some free DDNS
  domains are unreliable inside China. Keep the IP-based link as a backup.

Then point your links at the name, e.g. `sudo umbra address home.yourdomain.com`, and re-import
them once. From then on, IP changes no longer matter.

---

## 8. Add family and friends

```bash
sudo umbra add moms-phone     # prints links + QR for a new device
sudo umbra list               # see all devices
sudo umbra share moms-phone   # show a device's links again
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

Also keep Ubuntu itself updated: `sudo apt update && sudo apt upgrade`. Ubuntu installs security
updates automatically by default; on Debian or Raspberry Pi OS, turn that on with
`sudo apt install unattended-upgrades`.

The server restarts Umbra automatically after a reboot or power cut.

---

## 10. Troubleshooting

| What you see | What to do |
| --- | --- |
| App says *Server not answering* | The app is connected but nothing reaches your server. On mobile data: check port forwarding and CGNAT (step 4), and that the server is on. On your home Wi-Fi: that's normal, see below. |
| App says *Couldn't connect* | `sudo umbra doctor` on the server. Most often: port forwarding (step 4) or the public IP changed (step 7). |
| Works on home Wi-Fi but not on mobile data | Port forwarding isn't set up, or you're behind CGNAT (step 4). |
| Works on mobile data but not on home Wi-Fi | Normal: many routers can't loop back. It will work everywhere else. |
| Doesn't work on a hotel, school or office Wi-Fi | Some networks block it or keep devices apart. Try mobile data to be sure your server is fine. |
| Stealth stopped working in China, Turbo still works | Normal during blocking waves. Automatic mode already switched for you. |
| Nothing works in China at all | Your IP may be blocked. Ask your provider for a new IP (or restart the router if your IP is dynamic), then `sudo umbra address auto` and re-import. A second server is the best insurance. |
| Slow in China | Evenings in China are congested on every route; try the *Turbo* server in the app. On cable/DSL, check your home **upload** speed (section 1). |
| `Port 443 is already used by another program` | Something else (usually a web server like nginx or apache) uses 443. Stop it, or install on another port (a bit easier to spot): `curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh \| sudo UMBRA_PORT=8443 bash`. Then forward 8443 instead of 443 in step 4. |
| `This installer supports Ubuntu, Debian and Raspberry Pi OS` | Your server runs another Linux. Reinstall it with Ubuntu (step 2). |
| `sudo: umbra: command not found` | Run the install command again; it's safe to repeat. |

Still stuck? [Open an issue](https://github.com/SwiftAkira/umbra/issues) with the output of
`sudo umbra doctor` (it never prints your keys).

---

## 11. Staying under the radar

- **Set everything up before you leave.** Logging into your server over SSH from inside China
  draws attention to its IP, and Umbra deliberately can't reach your home network. If something
  needs fixing, ask someone at home; the usual fixes are one command each.
- **Don't share your links publicly.** One server, a few trusted people.
- **Expect waves.** Blocking gets stricter around sensitive dates (early March, October). A second
  server is the best insurance.
- **Keep the defaults.** Port 443, a big cover website and a Chrome fingerprint are the least
  suspicious combination. The [anti-censorship notes](anti-censorship.md) explain why.

---

<sub>Using circumvention tools may be restricted where you are. You're responsible for how you use
this software. See the [license](../LICENSE.md).</sub>
