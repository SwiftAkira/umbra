# Running Umbra Cloud servers (fleet mode)

How a server joins Umbra Cloud: its customers come from the [account API](../apps/api/README.md)
instead of `umbra add`, and a small agent keeps them in sync. For running your own server for
yourself, see [the server guide](server-setup.md) instead; nothing here applies to it.

## How it works

- Each server belongs to a **group** of a few servers. An account only ever sees the servers of
  its own group, so a censor who signs up can't learn the whole fleet.
- Every 30 seconds the agent (`umbra fleet sync`, run by a systemd timer) asks the account API who
  may connect to this server, adds and removes them in the running Xray through its local API (no
  restart, nobody else is disconnected), and reports how much data each customer used.
- When someone is removed (subscription ended, data limit reached), the agent also restarts the
  Turbo inbound: an open Hysteria2 session outlives its user's removal otherwise. Everyone on Turbo
  drops for a moment and reconnects; the removed customer doesn't.
- If the account API can't be reached, nothing changes on the server: customers keep working, and
  the data used waits in `/usr/local/etc/umbra/fleet-usage.json` until the next report.
- Each server has **its own agent token**. It can only see its own group's customers and report
  their data. The admin token, which adds servers to the lists, never goes on a server.

## Admin calls

Everything under `/internal` (adding servers, rotation, crackdown mode) needs the admin token
**and** has to come from an address the account API accepts: by default only the API server
itself, so a leaked token alone is worth nothing. From your own computer, where the admin token
lives, go through SSH and call it as if you were on the server:

```bash
ssh -N -L 8080:127.0.0.1:8080 you@api.example.com &   # leave it running while you work
API=http://127.0.0.1:8080
curl -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" $API/internal/servers
```

