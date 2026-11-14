# Umbra account API

Accounts, devices, server lists and billing for Umbra Cloud. Small on purpose: one Node process
and one SQLite file, enough for tens of thousands of users on a small server.

**How accounts work:** like Mullvad, an account is a random 16-digit number that is both the
username and the password. No email, no password, nothing personal. Each signed-in device gets
its own token and its own VPN credentials, so a device can be signed out on its own and the
servers can count data per device.

**What it keeps:** the account number's HMAC (with a secret pepper that isn't in the database),
plan and until when it has access, Paddle's subscription and customer ids, a name and platform
per device, data used per month, and which servers an account has been shown. No customers' IP
addresses, no connection times, no sites, no request logs. Dates are kept to the day. Once a day
it forgets handled webhook ids older than 30 days, and exposures and data use older than 3 months.
The one place an address is written down is the admin log: what the owners changed through
`/internal`, and from where (kept half a year).

## Run it

Node 22.18 or newer runs the TypeScript directly, so there's no build step.

```bash
export UMBRA_PEPPER=$(openssl rand -hex 32)       # keep it: without it no account number works
export UMBRA_ADMIN_TOKEN=$(openssl rand -hex 32)  # for adding servers; never put it on one
export PADDLE_WEBHOOK_SECRET=pdl_ntfset_...       # from Paddle → Notifications
export UMBRA_PADDLE_PRICES='{"pri_...": "umbra:month", "pri_...": "umbra:year"}'
pnpm --filter @umbra/api start                    # http://127.0.0.1:8080
```

