# Code review and hardening: handoff

**A first review has been done (November 2026).** What it found, what it fixed and what is still
open is at the end: [After the review](#after-the-review). The rest of this page is the original
brief, kept for the next reviewer; where the review changed something, the brief says so.

For the reviewer hardening Umbra before launch. It covers what the system is, how to run and
test it, where the trust boundaries are, and the areas we most want looked at, in priority order.
The history and the reasons behind decisions are in [progress.md](progress.md) ("Decisions" and
"Done").

**Ground rules.** Work on a branch from `dev` and open pull requests into `dev`: every push to
`dev` publishes a test build ([updates.md](updates.md)), and CI must stay green. The repository is
**public**, so no secrets, customer data or exploitable details in commits, issues or PR
descriptions: report anything serious to the owners privately.

## What Umbra is

An anti-censorship VPN built on Xray-core, sold as **Umbra Cloud** (a subscription or a one-off
trip pass) to foreigners in China, Chinese people abroad visiting home, and people in other
censored countries. The goals are that it keeps working where VPNs get blocked, and that it gives
a censor (or anyone) as little as possible to learn or seize. Nothing is live yet: no real
customers, no production servers, Paddle not set up.

## The repository

| Path | What | Stack |
| --- | --- | --- |
| `apps/client` | The app: desktop (macOS, Windows, Linux) and mobile (Android; iPhone sideloaded) | Tauri 2, React 19, TypeScript, zustand |
| `apps/client/tauri-plugin-vpn` | Native side: runs Xray (TUN or system proxy), HTTP requests outside the tunnel, opening links | Rust (desktop), Kotlin (Android), Swift + PacketTunnel (iOS) |
| `apps/client/native/xraybridge` | Xray-core embedded on mobile | Go (gomobile) |
| `packages/xray-config` | Share-link parser and Xray client config builder (routing, DNS, failover) | TypeScript |
| `apps/api` | The account API: accounts, devices, billing (Paddle), fleet, rotation, backup lists, CDN relays, crackdown mode, the promise | Node 22.18+ running TypeScript directly, Hono, `node:sqlite` |
| `apps/server/install.sh` | The server tool (`umbra …`): install, users, port hopping, fleet agent, onboarding mode, CDN relay, doctor | Bash (~1650 lines), Xray-core, systemd, iptables |
| `apps/web` | Website: landing page, checkout page (opens Paddle), the "add this device" page | Vite, TypeScript |
| `.github/workflows` | CI (`ci.yml`), app builds and releases (`build.yml`), the website | GitHub Actions |
| `docs/` | `fleet.md` (operating servers), `anti-censorship.md` (protocol choices), `testing.md`, `progress.md` | |

## Running and testing

```bash
pnpm install
pnpm test                                   # unit tests: API (~180), app, website, xray-config
pnpm -r typecheck
pnpm demo                                   # the whole flow locally: API, test checkout, Paddle stand-in, app in the browser
pnpm --filter @umbra/client e2e             # 12 browser flows against the demo (Playwright)
cargo test --locked --manifest-path apps/client/src-tauri/Cargo.toml -p tauri-plugin-vpn   # the desktop engine's guard and root runner
apps/server/test/e2e.sh                     # real Xray: every protocol, incl. the CDN relay through a stand-in edge
apps/server/test/fleet.sh                   # real API + real server in fleet mode: pay, access, usage, cancel, relay naming
apps/server/test/onboarding.sh              # sign-up servers only reach the allowed hosts
apps/server/test/rotation.sh                # a server replaced by a new one, make-before-break
shellcheck -S warning apps/server/install.sh apps/server/test/*.sh
```

CI runs all of the above on every push (`.github/workflows/ci.yml`). [testing.md](testing.md)
explains the demo and the staging setup.

## What's stored, and where the secrets are

The account API keeps everything in one SQLite file (`apps/api/src/store.ts` lists the tables):

| Data | Stored as | Notes |
| --- | --- | --- |
| Account number (16 digits, the only credential) | HMAC-SHA256 with `UMBRA_PEPPER` | No email, name or password anywhere |
| Device tokens (`umb_…`) | SHA-256 | Each device also has a VLESS UUID and a Hysteria2 password **in plain text**: servers need them, and the API hands them out |
| Agent tokens (`umbs_…`, one per server), enrollment tokens (`umbe_…`), link codes | Hashed | |
| Plan, access until, Paddle subscription and customer ids | Plain | Paddle holds the email and payment details |
| Data used per month, outage minutes per day, "exposures" (which account saw which server) | Plain | Deleted after 3 months |
| Servers: address, REALITY public key, short id, paths, Hysteria2 obfs password and cert pin | Plain | Private keys stay on the servers |
| Trip-pass payments (Paddle transaction id, account, days) | Plain | So a refund takes back what that payment gave; deleted after 6 months |
| Admin log: what was changed through `/internal`, when, from which address | Plain | The owners' addresses, never a customer's; deleted after 6 months |

**Secrets on the API server** (`/etc/umbra-api/env`, see `apps/api/deploy/env.example`):

- `UMBRA_PEPPER`, `UMBRA_ADMIN_TOKEN`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_API_KEY`.
- Cloud provider tokens (rotation creates and deletes servers).
- `CLOUDFLARE_API_TOKEN` (relay DNS).
- `UMBRA_LIST_SIGNING_KEY` (Ed25519, signs the backup lists), and with a root key kept off the
  server, its certificate `UMBRA_LIST_CERT` (not secret).
- Upload keys for the list mirrors.

**Elsewhere:**

- **Fleet servers:** their own agent token.
- **Apps:** their device token, in the webview's `localStorage`.
- **CI:** the updater signing key and the Android keystore.

Nightly backups of the database are plain `VACUUM INTO` copies (`apps/api/deploy`).

## Threat model, in short

- **Censors** (the GFW and others). Blocking IPs, ports and protocols; active probing; signing
  up to harvest server addresses; seizing a server; taking the app apart. Defences:
  - Small server groups: an account only ever sees its own group.
  - No free trial.
  - Rotation to fresh addresses.
  - REALITY (no fingerprintable certificate of our own).
  - Signed and per-group encrypted backup lists.
  - A CDN relay whose port answers only the CDN.
  - Sign-up servers that reach only our own hosts.
- **Abusive customers.** Sharing an account (device limits), using more than paid for (data
  limits enforced by the servers' agents), gaming the promise (see 1 below), and charging back
  after a pass.
- **Attackers on the API.** Guessing account numbers or link codes, forging Paddle webhooks,
  stealing the admin token, using the API to reach Paddle, Cloudflare or cloud providers.
- **Supply chain.** The installer every server runs as root, the Xray downloads, npm, cargo and
  Go dependencies, and the GitHub Actions used to build and sign the apps.

## Where to look first

In order of how worried we are. Each item names the code.

1. **The promise can be gamed** (`apps/api/src/promise.ts`, `POST /v1/account/outage` in
   `apps/api/src/app.ts`).
   - **How it works:** apps report the minutes Umbra "didn't work". Every full 24 hours in a
     month gives 2 free days (the next Paddle payment moves back) and extra data.
   - **The problem:** reports are self-reported and taken at face value. A modified client can
     report 1440 minutes every day and get about 60 free days a month, so it never pays again.
   - **Needs:** a cap per month and/or corroboration from the server side before launch. For
     example, count a day only when the account's servers were also failing for others, or when
     the agents saw no traffic from that account.
   - Owners decide the policy; the code needs the guard.
2. **The admin surface.** `/internal/*` sits on the public API behind one static bearer token
   (`isAdmin`, constant-time compare). From there it can:
   - change servers;
   - start rotations (which create and delete cloud servers);
   - switch crackdown mode;
   - see accounts that reported outages.

   Consider binding it to localhost or a private network, an IP allowlist or mTLS, separate
   tokens per purpose, and an audit log.
3. **The backup-list signing key lives on the API server** (`apps/api/src/backuplist.ts`). It
   needs to be there because lists are rebuilt automatically when servers change. Anyone who gets
   it can sign lists that every app trusts, though the server parts are encrypted per group. Look
   at:
   - offline or HSM signing;
   - several pinned keys in the app so the key can be rotated (the app pins one key today:
     `VITE_UMBRA_LIST_KEY`);
   - the app doesn't enforce the list's `expires_at` yet (`apps/client/src/lib/account/backup.ts`);
     newer lists always win, so the risk is a stale list for a fresh install.
4. **Server bootstrap and the installer** (`apps/server/install.sh`, `userData()` in
   `apps/api/src/rotation.ts`). New fleet servers run the installer from the `main` branch's
   raw URL as root, with no pinned commit or signature. The installer checks Xray's SHA-256
   against the `.dgst` file from the same GitHub release, which protects against a corrupted
   download but not a compromised release. Also review:
   - every place API data reaches a shell command: the fleet agent validates the user list with
     `jq` and regexes before calling `xray api`;
   - the systemd units;
   - the iptables rules (port hopping, CDN relay), including IPv6 and hosts with ufw or
     firewalld.
5. **Secrets in the app.**
   - **Token storage:** the device token sits in the webview's `localStorage`, which on desktop is
     plain text on disk. Consider the OS keychain.
   - **The native `http_request` command** (`tauri-plugin-vpn/src/desktop/mod.rs`, plus the
     Kotlin, Swift and Go versions) takes any URL and headers from the webview. CSP is strict
     (`apps/client/src-tauri/tauri.conf.json`), but limiting it to the API and the list mirrors
     would contain a webview compromise.
   - It also reads the whole response before cutting it at 1 MB.
   - `open_url` only allows https.
6. **Guessing and rate limits** (`apps/api/src/ratelimit.ts`, `secrets.ts`). All limits are in
   memory: they reset on restart and aren't shared if the API ever runs twice.
   - **Account numbers:** 16 digits, HMAC'd. A leak of both the database and the pepper allows
     an offline search of 10^16.
   - **Link codes:** 8 characters from 31, valid 10 minutes, single use.
   - **Exemptions:** per-address limits skip the fleet's own addresses (traffic through
     sign-up servers).
7. **Billing edge cases** (`apps/api/src/paddle.ts`, `app.ts` webhook handler,
   `store.applyPass` / `applySubscription`).
   - **What's covered:** signature with 5-minute tolerance, event-id dedupe, older events never
     override newer ones.
   - **Not handled:** refunds, chargebacks and `adjustment.*` events. A refunded trip pass keeps
     its access, and a refunded subscription keeps its access until Paddle cancels it.
   - **Account recovery:** invoice number + email (`POST /v1/recover`) is a social-engineering
     path worth a look.
8. **Third-party API reach.**
   - **Tokens:** the Cloudflare token must be scoped to one zone's DNS (`apps/api/src/cdn.ts`),
     and the provider tokens can create and delete servers (`providers.ts`, `rotation.ts`: there
     are caps per group and per day).
   - **Paddle calls customers can trigger:** an outage report can trigger a Paddle subscription
     update (rate-limited, once per down day).
   - **Demo-only settings must never be set in production:** `PADDLE_API_BASE_URL`,
     `CLOUDFLARE_API_BASE_URL` and `UMBRA_CORS_ORIGINS`. The app's `?minute=` and the preview
     engine only exist in dev builds.
9. **Sign-up (onboarding) servers** (`onboarding_*` in `install.sh`). They let people without
   working servers reach only our API, the checkout and Paddle: Xray sniffs the domain and connects
   to it (`routeOnly: false`), and everything else is blocked. `apps/server/test/onboarding.sh`
   proves a domain-fronting attempt fails. Worth trying other bypasses: IP literals, ECH, QUIC,
   other ports.
10. **CI and releases.**
    - **Action pinning:** actions are pinned by tag (`@v4`), not commit SHA.
    - **Signing:** release signing (Tauri updater, Android keystore) relies on repository secrets,
      and Windows builds are unsigned.
    - **Dependencies:** check the lockfiles (`pnpm-lock.yaml`, `Cargo.lock`, `go.sum`) and the
      update feed (`docs/updates.md`).
11. **Privacy by default.**
    - **Logs:** the API has no request logging, and Xray's access log is off. Check that nothing
      else (Caddy, systemd, Discord alerts with account ids) keeps more than intended.
    - **Data handed out:** what the backup list and `/v1/servers` reveal (by design: an account's
      own group, plus the sign-up servers' links).

## By design (please challenge, but know why)

These are written up under "Decisions" in progress.md:

- An account sees its whole group.
- Group keys are shared by the group.
- Sign-up server links are public; they ship inside the app.
- Device credentials are stored in plain text, because the API hands them to servers and apps.
- Rotation is capped per group so a censor's account can't farm fresh addresses.

## Not proven yet

- **Paddle** has only been tested against the demo's stand-in.
- **The list publisher** is checked against AWS's published SigV4 examples, not a real bucket.
- **The CDN relay** has been tested through a stand-in edge and a stand-in Cloudflare API, not
  the real ones.
- **Phones:** nothing has run on a real phone against a real fleet; staging comes first
  ([testing.md](testing.md), part 3).

## After the review

Done in November 2026 on the items above, in the same order, then what turned up beside them.
"Open" means not done: a decision for the owners, or work that didn't fit. Details are in the
code's own comments and tests, in [apps/api/README.md](../apps/api/README.md) and
[fleet.md](fleet.md); progress.md has the decisions.

| # | Item | Done | Open |
| --- | --- | --- | --- |
| 1 | The promise | A day's minutes only count as far as the day has passed and the account had paid for it (a new account could claim the last 40 days; a trip pass grew by 2 days per made-up day at once). At most `UMBRA_PROMISE_MAX_DOWN_DAYS` (5) down days a month are made up for automatically; more is flagged once, and given or refused per account and month (`PUT /internal/promise/:account`). | The number is the owners' call. Not checked against servers' traffic: that needs per-day activity per account, which isn't kept. |
| 2 | The admin surface | `/internal` answers only addresses on `UMBRA_ADMIN_ALLOW` (this machine by default: use an SSH tunnel). `UMBRA_ADMIN_READ_TOKEN` can only `GET`. After ten wrong tokens an address gets one more try every six minutes, and the owners an alert. Changes are written down (`GET /internal/audit`). `X-Forwarded-For` is only believed from our own proxy. The Caddyfile has the same address check ready. | No mTLS; one token for all changes. |
| 3 | The list signing key | The app accepts several keys (so one can be replaced), or a root key that stays off the server and vouches for the server's key with a certificate that runs out (`list-cli.ts delegate`, `UMBRA_LIST_CERT`). The app enforces `expires_at`, refuses lists dated in the future and lists older than one it has taken, and only learns https mirrors. | Owners: choose one key or two before the first public build. No HSM. |
| 4 | Bootstrap and installer | The API can pin the installer new servers run (`UMBRA_INSTALLER_SHA256`, with `UMBRA_INSTALLER_URL` at a commit) and warns while it isn't. The installer carries Xray's checksums itself instead of trusting the release's own file, checks its own download, validates everything that reaches a shell, a state file or `xray api` (end-anchored), keeps tokens off command lines, writes credentials with a private umask, and applies the relay's firewall so that a failure leaves the port shut (one refused range used to leave it open to everyone). `umbra cdn on` no longer breaks the service (Xray couldn't read the relay's key). | A removed customer keeps service over a connection that's already open (multiplexed connections, a running download): the agent only restarts Turbo. Restarting the other inbounds on every removal would drop everyone each time; it needs a debounce. `umbra.service` isn't hardened further (it couldn't be booted under systemd here, and a bad option would take every server down). The relay's ranges refresh only at boot; its IPv6 rules are untested; hosts with ufw or firewalld weren't tried. `umbra update` fetches the new tool but installs the Xray version the old one names. |
| 5 | Secrets in the app | Native HTTP: http(s) only, 1 MiB read at most, few redirects, never https→http, a body is never re-sent. `open_url` was already https only. | Token still in `localStorage`; `http_request` still takes any address (it must reach user-added subscriptions and learned mirrors). The fix is a native "account request" with the API's address fixed natively plus the OS keychain. iPhone's native HTTP isn't capped yet. |
| 6 | Guessing and limits | IPv6 counted per /64 (each address was its own bucket: no limit at all, and an easy way to use up the shared ceiling). Umbra's own servers' addresses get five times the room instead of none (anyone can connect through a sign-up server). The shared ceilings alert when hit; wrong device codes are counted apart from wrong numbers. Recovery: 5 tries a day per email and per invoice. | Still in memory only. A state-level sender with many addresses can still hold the shared ceiling down and stop sign-ins; lifting it isn't worth what it protects. |
| 7 | Billing | Refunds and chargebacks (`adjustment.*`). A payment from another Paddle customer no longer changes an account that's paid for (it could be "recovered" by whoever paid last, or cut off by a subscription attached and then canceled). Recovery needs a receipt from the customer on record, and alerts. A customer's second subscription takes over cleanly instead of the two fighting. | Add `adjustment.created` and `adjustment.updated` to Paddle's notification destination. Still only tested against the stand-in. |
| 8 | Third-party reach | Demo-only settings are refused without `UMBRA_DEMO=1`, and that is refused with `TRUST_PROXY=1`. | Token scopes at Cloudflare and the providers are set by the owners. |
| 9 | Sign-up servers | **No UDP out.** Routing only sees a UDP session's first address: after one datagram to an allowed resolver the same session reached any address, so the sign-up links in every copy of the app worked as a free UDP VPN (`onboarding.sh` now tries it). A name off the list is refused whatever it resolves to; resolvers only by bare address over TCP 443. | DoH to the resolvers can carry a slow tunnel: closing that means the app not needing public resolvers on a sign-up connection. An allowed name on a shared host (`swiftakira.github.io`) likely reaches the host's other sites: move the checkout page to a domain of its own. |
| 10 | CI and releases | Only `main`, `dev` and `v*` tags get the signing keys (every branch push used to); the keys reach only the signing steps. Read-only token for build jobs. Actions pinned to commits. The version string is checked before it reaches job outputs. gomobile at the pinned version. | Rules for who may push to `main`, `dev` and tags (docs/updates.md). Test builds share the release key. Windows unsigned. Geo data files downloaded at build time aren't pinned by checksum. |
| 11 | Privacy | Caddy no longer logs client addresses on errors. Checkout links carry the account id in the `#fragment`, which never reaches the website's host. | Alerts (Discord, and the journal) name account ids with what happened to them; keep the Discord server small, and cap the journal's retention on the API server. |

Beside the list:

- **A server link could make Xray write files on the device** (in whole-device mode, as root):
  an XHTTP link's free-form `extra` settings were handed to Xray as they were. Fixed in the config
  builder, and the desktop engine now checks every config before it runs (no file settings, no
  remote control, only the app's kinds of inbound, nothing listening beyond the computer). The
  mobile bridge has no such check yet (it's sandboxed).
- **The script that runs as root for whole-device mode** (macOS, Linux) lived in the app's folder
  and wrote its log there: another program of the same user could swap it while the password
  prompt was open. Now passed inline, with a log folder root makes itself. Open: root still runs
  the app's own Xray binary and reads a config the user owns; a signed helper would close that.
- **A device added with a code could take the account**: get a new account number, open the
  billing portal, change the plan, sign the owner out. Linked devices now can't (API and app).
- **Every new account went to the emptiest group**, which shows a run of new accounts the whole
  fleet, one group each; with the money-back guarantee, nearly for free. `UMBRA_GROUP_FILL` fills
  one group before the next. Off by default: the owners pick the number (progress.md, Next).
- **Private addresses through a server** (its own Xray API on a fleet server, the cloud's
  metadata service): the routing rule alone can be beaten by a name that resolves to a public
  address when it's routed and a private one when it's connected to. Xray 26.10.31 refuses that
  at connect time by default; that's now written into the config rather than left to a default,
  and `e2e.sh` tests it with the routing rule switched off.
- **Signing a device in and out in a loop** made the group's servers restart Turbo every 30
  seconds, dropping everyone on it. New devices are now limited per account (10 an hour, 30 a day).
- The API's address was stored like a setting, so an update that moved Umbra Cloud never reached
  installed apps; it follows the build now unless set by hand.

Open, and worth doing before many customers: credentials per server instead of per group (a
seized server knows what the group's other servers accept); deleting accounts that never paid;
encrypting database copies before they leave the server; `allowBackup="false"` on Android.
