# Umbra account API

Accounts, devices, server lists and billing for Umbra Cloud. Small on purpose: one Node process
and one SQLite file, enough for tens of thousands of users on a small server.

**How accounts work:** like Mullvad, an account is a random 16-digit number that is both the
username and the password. No email, no password, nothing personal. Each signed-in device gets
its own token and its own VPN credentials, so a device can be signed out on its own and the
servers can count data per device.

**What it keeps:** the account number's HMAC (with a secret pepper that isn't in the database),
plan and until when it has access, Paddle's subscription and customer ids, a name and platform
per device, data used per month, and which servers an account has been shown. No IP addresses,
no connection times, no sites, no request logs. Dates are kept to the day. Once a day it forgets
handled webhook ids older than 30 days, and exposures and data use older than 3 months.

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
| `PADDLE_WEBHOOK_SECRET` | Secret key of the Paddle notification destination |
| `UMBRA_PADDLE_PRICES` | JSON: Paddle price id → `"<penumbra\|umbra\|totality>:<month\|year>"`, or `"pass:<7\|14\|30>"` for the trip passes (one-off prices) |
| `PADDLE_API_KEY` | Optional. Paddle API key with the permissions `transaction.read`, `customer.read` (account recovery), `customer_portal_session.write` (Manage subscription), `subscription.read` and `subscription.write` (changing plans, the promise's free days). Without it those answer 503, and free days for subscriptions are left to the owners (an alert says so). |
| `PADDLE_API_BASE_URL` | Only for the local demo (`pnpm demo`): another address for Paddle's API, its stand-in. Never set in production. |
| `PADDLE_SANDBOX` | `1` to use Paddle's sandbox (webhooks are the same; the API key and checkout token must be sandbox ones) |
| `UMBRA_CHECKOUT_URL` | The website's checkout page (default `https://swiftakira.github.io/umbra/checkout/`); `/v1/checkout` returns a link to it |
| `DISCORD_WEBHOOK_URL` | Optional. A Discord channel's webhook for fleet alerts: a server whose agent hasn't checked in for 10 minutes, and when it's back. Without it, alerts only go to the log. |
| `HCLOUD_TOKEN`, `VULTR_API_KEY`, `DIGITALOCEAN_TOKEN`, `LINODE_TOKEN` | Optional. API tokens of the cloud providers whose servers [rotation](../../docs/fleet.md#rotation-fresh-addresses) may replace (it creates and deletes servers there) |
| `UMBRA_PUBLIC_URL` | This API's public `https://` address; required with a provider token (new servers enroll with it) |
| `UMBRA_ROTATE_HOURS` | Replace every rotatable server after this many hours (default `0`: only when blocked, or by hand) |
| `UMBRA_ROTATE_ON_BLOCK` | `0` to stop replacing servers that apps report as blocked (default on) |
| `UMBRA_DRAIN_MINUTES` | How long a replaced server keeps its customers after leaving the lists (default `45`) |
| `UMBRA_SSH_PUBLIC_KEY` | Optional. An SSH key put on servers that rotation creates, to log in to them |
| `UMBRA_INSTALLER_URL` | Where new servers get the installer (default: `apps/server/install.sh` on `main`). It needs `umbra fleet enroll`: until that reaches `main` in a release, use the `dev` branch's copy. |
| `UMBRA_DB` | SQLite file (default `umbra.db`) |
| `HOST`, `PORT` | Where to listen (default `127.0.0.1:8080`) |
| `TRUST_PROXY` | `1` behind a reverse proxy that sets `X-Forwarded-For` (used for rate limits only) |

In production put a TLS reverse proxy in front with its access log switched off (with Caddy:
no `log` directive), and back up the database and the pepper separately.

## Deploy

A small server in the EU is plenty (1 vCPU, 1 GB). Debian 12 or Ubuntu 24.04, with a domain
pointing at it. The files are in [deploy/](deploy).

```bash
# Node 22 (NodeSource), Caddy, git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt-get install -y nodejs caddy git

# The code, and only the API's own dependencies
sudo git clone https://github.com/SwiftAkira/umbra /opt/umbra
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
  sockets; the backup job has no network at all. Caddy writes no access log.
- **Paddle:** create the six prices (three plans × month/year) and the three trip passes
  (one-off prices: 1 week, 2 weeks, 1 month) and put their ids in `UMBRA_PADDLE_PRICES`. Add a
  notification destination `https://api.example.com/webhooks/paddle` for the `subscription.*`
  events and `transaction.completed` (trip passes), and put its secret key in
  `PADDLE_WEBHOOK_SECRET`. For recovery,
  Manage subscription and plan changes, an API key in `PADDLE_API_KEY` with `transaction.read`,
  `customer.read`, `customer_portal_session.write`, `subscription.read` and `subscription.write`. The website's
  checkout page needs the client-side token (repository variable `PADDLE_CLIENT_TOKEN`), and Paddle
  has to approve the website's domain.

## Endpoints

| | | |
| --- | --- | --- |
| `POST /v1/accounts` | | New account → `{account_number}`, shown once |
| `POST /v1/login` | `{account_number, device_name, platform, replace_device_id?}` | → `{device_token, device, account}`. At the device limit: `409 device_limit` with the devices, so one can be replaced. |
| `GET /v1/account` | Bearer device token | Plan, billing period, access, devices, data used this month, `manage` (the subscription can be managed in Paddle's portal), `data.extra_bytes` (the promise's extra data, included in `limit_bytes`), and `outage` (`month_minutes`, `down_days`, `extra_bytes_per_day`) |
| `POST /v1/account/outage` | Bearer device token | `{days: {"2026-11-13": 95, …}}`: minutes per day (UTC) this device wanted Umbra Cloud and nothing got through while the network worked, each a running total; the API keeps the most any device reported. Last 40 days, 0–1440 each, 30 reports per account per hour. Each new full day down in a month adds the plan's extra data and alerts the owners. → `{month_minutes}` |
| `POST /v1/account/portal` | Bearer device token | `{url}`: a signed-in link to Paddle's customer portal for this subscription (cancel, change the card, invoices) |
| `POST /v1/account/plan` | Bearer device token | `{plan, billing}`: switches the subscription to that price, prorated now (Paddle charges or credits the difference). `202`; the plan here changes when Paddle's `subscription.updated` arrives. `409 same_plan`, `502 paddle_error` with Paddle's `code`. 10 billing calls per account per hour. |
| `GET /v1/servers` | Bearer device token | `{refresh_after, servers: [{id, name, premium, links}], backup, device, crackdown}`: share links with this device's credentials, in the installer's format; `backup.key` decrypts this group's part of the backup lists, and `device` is what to fill into their links; `crackdown` is crackdown mode or `null` (`refresh_after` drops to 10 minutes while it's on). `402` unpaid, `403` data limit reached. |
| `GET /v1/list` | | The signed backup server list (docs/fleet.md, "Backup lists"): `{payload, sig}`. Public, cacheable for 5 minutes; `404` without a signing key. |
| `POST /v1/servers/:id/unreachable` | Bearer device token | The app couldn't connect to this server but got through another one. Two accounts (one in a group with a single paying account) within an hour mark it blocked: an alert, and rotation if set up. Kept in memory only; 10 per account per hour. → `202` |
| `DELETE /v1/devices/:id` | Bearer device token | Signs that device out (or this one) |
| `PATCH /v1/devices/:id` | Bearer device token | `{name}` (1–40 characters): rename a device of this account ("Mum's phone") |
| `POST /v1/account/link` | Bearer device token | A code to add another device without the account number (family, a new phone): `{code: "K7PQ-4XMZ", expires_at, url}`. 8 characters without look-alikes, 10 minutes, single use; a new one replaces the last. `url` is the website's page for it (the QR code), next to the checkout unless `UMBRA_LINK_URL` is set. 10 per account per hour. |
| `POST /v1/link` | `{code, device_name, platform, replace_device_id?}` | Adds this device with such a code: the same answers as `/v1/login` (including `409 device_limit`; the code stays valid for the retry). Wrong codes share the wrong-number limits. |
| `POST /v1/account/number` | Bearer device token | Swaps the account number for a new one |
| `GET /v1/checkout?pass=7` | Bearer device token | A trip pass (7, 14 or 30 days): `{price_id, url}` like a plan's. `409 subscribed` while a subscription is running (it covers trips too). |
| `GET /v1/checkout?plan=&billing=` | Bearer device token | `{price_id, custom_data, url}`: the app opens `url`, the website's checkout page, which opens Paddle's checkout for this account |
| `POST /v1/recover` | `{email, invoice_number}` | Lost the account number: the invoice number from a Paddle receipt plus the email it was paid with (both checked against Paddle's records) → `{account_number}`, a new one. The old number stops working; devices stay signed in. Every mismatch gets the same `404 no_match`; 5 tries per address per hour. |
| `POST /webhooks/paddle` | Paddle-Signature | Subscription changes |
| `GET /agent/users` | Bearer agent token | `{users: [{email, uuid, hy2_password}]}`: who may connect to this server right now (its own group only; premium servers only Totality; a retired server gets nobody) |
| `POST /agent/usage` | Bearer agent token | `{month?, devices: {<device id>: bytes}}`: traffic since the last report; only devices in this server's group count |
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
| `GET /internal/promise?month=YYYY-MM` | Bearer admin token | Accounts Umbra didn't work for for a full day or more that month (default: this month): minutes, down days, the extra data they got, plan and group (worth a look: something is likely blocked for them) |
| `GET /internal/crackdown` | Bearer admin token | `{current, manual}`: crackdown mode now (`{reason: manual\|blocks\|dates, until, note}` or `null`), and the switch set by hand |
| `PUT /internal/crackdown` | Bearer admin token | `{on, hours, note?}`: crackdown mode on (or off) by hand for 1–1440 hours, over the automatic rules |
| `DELETE /internal/crackdown` | Bearer admin token | Back to automatic: sensitive dates and waves of blocks (docs/fleet.md, "Crackdown mode") |
| `GET /internal/servers` | Bearer admin token | Every server: group, active, joined, seconds since its agent last checked in, `quiet` (an active, joined server silent for over 10 minutes), `retire_at` while draining, `blocked_since`, `placement`, `rotatable`, `relay` (port, CDN name, the address its record points at) |

## Built against censors

- **Servers in small groups.** An account only ever sees its own group's servers, so an account
  signed up by a censor can't harvest the fleet, and refreshing reveals nothing new.
- **No free trial,** and no server list before payment.
- **Rate limits** on sign-ups and on wrong account numbers (in memory only).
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
Reports come from the customer's own device and are taken at their word: free days and data cost
little. Outage days are deleted with the data use (3 months).

## Not done yet

Servers run the fleet agent from the server tool (`umbra fleet …`, see
[docs/fleet.md](../../docs/fleet.md)). What's still to do is tracked in
[docs/progress.md](../../docs/progress.md).