Or list the addresses you work from in `UMBRA_ADMIN_ALLOW` on the API server (for example
`loopback, 203.0.113.7`) and use `API=https://api.example.com`. The examples below say `$API`.
`UMBRA_ADMIN_READ_TOKEN`, if you set one, can only look (`GET`); every change is written down
(`GET /internal/audit`). More in the [API's README](../apps/api/README.md#the-admin-endpoints).

## Adding a server

The quick way: an enrollment token. From your own computer (where the admin token lives):

```bash
curl -X POST -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"server_id": "tokyo-3", "group_id": "tokyo-a"}' $API/internal/enrollments
# → {"enroll_token": "umbe_…", "command": "sudo umbra fleet enroll https://api.example.com umbe_…"}
```

Then install Umbra on the server and run that command there within 2 hours. The server sends
its settings, gets its agent token and joins, all in one go; the token works once. Add
`"premium": true` for a server on premium routes (Totality only).

The token can also come in the environment, which keeps it out of the list of running programs:
`sudo UMBRA_ENROLL_TOKEN=umbe_… umbra fleet enroll https://api.example.com`. The agent's own
token never appears on a command line either: the tool hands it to `curl` through a pipe.

The long way, step by step:

1. Install Umbra on it as usual (pick a provider and region that isn't on the same IP ranges as
   your other servers):

   ```bash
   curl -fsSL https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh | sudo bash
   ```

2. Print its settings for the account API, naming the group it goes into:

   ```bash
   sudo umbra fleet info tokyo-a > tokyo-3.json
   ```

3. Register it **from your own computer**, where the admin token lives. The answer contains the
   server's agent token, shown only this once:

   ```bash
   curl -X PUT -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" -H 'content-type: application/json' \
     --data @tokyo-3.json $API/internal/servers/tokyo-3
   # → {"ok": true, "agent_token": "umbs_…"}
   ```

   Add `"premium": true` to the JSON for a server on premium routes (Totality only).

4. Join, on the server:

   ```bash
   sudo umbra fleet join https://api.example.com tokyo-3 umbs_…
   ```

   This turns on Xray's API (localhost only) and per-customer counters, starts the timer and
   syncs once. `sudo umbra fleet status` shows the last sync and how many customers are on it.

## Watching the fleet

- `sudo umbra doctor` on a server checks its fleet side too: the sync timer, when it last synced,
  whether the account API accepts its token, and whether Xray's API answers.
- The account API notes when each server last checked in. `GET /internal/servers` (admin token)
  lists them; `quiet: true` means an active server that hasn't checked in for 10 minutes. Set
  `DISCORD_WEBHOOK_URL` on the API to get one message in a Discord channel when a server goes
  quiet and one when it's back.

## Rotation (fresh addresses)

A censor that learns a server's address blocks it. The fix is a fresh address, and the account
API can arrange that by itself on cloud providers that bill by the hour and have an API:
Hetzner, Vultr, DigitalOcean and Akamai (Linode). It replaces **the whole server**: a new one at
the same provider, region and size, installed by a cloud-init script (installer plus
`umbra fleet enroll`), then the old one is deleted. Make-before-break:

1. The new server is ordered and enrolls itself (a few minutes). From then on it's in its
   group's lists. If its address is in a /24 where one of ours was blocked in the last 30 days,
   the API refuses it and another server is ordered.
2. The old server leaves the lists. Apps fetch their list every 30 minutes, so the old one keeps
   its customers for `UMBRA_DRAIN_MINUTES` (45; 10 when it was blocked anyway).
3. The old server is retired and deleted at the provider.

When it happens:

- **Blocked:** apps report servers they can't reach while another one works
  (`POST /v1/servers/:id/unreachable`); two accounts within an hour (one, in a group with a single
  paying account) mark it blocked. A Discord alert, then rotation. At most 4 a day per group: more
  than that points at a censor's account in the group, and you get an alert instead.
- **On a schedule:** `UMBRA_ROTATE_HOURS=24` replaces every server daily, so a harvested
  address is worth little. Off by default: try it once you see how often servers get blocked
  (it costs about an extra hour of server time per rotation).
- **By hand:** `POST /internal/servers/<id>/rotate`. `GET /internal/rotations` shows progress.

Setting it up:

1. On the API server, set the provider tokens you use (`HCLOUD_TOKEN`, `VULTR_API_KEY`,
   `DIGITALOCEAN_TOKEN`, `LINODE_TOKEN`) and `UMBRA_PUBLIC_URL`. Optionally
   `UMBRA_SSH_PUBLIC_KEY`, so you can log in to the servers it creates. These tokens can create
   and delete servers: give them only the access they need where the provider allows (Hetzner
   tokens are per project; Vultr keys can be limited to the API server's IP).
2. Tell the API where each existing server runs (its id at the provider, region and size).
   Servers that rotation created already have this:

   ```bash
   curl -X PATCH -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" -H 'content-type: application/json' \
     -d '{"placement": {"provider": "vultr", "provider_id": "cb676a46-…", "region": "nrt", "size": "vc2-1c-1gb"}}' \
     $API/internal/servers/tokyo-3
   ```

   **Rotation deletes the old server at the provider** once its replacement is live: only set a
   placement for servers that are Umbra fleet servers and nothing else.
3. Keep a few servers per group at different providers or regions, so a group never depends on one.
4. Pin the installer. Every server rotation creates downloads the installer and runs it as root;
   by default that's whatever the `main` branch holds at that moment. Point `UMBRA_INSTALLER_URL`
   at a commit you've reviewed and set `UMBRA_INSTALLER_SHA256` to that file's checksum: the new
   server then runs exactly that file or nothing
   ([how](../apps/api/README.md#the-installer-new-servers-run)). The API warns at start while
   it isn't set.

**Providers without an API** (premium-route hosts such as those with CN2 GIA/CMI lines, whose
panels offer an "IP change"): when one is blocked, change its IP in the panel, then run
`sudo umbra address auto` on the server. That tells the API the new address (and clears the
blocked mark); apps pick it up at their next refresh.

## Retiring or replacing a server

- **Blocked or retired:** `DELETE /internal/servers/<id>` with the admin token. Customers stop
  seeing it in their lists right away, and its agent removes everyone on the next sync.
- **Gently:** `POST /internal/servers/<id>/drain` with `{"minutes": 45}`: out of the lists now,
  its customers stay connected until then (moving over to the group's other servers at their
  next refresh).
- **New agent token** (if a server might be compromised): `PUT` it again with
  `"new_agent_token": true`; the old token stops working at once. Then `umbra fleet join` again.
- **Leave the fleet:** `sudo umbra fleet leave` on the server.

## Onboarding servers

A few servers that are built into the app and **only reach the account API, the checkout page and
Paddle**. Someone who already has the app but no working server (a new customer who installed it
abroad and subscribes after landing, or one whose servers all just got blocked) connects through
one of these to sign up, pay, or fetch fresh servers. They aren't a free VPN: everything else is
blocked.

```bash
# On the server:
sudo umbra onboarding on api.example.com swiftakira.github.io '*.paddle.com'
sudo umbra onboarding info > onboarding-1.json
# From your own computer, with that file (the admin token never goes on a server):
curl -X PUT -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" -H 'content-type: application/json' \
  --data @onboarding-1.json $API/internal/onboarding/onboarding-1
```

- The server's own links become the onboarding links: they go into app builds (repository
  variables `UMBRA_ONBOARDING_LINKS_DEV` for test builds and `UMBRA_ONBOARDING_LINKS` for releases,
  links separated by spaces or new lines) and the signed backup server lists (below), so apps
  learn new ones without an update (`GET /internal/onboarding` lists the active ones). When the app can't reach the account API
  directly, it offers "Connect through a sign-up server", signs up or fetches servers through it,
  and switches to the customer's own servers once they arrive.
- Allow every host the checkout page loads (Paddle's checkout pulls in its own domains and its
  payment methods'): check them with the browser's developer tools on staging and list them.
- It routes by the name being visited **and connects to that name** (Xray sniffing with
  `routeOnly: false`), so an allowed name on a connection to some other address leads to the
  allowed host, never the other address. Ports are limited too (`UMBRA_ONBOARDING_PORTS`, default
  443). The public DoH resolvers apps use for DNS (1.1.1.1, 8.8.8.8 and their partners) are
  reachable on TCP 443, by their bare address only (a name that points at one doesn't count).
- **No UDP gets out.** Routing only sees the first address of a UDP session; after one datagram
  to an allowed address, the same session could send to any other. Sign-up, the checkout and
  DoH all work over TCP (a browser that tries HTTP/3 falls back by itself). Turbo itself still
  works as a way *in*: this is about where the server connects to.
- What's left, and why these servers stay cheap and few: DoH itself can carry a slow tunnel
  (DNS tunnelling through the resolvers), and anything that answers on a resolver's address
  without a name can be reached. Closing that means the app no longer needing public resolvers
  on a sign-up connection.
- Assume a censor knows these servers (they're in every copy of the app): they're cheap, few,
  replaced when blocked, and never carry customers. The account API treats their addresses as
  shared, so sign-ups through one aren't held to the per-address limit (only the overall ones).
- A server is either a fleet server or an onboarding server, never both.

## Backup lists

How apps find their servers when the account API itself is blocked: a signed copy of every
group's servers, published on a few big clouds (buckets on Cloudflare R2, Backblaze B2, AWS S3,
DigitalOcean Spaces, …) that a censor can't block without breaking much else.

- **Private to each group.** Each group's servers are encrypted with that group's own key, which
  the API hands only to that group's accounts (with their servers). A censor's account learns
  nothing it didn't already have; the file doesn't even name the groups. Links carry
  placeholders that each app fills in with its own device's credentials.
- **Signed.** The apps are built with the public key and drop anything not signed by it, so a
  mirror (or whoever sits in front of one) can't hand out servers of its own.
- **Self-spreading.** Every copy lists all the mirrors and the current sign-up servers; apps
  remember them, so new mirrors reach old apps.
- **Always fresh.** The API rebuilds the list as soon as the servers change and uploads it to every
  mirror within a minute (and hourly anyway). A mirror that refuses uploads for 6 hours alerts.

The app checks the lists whenever it can't reach the account API, and every few hours anyway (to
learn new mirrors). A list newer than its last answer from the API replaces the servers.

- **Short-lived.** A list is good for a week (the API signs a fresh one every few minutes). Apps
  refuse one that has expired or is dated in the future (a day's slack for a wrong clock), and
  never go back to an older list than one they've already taken.

Setting it up, the simple way (one key):

```bash
node apps/api/src/list-cli.ts keygen
# UMBRA_LIST_SIGNING_KEY=…   → /etc/umbra-api/env (secret)
# UMBRA_LIST_KEY=…           → repository variable UMBRA_LIST_KEY (UMBRA_LIST_KEY_DEV for staging)
```

The better way (two keys). The key that signs the lists has to sit on the API server, and apps
trust the key they were built with for as long as they're installed: with one key, whoever gets
into the API server can sign lists every app accepts, for good. So build the apps with a **root
key that never touches a server**, and let it vouch for the server's key for a limited time:

```bash
# On your own computer:
node apps/api/src/list-cli.ts keygen   # the ROOT key. The seed goes in your password manager;
                                       # its UMBRA_LIST_KEY=… goes into the repository variable
node apps/api/src/list-cli.ts keygen   # the SIGNING key. Its seed goes in /etc/umbra-api/env
                                       # as UMBRA_LIST_SIGNING_KEY
UMBRA_LIST_ROOT_SEED=<the root's seed> node apps/api/src/list-cli.ts delegate <the signing key's UMBRA_LIST_KEY> 90
# UMBRA_LIST_CERT={…}   → /etc/umbra-api/env, next to the signing key
```

Every list then carries that certificate; apps check that the root vouches for the signing key
and that the certificate hasn't run out. The API alerts two weeks before it does: run `delegate`
again. After a break-in, make a new signing key and a certificate for it; the stolen one stops
working when its certificate runs out (so keep them short: 90 days, or less).

`UMBRA_LIST_KEY` can hold several keys (separated by spaces): apps trust each of them. That's how
a key is replaced without cutting off installed apps: ship builds that know the new one next to
the old one, switch the API over, and drop the old one from later builds.

1. A bucket at each cloud, publicly readable, and an access key that can only write to it.
2. On the API server: `UMBRA_LIST_TARGETS` with each bucket's upload address and key, and
   `UMBRA_LIST_MIRRORS` with each copy's public address (see `apps/api/deploy/env.example`).
3. Repository variables `UMBRA_LIST_URLS` (and `UMBRA_LIST_URLS_DEV`): the public addresses,
   space-separated. App builds then know where to look before they've ever seen a list.

Losing the key the apps are built with means new app builds; keep a copy offline.

## What customers can't reach through a server

Every server refuses connections to private addresses: its own (`127.0.0.1`, where Xray's API
listens on a fleet server), the provider's internal network and the cloud's metadata service
(`169.254.169.254`). It's checked twice: by the routing rules, and again where the connection is
made (`finalRules` on the outbound), because a name can show a public address when it's routed
and a private one a moment later when it's connected to. `apps/server/test/e2e.sh` checks the
second one with the first switched off.

## CDN relays

A fourth way in that doesn't go to the server's own address: VLESS + XHTTP + TLS through
Cloudflare. When a server's address gets blocked, its customers keep going through the relay
until rotation has replaced it.

- **On the server:** `sudo umbra cdn on` (port 2053 by default; 2083, 2087, 2096 or 8443 too). Its
  port only answers Cloudflare's address ranges, refreshed at every boot: the port is shut for
  everyone first and then opened range by range, so if anything fails it stays shut, and a list
  that can't be fetched or doesn't look right is replaced by the ranges built into the tool.
  Servers that rotation orders get it when the server they replace had it.
- **Names:** the account API gives each relay a random name under `UMBRA_CDN_DOMAIN` (so a
  customer's name says nothing about anyone else's), creates a proxied DNS record for it through
  Cloudflare's API, moves it when the server's address changes, and deletes it once the server is
  retired. `GET /internal/servers` shows each relay's name. A record that can't be made or moved
  for 30 minutes alerts.
- **Links:** customers get a **Relay** link with that name (packet-up mode, which every CDN
  passes through). In crackdown mode it counts as one of the stealthy ways in.

Setting it up:

1. A domain on Cloudflare (a separate one from the website is better: if the censor blocks the
   relay names, nothing else goes with them). SSL/TLS mode **Full**.
2. An API token with **Zone → DNS → Edit** for that zone only.
3. On the API server: `CLOUDFLARE_API_TOKEN`, `UMBRA_CDN_ZONE_ID` (the zone's id) and
   `UMBRA_CDN_DOMAIN` (e.g. `r.example.net`).
4. On each fleet server: `sudo umbra cdn on`, then register it again (`umbra fleet info` now
   includes the relay) or let rotation replace it.

Still open for the owners: whether Cloudflare's terms allow it on the free plan for a paid VPN,
or a paid plan / another CDN (Gcore, CloudFront) is the safer choice. The protocol works with any
CDN that passes HTTP/2 requests through; only the DNS part is Cloudflare's.

## Crackdown mode

Times when censors are stricter than usual. The account API decides (first match wins):

1. **By hand:** `PUT /internal/crackdown {"on": true, "hours": 72, "note": "Party congress"}` (or
   `"on": false` to keep it off for a while); `DELETE` goes back to automatic.
2. **A wave of blocks:** in the last 48 hours, servers in more than one group were marked blocked,
   at least 3 and at least a tenth of the fleet (blocks in one group alone look more like a
   censor's account in it). On until 48 hours after the last one.
3. **Sensitive dates** in China (China time): 1–15 March (National People's Congress),
   28 May – 5 June (June 4), 28 September – 8 October (National Day).

Apps hear about it in their server list and in the signed backup lists (so also while the API
is blocked). Then they connect only through REALITY (Stealth and Stealth+), leaving Turbo
(Hysteria2, UDP: the first thing a crackdown throttles) out, unless none of the stealthy ways
works for 90 seconds; they fetch servers every 10 minutes and the backup lists hourly; and Home
says it in one sentence. The owners get an alert when it starts and ends.
`GET /internal/crackdown` shows the current state.

## Tests

`apps/server/test/onboarding.sh` checks an onboarding server through every protocol: the API and
the checkout host are reachable (and signing up works), while other names on the same machine,
bare IPs, other ports and domain fronting (with an attacker's client that doesn't rewrite
connections the way the app does) are not.

`apps/server/test/rotation.sh` runs the API's own rotation engine with a stand-in provider that
boots the "new server" on the same machine from the exact cloud-init script the API generates:
it installs, enrolls and takes the customer over while the old server drains, then the old one is
retired and deleted and the customer carries on through the new one.

`apps/server/test/fleet.sh` runs the whole thing on one machine: the account API, a server in
fleet mode, a customer who pays (a signed Paddle webhook), downloads through every protocol, data
used reaching the account, and cancellation taking them off again, Turbo included. CI runs it on
every push.