| Variable | Meaning |
| --- | --- |
| `UMBRA_PEPPER` | Secret mixed into account-number hashes. **Never change or lose it**: every account number would stop working. |
| `UMBRA_ADMIN_TOKEN` | Bearer token for `/internal/*` (adding and retiring servers). Keep it off the servers: each server gets its own agent token. |
| `UMBRA_ADMIN_ALLOW` | Addresses `/internal/*` answers at all, token or not: `loopback` (this machine only, the default), addresses and ranges (`203.0.113.7, 198.51.100.0/24, 2001:db8::/32`), or `any`. See [The admin endpoints](#the-admin-endpoints). |
| `UMBRA_ADMIN_READ_TOKEN` | Optional. A second token that can only `GET /internal/*` (dashboards, checks): it can't change a server, start a rotation or switch crackdown mode. |
| `PADDLE_WEBHOOK_SECRET` | Secret key of the Paddle notification destination |
| `UMBRA_PADDLE_PRICES` | JSON: Paddle price id → `"<penumbra\|umbra\|totality>:<month\|year>"`, or `"pass:<7\|14\|30>"` for the trip passes (one-off prices) |
| `PADDLE_API_KEY` | Optional. Paddle API key with the permissions `transaction.read`, `customer.read` (account recovery), `customer_portal_session.write` (Manage subscription), `subscription.read` and `subscription.write` (changing plans, the promise's free days). Without it those answer 503, and free days for subscriptions are left to the owners (an alert says so). |
| `UMBRA_DEMO` | `1` only for the local demo and the test scripts. It's the only way `PADDLE_API_BASE_URL`, `CLOUDFLARE_API_BASE_URL` and `UMBRA_CORS_ORIGINS` are accepted (the API refuses to start with any of them otherwise), outage reports aren't checked against the clock, and checkout links keep the account id in the query. Can't be combined with `TRUST_PROXY=1`. **Never in production.** |
| `PADDLE_API_BASE_URL` | Only with `UMBRA_DEMO=1`: another address for Paddle's API, its stand-in. |
| `PADDLE_SANDBOX` | `1` to use Paddle's sandbox (webhooks are the same; the API key and checkout token must be sandbox ones) |
| `UMBRA_CHECKOUT_URL` | The website's checkout page (default `https://swiftakira.github.io/umbra/checkout/`); `/v1/checkout` returns a link to it |
| `DISCORD_WEBHOOK_URL` | Optional. A Discord channel's webhook for fleet alerts: a server whose agent hasn't checked in for 10 minutes, and when it's back. Without it, alerts only go to the log. |
| `HCLOUD_TOKEN`, `VULTR_API_KEY`, `DIGITALOCEAN_TOKEN`, `LINODE_TOKEN` | Optional. API tokens of the cloud providers whose servers [rotation](../../docs/fleet.md#rotation-fresh-addresses) may replace (it creates and deletes servers there) |
| `UMBRA_PUBLIC_URL` | This API's public `https://` address; required with a provider token (new servers enroll with it) |
| `UMBRA_ROTATE_HOURS` | Replace every rotatable server after this many hours (default `0`: only when blocked, or by hand) |
| `UMBRA_ROTATE_ON_BLOCK` | `0` to stop replacing servers that apps report as blocked (default on) |
| `UMBRA_DRAIN_MINUTES` | How long a replaced server keeps its customers after leaving the lists (default `45`) |
| `UMBRA_SSH_PUBLIC_KEY` | Optional. An SSH key put on servers that rotation creates, to log in to them |
| `UMBRA_INSTALLER_URL` | Where new servers get the installer (default: the website's copy, `https://swiftakira.github.io/umbra/install.sh`, which is `apps/server/install.sh` from `main`). It needs `umbra fleet enroll`: until that reaches `main`, host the `dev` branch's copy somewhere and point this at it. |
| `UMBRA_INSTALLER_SHA256` | The installer's SHA-256 (`sha256sum install.sh`). With it, a new server runs that exact file as root or nothing; without it, whatever the address serves that day (the API warns at start). See [Rotation](#the-installer-new-servers-run). |
| `UMBRA_PROMISE_MAX_DOWN_DAYS` | Down days per account and month the promise makes up for without anyone looking (default `5`; `0`: nothing without the owners' OK). See [The promise](#the-promise). |
| `UMBRA_GROUP_FILL` | How new accounts are put into server groups. `0` (default): the group with the fewest accounts, which shows each new account a different group. `N`: fill one group to N paying accounts before the next, so a run of new sign-ups (a censor harvesting addresses) lands together and sees few groups. See [Built against censors](#built-against-censors). |
| `UMBRA_LIST_SIGNING_KEY`, `UMBRA_LIST_CERT`, `UMBRA_LIST_MIRRORS`, `UMBRA_LIST_TARGETS` | The signed backup server lists ([docs/fleet.md](../../docs/fleet.md#backup-lists)): the key that signs them, optionally a root key's certificate for it (`node src/list-cli.ts` explains both), where the copies are published, and where to upload them. |
| `UMBRA_DB` | SQLite file (default `umbra.db`) |
| `HOST`, `PORT` | Where to listen (default `127.0.0.1:8080`) |
| `TRUST_PROXY` | `1` behind a reverse proxy that sets `X-Forwarded-For`: the caller's address (for rate limits and `UMBRA_ADMIN_ALLOW`) is then the last entry of that header. Only believed when the connection itself comes from this machine or a private network, where a proxy of yours can be. |

In production put a TLS reverse proxy in front with its access log switched off (with Caddy:
no `log` directive), and back up the database and the pepper separately.

### The admin endpoints

`/internal/*` can add and retire servers, order and delete cloud servers (rotation), switch
crackdown mode and list accounts that reported outages. Three things have to hold for a call:

1. **It comes from an allowed address** (`UMBRA_ADMIN_ALLOW`). By default that's the API's own
   machine, so the token alone is worth nothing to someone who got hold of it. From your own
   computer, go through SSH:

   ```bash
   ssh -N -L 8080:127.0.0.1:8080 you@api.example.com &     # then, as long as it runs:
   curl -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" http://127.0.0.1:8080/internal/servers
   ```

   Or list the addresses you work from (`UMBRA_ADMIN_ALLOW="loopback, 203.0.113.7"`) and call
   `https://api.example.com/internal/…` directly. Everything else gets `403` before the token is
   even looked at. deploy/Caddyfile has the same check ready for the proxy, as a second lock.
2. **It carries a token:** `UMBRA_ADMIN_TOKEN`, or `UMBRA_ADMIN_READ_TOKEN` for `GET` only. After
   ten wrong tokens an address isn't listened to (one more try every six minutes), right token
   or not; the owners get an alert.
3. **Changes are written down:** `GET /internal/audit` lists the last 200 (when, what, the
   answer, from which address, with which token), kept half a year. They also go to the log.

### The installer new servers run

Rotation gives each new server a first-boot script that downloads the installer and runs it as
root. Left alone, that's "whatever the website serves at that moment": anyone who can change that
file (or `main`) runs code on every new server. Pin it to the file you've reviewed:

```bash
# In a checkout of the commit you reviewed (what main's website copy is built from):
UMBRA_INSTALLER_SHA256=$(sha256sum apps/server/install.sh | cut -d ' ' -f 1)
# Check it's what the website serves right now:
curl -fsSL https://swiftakira.github.io/umbra/install.sh | sha256sum
```

The first-boot script then refuses any other file. The website's copy changes whenever the
installer changes on `main`: set the new checksum then, or new servers refuse it and rotation
reports that they didn't join.

## Deploy

A small server in the EU is plenty (1 vCPU, 1 GB). Debian 12 or Ubuntu 24.04, with a domain
pointing at it. The files are in [deploy/](deploy).

```bash
# Node 22 (NodeSource), Caddy, git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt-get install -y nodejs caddy git

# The code, and only the API's own dependencies. The repository is private: give this machine a
# read-only deploy key (the repository's Settings → Deploy keys) and clone over SSH
sudo git clone git@github.com:SwiftAkira/umbra.git /opt/umbra
cd /opt/umbra && sudo corepack enable && sudo pnpm install --frozen-lockfile --prod --filter @umbra/api

# Its own system user, and its settings (fill in the secrets: openssl rand -hex 32)
sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin umbra-api
sudo install -d -m 700 /etc/umbra-api
sudo install -m 600 apps/api/deploy/env.example /etc/umbra-api/env
sudo nano /etc/umbra-api/env

# The service, its daily backup, and Caddy in front (edit the domain first)
sudo cp apps/api/deploy/umbra-api.service apps/api/deploy/umbra-api-backup.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now umbra-api umbra-api-backup.timer
sudo cp apps/api/deploy/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy
curl https://api.example.com/health   # {"ok":true}
```

- **Update:** `cd /opt/umbra && sudo git pull && sudo pnpm install --frozen-lockfile --prod --filter @umbra/api && sudo systemctl restart umbra-api`
- **Backups** land in `/var/lib/umbra-api-backups` every night (14 kept). Copy them off the server
  encrypted (for example with [age](https://age-encryption.org)), and keep `UMBRA_PEPPER` in a
  password manager: never in the same place as the copies.
- **The service is locked down:** its own user, read-only system, no new privileges, only network
  sockets; the backup job has no network at all. Caddy writes no access log, and no client
  addresses on errors either.
- **Admin calls** (`/internal/…`) only work from this server unless you set `UMBRA_ADMIN_ALLOW`:
  see [The admin endpoints](#the-admin-endpoints).
- **Don't put a CDN in front of the API** without changing how the caller's address is found: the
  API (and Caddy) would see the CDN's address for everyone, and the per-address limits and the
  admin address check go by it.
- **Paddle:** create the six prices (three plans × month/year) and the three trip passes
  (one-off prices: 1 week, 2 weeks, 1 month) and put their ids in `UMBRA_PADDLE_PRICES`. Add a
  notification destination `https://api.example.com/webhooks/paddle` for the `subscription.*`
  events, `transaction.completed` (trip passes) and `adjustment.created` / `adjustment.updated`
  (refunds and chargebacks), and put its secret key in `PADDLE_WEBHOOK_SECRET`. For recovery,
  Manage subscription and plan changes, an API key in `PADDLE_API_KEY` with `transaction.read`,
  `customer.read`, `customer_portal_session.write`, `subscription.read` and `subscription.write`. The website's
  checkout page needs the client-side token (repository variable `PADDLE_CLIENT_TOKEN`), and Paddle
  has to approve the website's domain.

## Endpoints

| | | |
| --- | --- | --- |
| `POST /v1/accounts` | | New account → `{account_number}`, shown once |
| `POST /v1/login` | `{account_number, device_name, platform, replace_device_id?}` | → `{device_token, device, account}`. At the device limit: `409 device_limit` with the devices, so one can be replaced. At most 10 new devices per account an hour and 30 a day (each device that leaves restarts Turbo for its group's servers). |
| `GET /v1/account` | Bearer device token | Plan, billing period, access, devices (each with `linked`: added with a code), data used this month, `owner` (this device signed in with the account number), `manage` (the subscription can be managed in Paddle's portal, by an owner's device), `data.extra_bytes` (the promise's extra data, included in `limit_bytes`), and `outage` (`month_minutes`, `down_days` that count, `max_down_days`, `extra_bytes_per_day`) |
| `POST /v1/account/outage` | Bearer device token | `{days: {"2026-11-13": 95, …}}`: minutes per day (UTC) this device wanted Umbra Cloud and nothing got through while the network worked, each a running total; the API keeps the most any device reported. Last 40 days, 0–1440 each, 30 reports per account per hour. A day only counts as far as it has passed and the account had paid for it; the rest is dropped without an error. Each new full day down in a month (up to the cap) adds the plan's extra data and free days and alerts the owners. → `{month_minutes}` |
| `POST /v1/account/portal` | Bearer device token (owner) | `{url}`: a signed-in link to Paddle's customer portal for this subscription (cancel, change the card, invoices) |
| `POST /v1/account/plan` | Bearer device token (owner) | `{plan, billing}`: switches the subscription to that price, prorated now (Paddle charges or credits the difference). `202`; the plan here changes when Paddle's `subscription.updated` arrives. `409 same_plan`, `502 paddle_error` with Paddle's `code`. 10 billing calls per account per hour. |
| `GET /v1/servers` | Bearer device token | `{refresh_after, servers: [{id, name, premium, links}], backup, device, crackdown}`: share links with this device's credentials, in the installer's format; `backup.key` decrypts this group's part of the backup lists, and `device` is what to fill into their links; `crackdown` is crackdown mode or `null` (`refresh_after` drops to 10 minutes while it's on). `402` unpaid, `403` data limit reached. |
| `GET /v1/list` | | The signed backup server list (docs/fleet.md, "Backup lists"): `{payload, sig}`. Public, cacheable for 5 minutes; `404` without a signing key. |
| `POST /v1/servers/:id/unreachable` | Bearer device token | The app couldn't connect to this server but got through another one. Two accounts (one in a group with a single paying account) within an hour mark it blocked: an alert, and rotation if set up. Kept in memory only; 10 per account per hour. → `202` |
| `DELETE /v1/devices/:id` | Bearer device token | Signs that device out (or this one). A linked device can only sign itself out. |
| `PATCH` or `PUT /v1/devices/:id` | Bearer device token | `{name}` (1–40 characters): rename a device of this account ("Mum's phone"). A linked device can only rename itself. (The app sends PUT: Android can't send PATCH while it isn't connected.) |
| `POST /v1/account/link` | Bearer device token (owner) | A code to add another device without the account number (family, a new phone): `{code: "K7PQ-4XMZ", expires_at, url}`. 8 characters without look-alikes, 10 minutes, single use; a new one replaces the last. `url` is the website's page for it (the QR code), next to the checkout unless `UMBRA_LINK_URL` is set. 10 per account per hour. |
| `POST /v1/link` | `{code, device_name, platform, replace_device_id?}` | Adds this device with such a code, as a **linked** device: the same answers as `/v1/login` (including `409 device_limit`; the code stays valid for the retry; `replace_device_id` only takes another linked device). Wrong codes have the same limits as wrong numbers, counted apart. |
| `POST /v1/account/number` | Bearer device token (owner) | Swaps the account number for a new one |
| `GET /v1/checkout?pass=7` | Bearer device token | A trip pass (7, 14 or 30 days): `{price_id, url}` like a plan's. `409 subscribed` while a subscription is running (it covers trips too). |
| `GET /v1/checkout?plan=&billing=` | Bearer device token | `{price_id, custom_data, url}`: the app opens `url`, the website's checkout page, which opens Paddle's checkout for this account |
| `POST /v1/recover` | `{email, invoice_number}` | Lost the account number: the invoice number from a Paddle receipt plus the email it was paid with (both checked against Paddle's records, and the receipt must be from the Paddle customer on record as paying for the account) → `{account_number}`, a new one. The old number stops working; devices stay signed in. Every mismatch gets the same `404 no_match`; 5 tries per address per hour, and 5 per email and per invoice number a day. The owners get an alert each time it succeeds. |
| `POST /webhooks/paddle` | Paddle-Signature | Subscription changes, trip passes, and money going back (`adjustment.*`) |
| `GET /agent/users` | Bearer agent token | `{users: [{email, uuid, hy2_password}]}`: who may connect to this server right now (its own group only; premium servers only Totality; a retired server gets nobody) |
| `POST /agent/usage` | Bearer agent token | `{month?, devices: {<device id>: bytes}}`: traffic since the last report; only devices in this server's group count. `month` can be last month (a report that waited); anything else counts for this month. |
| `POST /agent/address` | Bearer agent token | `{host}`: the server's address changed in place (`umbra address` sends it); clears a blocked mark. → `{blocked_range}`: whether one of ours was blocked in that /24 lately |
| `POST /agent/enroll` | Bearer enrollment token | A new server registers itself (`umbra fleet enroll`): its `umbra fleet info` settings → `{server_id, agent_token}`. Single use; `409 blocked_range` for an address in a /24 where one of ours was blocked in the last 30 days. |
| `PUT /internal/servers/:id` | Bearer admin token | Add or change a server (group, address, REALITY and Hysteria2 settings, and the CDN relay's `cdn_port` and `cdn_path` if it has one; `umbra fleet info` prints them). The first time, or with `new_agent_token: true`, the answer includes the server's `agent_token`, shown once. |
| `DELETE /internal/servers/:id` | Bearer admin token | Take a server out of the lists; its agent then removes everyone |
| `PATCH /internal/servers/:id` | Bearer admin token | `{placement: {provider, provider_id, region, size}}` (or `null`): where it runs, so rotation can replace it; `{blocked: false}` clears a blocked mark |
| `POST /internal/servers/:id/drain` | Bearer admin token | `{minutes}` (default 45, 0 = now): out of the lists now; connected apps keep working until then |
| `POST /internal/servers/:id/rotate` | Bearer admin token | Replace it with a fresh server at the same provider, region and size (new address), make-before-break. `409` with the reason when it can't. |
| `GET /internal/rotations` | Bearer admin token | The last 50 rotations, their state and notes |
| `POST /internal/enrollments` | Bearer admin token | `{server_id, group_id, group_label?, premium?}` → `{enroll_token, expires_at, command}`: run `command` on the new server within 2 hours |
| `PUT /internal/onboarding/:id` | Bearer admin token | Add or change an onboarding server: `{name, host, links}` from `umbra onboarding info`. Never handed to accounts; its address counts as shared for rate limits. |
| `DELETE /internal/onboarding/:id` | Bearer admin token | Retire an onboarding server |
| `GET /internal/onboarding` | Bearer admin token | The active onboarding servers and their links, for app builds and the signed backup lists |
| `GET /internal/promise?month=YYYY-MM` | Bearer admin token | Accounts Umbra didn't work for for a full day or more that month (default: this month): minutes, down days reported and counted, the cap, the extra data they got, plan and group (worth a look: something is likely blocked for them, or the reports are made up) |
| `PUT /internal/promise/:account` | Bearer admin token | `{month, max_down_days}` (0–31, or `null` for the automatic cap): how many of that account's down days in that month count. Raising it gives the free days and data for the rest right away; `0` gives nothing more. |
| `GET /internal/audit` | Bearer admin token | The last 200 changes made through `/internal`: when, method, path, answer, address, token |
| `GET /internal/crackdown` | Bearer admin token | `{current, manual}`: crackdown mode now (`{reason: manual\|blocks\|dates, until, note}` or `null`), and the switch set by hand |
| `PUT /internal/crackdown` | Bearer admin token | `{on, hours, note?}`: crackdown mode on (or off) by hand for 1–1440 hours, over the automatic rules |
| `DELETE /internal/crackdown` | Bearer admin token | Back to automatic: sensitive dates and waves of blocks (docs/fleet.md, "Crackdown mode") |
| `GET /internal/servers` | Bearer admin token | Every server: group, active, joined, seconds since its agent last checked in, `quiet` (an active, joined server silent for over 10 minutes), `retire_at` while draining, `blocked_since`, `placement`, `rotatable`, `relay` (port, CDN name, the address its record points at) |

## Built against censors

- **Servers in small groups.** An account only ever sees its own group's servers, so an account
  signed up by a censor can't harvest the fleet, and refreshing reveals nothing new. How new
  accounts are spread matters as much: with the default, each new account goes to the emptiest
  group, so as many accounts as there are groups see everything. `UMBRA_GROUP_FILL=N` fills one
  group before the next instead: seeing k groups then takes about k × N paid accounts.
- **No free trial,** and no server list before payment.
- **Rate limits** on sign-ups, wrong account numbers, wrong device codes and recovery (in memory
  only): per address, with five times the room for Umbra's own servers' addresses (many customers
  share one, and anyone can use a sign-up server), and a ceiling for everyone together that alerts
  the owners when it's hit.
- **One token per server.** A seized server's agent token only shows its own group's customers
  and can't report usage for anyone else or touch the server list; replacing it is one call.
- **Exposures** (which account was shown which server) are kept for spotting accounts whose
  servers keep getting blocked soon after.
- **Fresh addresses.** Apps report servers they can't reach; a server reported by two accounts
  is marked blocked and (if its provider is set up) replaced by a new server with a new address,
  make-before-break. New addresses in a /24 where one of ours was blocked lately are refused.
  At most 4 such replacements per group per day: a group that keeps getting blocked likely has
  a censor's account in it, and new addresses would only feed it.

## Watching the fleet

Each server's agent checks in every 30 seconds. The API keeps only the time of a server's last
check-in (never anything about customers' connections), and once a minute looks for servers that
have gone quiet: one alert after 10 minutes of silence, one when the server is back. A server that
was registered but never joined doesn't alert. `GET /internal/servers` shows the same at any time,
and `sudo umbra doctor` on a server checks its side (timer, last sync, token, Xray's API).

## Billing

Paddle is the merchant of record. Checkout passes `custom_data: {account_id}`; webhooks then set
the plan and access: until the end of the paid period plus 3 days of grace for late renewals,
and to "now" when a subscription is paused or canceled. Every notification's signature and
timestamp are checked, retries are recognised by event id, and an older event never overrides a
newer one.

**Who may pay for what.** The account id in a checkout is whatever the buyer's browser sent, so
it only ever starts something:

- An account with nothing running takes any payment; whoever pays is its customer on record
  (and the one who can recover it).
- While an account has access, a payment from a **different Paddle customer** is not applied: no
  days added, no subscription attached, and the owners get an alert to refund it. Otherwise
  anyone who learned an account id could pay once, "recover" the account as theirs, or attach a
  subscription and cancel it to cut the real customer off.
- A customer's own **second subscription** takes over when it starts (they may have canceled the
  first for the end of its period); the owners are told to cancel the old one. News from a
  subscription that isn't the one on record is ignored while the account has access.

**Money that goes back** (`adjustment.created` / `adjustment.updated`; add them to the
notification destination):

| | Trip pass | Subscription |
| --- | --- | --- |
| Refund, approved, the whole payment | That pass's days come off (never below now) | Alert only: cancel it in Paddle if they're leaving, access ends when Paddle confirms |
| Chargeback, the whole payment | That pass's days come off | Access ends now; the alert says to cancel it in Paddle |
| Partial refunds, credits, warnings, reversals | Alert only | Alert only |

Trip-pass payments are remembered for half a year (`pass_purchases`: transaction id, account,
days), so a refund takes back exactly what that payment gave.

## Trip passes

One payment for one trip, no subscription: 1 week, 2 weeks or 1 month, priced above the plans
per day (€7.99 / €11.99 / €19.99, €0.67–1.14 a day against €0.33 for Umbra monthly). A pass gives
the `trip` plan: 5 devices, 200 GB a month and the premium routes into China, until it runs out
(no grace). Paddle's `transaction.completed` for a pass price sets it; another pass bought while
one is running adds its days at the end. They aren't sold over a running subscription; one that
arrives anyway (a race) leaves the subscription alone and alerts the owners to refund it.
Subscribing later simply takes over.

## The promise

"For every day Umbra doesn't work for you, you get 2 free days and extra data." Apps count the
minutes when they want to protect someone through Umbra Cloud and nothing gets through, while a
direct request to a big website works (so it's Umbra, not the Wi-Fi): the tunnel up but dead, or
a failed connect within the last hour. They report minutes per day; the API keeps the most any of
the account's devices saw (devices overlap, so it never adds them up). Every full 24 hours in a
month is a down day (src/promise.ts), and each one brings:

- **2 free days.** A subscription's next payment moves back 2 days in Paddle
  (`next_billed_at` with `proration_billing_mode: do_not_bill`, so nothing is charged for them;
  Paddle's `subscription.updated` confirms the longer period). Paddle refuses within 30 minutes of
  a renewal or while a payment is past due: the API tries again every 10 minutes and alerts once.
  A trip pass simply ends 2 days later. Each down day is made up for once (`promise_credits`).
- **Two days' worth of data:** Penumbra +2 GB, Umbra and trip passes +13 GB (Totality has no
  limit to raise). It's added to that month's limit right away (the servers let the account carry
  on), used after the plan's own data, and what's left carries into the next month.

The account card shows it, and the owners get an alert for each new down day
(`GET /internal/promise` lists them): a customer Umbra doesn't work for is worth looking into.
Outage days are deleted with the data use (3 months).

**Reports are the app's own word,** and an app can be changed to report 24 hours a day. What a
report can earn is bounded:

- **Only time that can be true.** A day's minutes count as far as that day has passed and the
  account had paid access during it: nothing for tomorrow, for days before it paid (a new account
  can't claim the last 40 days), or after its plan ran out. The rest is dropped quietly.
- **A cap per month.** At most `UMBRA_PROMISE_MAX_DOWN_DAYS` down days a month (5 unless set) are
  made up for automatically: 10 free days and 10 days' worth of data at most. An account that
  reports more is flagged once (`🧾 …`) with the call that gives it the rest:
  `PUT /internal/promise/<account> {"month": "2026-11", "max_down_days": 12}`. Look first: are its
  group's servers marked blocked, did others in the group report trouble, does its data use that
  month fit being cut off? `{"max_down_days": 0}` gives an account that made its reports up
  nothing more.

Not checked: whether the servers saw traffic from the account while it said it was down. That
would mean keeping per-day activity per account, which Umbra doesn't (only monthly totals); the
cap is what bounds a made-up report instead.

## Not done yet

Servers run the fleet agent from the server tool (`umbra fleet …`, see
[docs/fleet.md](../../docs/fleet.md)). What's still to do is tracked in
[docs/progress.md](../../docs/progress.md).
