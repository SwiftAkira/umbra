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

## Adding a server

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
     --data @tokyo-3.json https://api.example.com/internal/servers/tokyo-3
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

## Retiring or replacing a server

- **Blocked or retired:** `DELETE /internal/servers/<id>` with the admin token. Customers stop
  seeing it in their lists right away, and its agent removes everyone on the next sync.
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
sudo umbra onboarding on api.example.com swiftakira.github.io '*.paddle.com'
sudo umbra onboarding info | curl -X PUT -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" \
  -H 'content-type: application/json' -d @- https://api.example.com/internal/onboarding/onboarding-1
```

- The server's own links become the onboarding links: they go into app builds and, later, the
  signed backup server lists (`GET /internal/onboarding` lists the active ones).
- It routes by the name being visited **and connects to that name** (Xray sniffing with
  `routeOnly: false`), so an allowed name on a connection to some other address leads to the
  allowed host, never the other address. Ports are limited too (`UMBRA_ONBOARDING_PORTS`, default
  443). The public DoH resolvers apps use for DNS (1.1.1.1, 8.8.8.8 and their partners) are
  reachable on 443.
- Assume a censor knows these servers (they're in every copy of the app): they're cheap, few,
  replaced when blocked, and never carry customers. The account API treats their addresses as
  shared, so sign-ups through one aren't held to the per-address limit (only the overall ones).
- A server is either a fleet server or an onboarding server, never both.

## Tests

`apps/server/test/onboarding.sh` checks an onboarding server through every protocol: the API and
the checkout host are reachable (and signing up works), while other names on the same machine,
bare IPs, other ports and domain fronting (with an attacker's client that doesn't rewrite
connections the way the app does) are not.

`apps/server/test/fleet.sh` runs the whole thing on one machine: the account API, a server in
fleet mode, a customer who pays (a signed Paddle webhook), downloads through every protocol, data
used reaching the account, and cancellation taking them off again, Turbo included. CI runs it on
every push.
