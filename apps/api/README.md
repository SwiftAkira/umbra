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
no connection times, no sites, no request logs. Dates are kept to the day.

## Run it

Node 22.18 or newer runs the TypeScript directly, so there's no build step.

```bash
export UMBRA_PEPPER=$(openssl rand -hex 32)       # keep it: without it no account number works
export UMBRA_FLEET_TOKEN=$(openssl rand -hex 32)  # for the servers themselves
export PADDLE_WEBHOOK_SECRET=pdl_ntfset_...       # from Paddle → Notifications
export UMBRA_PADDLE_PRICES='{"pri_...": "umbra:month", "pri_...": "umbra:year"}'
pnpm --filter @umbra/api start                    # http://127.0.0.1:8080
```

| Variable | Meaning |
| --- | --- |
| `UMBRA_PEPPER` | Secret mixed into account-number hashes. **Never change or lose it**: every account number would stop working. |
| `UMBRA_FLEET_TOKEN` | Bearer token for `/internal/*` |
| `PADDLE_WEBHOOK_SECRET` | Secret key of the Paddle notification destination |
| `UMBRA_PADDLE_PRICES` | JSON: Paddle price id → `"<penumbra\|umbra\|totality>:<month\|year>"` |
| `UMBRA_DB` | SQLite file (default `umbra.db`) |
| `HOST`, `PORT` | Where to listen (default `127.0.0.1:8080`) |
| `TRUST_PROXY` | `1` behind a reverse proxy that sets `X-Forwarded-For` (used for rate limits only) |

In production put a TLS reverse proxy in front with its access log switched off (with Caddy:
no `log` directive), and back up the database and the pepper separately.

## Endpoints

| | | |
| --- | --- | --- |
| `POST /v1/accounts` | | New account → `{account_number}`, shown once |
| `POST /v1/login` | `{account_number, device_name, platform, replace_device_id?}` | → `{device_token, device, account}`. At the device limit: `409 device_limit` with the devices, so one can be replaced. |
| `GET /v1/account` | Bearer device token | Plan, access, devices, data used this month |
| `GET /v1/servers` | Bearer device token | `{refresh_after, servers: [{id, name, premium, links}]}`: share links with this device's credentials, in the installer's format. `402` unpaid, `403` data limit reached. |
| `DELETE /v1/devices/:id` | Bearer device token | Signs that device out (or this one) |
| `POST /v1/account/number` | Bearer device token | Swaps the account number for a new one |
| `GET /v1/checkout?plan=&billing=` | Bearer device token | `{price_id, custom_data}` for Paddle checkout |
| `POST /webhooks/paddle` | Paddle-Signature | Subscription changes |
| `GET /internal/groups/:id/users` | Bearer fleet token | `{users: [{email, uuid, hy2_password}]}`: who may connect to that group's servers right now |
| `POST /internal/usage` | Bearer fleet token | `{month?, devices: {<device id>: bytes}}`: traffic since the last report |
| `PUT /internal/servers/:id` | Bearer fleet token | Add or change a server (group, address, REALITY and Hysteria2 settings) |
| `DELETE /internal/servers/:id` | Bearer fleet token | Take a server out of the lists |

## Built against censors

- **Servers in small groups.** An account only ever sees its own group's servers, so an account
  signed up by a censor can't harvest the fleet, and refreshing reveals nothing new.
- **No free trial,** and no server list before payment.
- **Rate limits** on sign-ups and on wrong account numbers (in memory only).
- **Exposures** (which account was shown which server) are kept for spotting accounts whose
  servers keep getting blocked soon after.

## Billing

Paddle is the merchant of record. Checkout passes `custom_data: {account_id}`; webhooks then set
the plan and access: until the end of the paid period plus 3 days of grace for late renewals,
and to "now" when a subscription is paused or canceled. Every notification's signature and
timestamp are checked, retries are recognised by event id, and an older event never overrides a
newer one.

## Not done yet

See [docs/progress.md](../../docs/progress.md): the fleet agent that applies the user lists on
each server, onboarding servers, account recovery from the Paddle receipt, and the app's sign-in.
