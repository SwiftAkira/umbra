# Umbra: progress and plan

Working notes for turning Umbra into a paid service. Read this first when picking the work back
up; update it whenever something is done or decided. Newest status at the top of each list.

Last updated: 2026-11-13

## The goal

Sell Umbra while keeping what makes it work: it gets through the Great Firewall.

- **Main priority:** once installed, Umbra must start and recover **from inside China** (and
  other countries that block VPNs), including signing up, paying and getting fresh servers when
  all of yours are blocked.
- **Out of scope for now:** downloading the app inside China. Customers install it abroad,
  before they travel.
- **Bootstrap:** start with a few hundred euros, sell by hand to the first 50–100 customers,
  automate when manual work gets too much. Two people run it up to ~20,000 users.

## Decisions

| Topic | Decision | Why |
| --- | --- | --- |
| Products | **Umbra Cloud** (our servers, subscription) and **Umbra Home** (a Raspberry Pi with everything installed, €149 incl. the first year, then €29.99/yr). Self-hosting stays free. | Home keeps the home-IP advantage and costs almost nothing to run |
| Plans (Cloud) | **Penumbra** €4.99/mo or €39.99/yr: 30 GB, shared servers, 2 devices. **Umbra** €9.99/mo or €69.99/yr: 200 GB, full-speed servers, 5 devices. **Totality** €19.99/mo or €149.99/yr: unlimited (fair use), premium routes into China, 10 devices. | Data limits via Xray's per-user counters; speed via separate server pools, not throttling |
| Accounts | **Mullvad-style 16-digit account numbers**: no email, no password. Stored as HMAC with a pepper outside the DB. | Privacy; nothing to leak; no email confirmation that fails from China |
| Login providers | Not Firebase/Auth0/Clerk/Supabase Auth | Google blocked in China; Auth0 CDN blocks reported; Supabase blocked in India (Feb 2026) and UAE (2025); we need to control the domains |
| Logs | No activity logs. The server installer already sets Xray's access log to `none`. Only monthly data totals per account. | Selling point; NL has no data-retention duty since 2015 |
| Payments | Paddle (merchant of record, handles VAT). Mollie for the boxes (Paddle is digital only). Later: Apple in-app purchase, and a processor with UnionPay/Alipay (e.g. FastSpring) for people renewing from China. | Paddle lacks Alipay/PayPal China |
| Free trial | **No free trial**; money-back guarantee instead | Free trials let censors harvest server addresses for free |
| Support | Discord server with a ticket bot, announcements channel as the status page, plus an in-app help page and a support email on a provider that works in China (not Gmail) | Discord is blocked in China |
| Test builds | `dev` branch → rolling `dev-build` pre-release, versions like `0.1.6-52`, own update feed | Test before the public gets it (docs/updates.md) |

## Done

- **Fleet follow-ups:** `sudo umbra doctor` on a fleet server now checks the sync timer, the age
  of the last successful sync (warns after 5 min), that the account API accepts the server's
  token, that Xray's API answers, and data use waiting to be reported; on an onboarding server it
  says which hosts and ports get through. The API keeps each server's last check-in time (nothing
  about customers), `GET /internal/servers` shows every server with `quiet` (active, joined and
  silent for over 10 min), and a monitor checks once a minute: one alert when a server goes quiet,
  one when it's back, posted to Discord when `DISCORD_WEBHOOK_URL` is set (mentions disabled) and
  always to the log. Older databases get the new columns on start. `fleet.sh` now also runs
  `umbra doctor` and checks the check-in. 47 API tests.
- **Onboarding servers** (`umbra onboarding on|off|info|status`, docs/fleet.md): the server only
  reaches the listed hosts and ports (account API, checkout page, `*.paddle.com`, plus public DoH
  on 443) and blocks the rest. Sniffing with `routeOnly: false` makes it connect to the sniffed
  name, so domain fronting can't reach another address: proven by a control run (with
  `routeOnly: true` an attacker's client reached a hidden site; with false it gets the allowed
  host). The API keeps them in `onboarding_servers` (never given to accounts, addresses shared for
  rate limits; `GET /internal/onboarding` for app builds and backup lists).
  `apps/server/test/onboarding.sh` in CI. Fixed on the way: settings given with a command
  (`UMBRA_ONBOARDING_PORTS`) now win over the saved state. The app side (connecting through them
  when nothing else works) is part of "App integration".
- **Account API follow-ups:** account recovery (`POST /v1/recover`: invoice number + email from
  the Paddle receipt, checked against Paddle's API, so no email is stored; same answer for every
  mismatch); daily cleanup (webhook ids 30 days, exposures and data use 3 months); the website's
  checkout page (apps/web/checkout, opens Paddle's overlay with custom_data {account_id};
  `/v1/checkout` returns its link); deployment (apps/api/deploy: hardened systemd unit, daily
  `VACUUM INTO` backup timer, Caddy without access log, step-by-step in apps/api/README.md);
  client address = last X-Forwarded-For entry; per-address limits skip the fleet's own
  addresses. 38 API tests, 5 website tests.
  **Needs from the owners before launch:** a domain for the API, a small EU server, a Paddle
  account (6 prices, webhook destination, read-only API key, client-side token as repository
  variable `PADDLE_CLIENT_TOKEN`, domain approval for the website).
- **Fleet agent** (`umbra fleet info|join|sync|status|leave` in apps/server/install.sh, guide in
  docs/fleet.md): a server joins with its own agent token; a systemd timer syncs every 30 s,
  adding/removing customers live through Xray's API, restarting the Turbo inbound after removals
  (open Hysteria2 sessions outlive `rmu`), and reporting per-customer data (spooled if the API is
  down). The API now has per-server agent tokens (`/agent/users`, `/agent/usage`, own group only;
  premium servers only Totality; retired servers get nobody) and a separate admin token for
  `/internal/servers`. `apps/server/test/fleet.sh` (in CI) runs the whole lifecycle with the real
  API and a real server: pay → access on every protocol → data used → cancel → refused, Turbo too.
  30 API tests.
- **Account API, first version** (`apps/api`, on `dev`): Hono + Node's built-in SQLite, runs
  the TypeScript directly (`node src/main.ts`). Account numbers (HMAC + pepper), devices with
  their own token and Xray credentials (VLESS uuid + Hysteria2 password), device limits per plan,
  server list per account group (share links in the installer's format, verified with the app's
  parser), exposures, Paddle webhooks (signature + timestamp, retries, out-of-order events,
  3-day grace), data limits from fleet usage reports, fleet endpoints, rate limits in memory,
  no request logs. 25 tests in apps/api/test. See apps/api/README.md.
- **Test builds from `dev`** (commits 2c07519, 52236e4): first run failed only on Linux (RPM
  refuses `-` in versions); fixed by building just .deb + AppImage for test builds. Verified:
  `dev-build` pre-release "Umbra test build 0.1.6-52" has every installer plus latest.json and
  android-update.json, and the public "latest" release is still v0.1.5.
- **Research** (summarised below).
- **Business case** with costs and revenue for 1k–1M users, as a shared page (outside the repo).

## Next (in order)

1. **IP rotation** across 4–5 smaller providers and many IP ranges: make-before-break (new IP
   in the list first, old one off 30–60 min later), daily per server plus at once when blocked.
2. **CDN fallback route** (XHTTP through a CDN), moved up after the October 2026 wave.
3. **Signed backup server lists** on several big clouds (Ed25519-signed, encrypted), and a
   **"before you travel" check** in the app (sign in, connect once, store everything).
4. **App integration** — sign-in screen with the account number, fetch the server list
   through the tunnel every 15–30 min, show plan/data used, device list.
   - **Sign-in options (proposed, not decided):** (a) add a device from one that's already
     signed in: the new device shows a short code/QR, the old one approves with Face ID or a
     fingerprint (like Signal/WhatsApp linking); works everywhere incl. Linux and from China.
     (b) Optional biometric lock for opening the app / showing the account number.
     (c) Real passkeys later, once there's a BV + Apple Developer account: needs native bridges
     (iOS/macOS AuthenticationServices, Android Credential Manager, Windows WebAuthn API) because
     the webviews don't expose WebAuthn; our own domain with apple-app-site-association and
     assetlinks.json; Windows Hello passkeys don't sync; Linux has none; cross-device QR sign-in
     relies on Apple/Google relays, unverified in China. The account number always stays as the
     master key.
5. **Burner detection** — accounts whose servers keep getting blocked soon after they see them
   get moved to a quarantine group (uses the `exposures` table).
6. Later: BV + Apple Developer (iPhone app in the EU App Store), Umbra Home box (pre-orders,
   UPnP port opening, relay fallback), Windows code signing, trademark check (other companies
   use the name Umbra), lawyer session (terms, privacy policy, ACM telecom registration).

## Research notes (November 2026)

- **Xray 26.10.31 live user changes (tested):** `xray api adu` adds users to all three inbounds
  (VLESS REALITY, VLESS XHTTP, Hysteria2) while running; its JSON must be full inbounds, so give
  each a dummy `"listen": "127.0.0.1", "port": 1`. `rmu` removes; new connections are refused at
  once. Per-user counters (`statsquery -pattern user>>>`) are accurate on every protocol (which of
  up/down gets the bytes varies; add both). **An open Hysteria2 session survives `rmu`**; `rmi` +
  `adi` of the turbo inbound (from the server's own config) cuts it, after which API users must be
  re-added; clients reconnect by themselves. API-added users live only in memory.
  Test pitfall: `NO_PROXY=127.0.0.1` makes curl skip even an explicit `--socks5`.

- **Censors harvest server lists from VPN apps.** Geedge leak analyses: ProtonVPN's server-list
  API found via debug output and queried directly (~5,800 IPs, ~200 more by reconnecting
  repeatedly); Windscribe's fleet scraped; Psiphon IPs pushed to a blocklist hourly (~70k);
  Lantern blocked by domain plus IPs clustered in 38 /16s on one cloud; a program extracts
  signatures from VPN apps. → API returns only the account's own group, needs a paid account,
  rate-limited, no debug output, refreshes reveal nothing new, spread IP ranges, assume the
  app's contents are known. Source: geedge.lantern.io findings.
- **Chinese "airports" since the April 2026 crackdown:** closed shareable subscription links,
  moved to their own app + login code, one-time subscription links that expire in ~5 min, some
  only serve the list to allow-listed IPs, update subscriptions through a working node.
- **Late-October 2026 wave:** mostly by port; VLESS and Hysteria2 hit hardest (most used); IPs
  blocked after repeated port changes; some carriers throttle UDP. Advice: three methods side
  by side plus a CDN node.
- **Most common failure of commercial VPNs in China:** the app can't reach its own website to
  sign in or fetch servers. Public DoH resolvers (1.1.1.1, 8.8.8.8, …) are blocked in China
  since 2023; Umbra already sends DoH through the tunnel (packages/xray-config/src/build.ts).
- **Reddit can't be read** by the research tools (requests refused); findings come from X
  posts, Chinese community blogs, guides and the Geedge leak analyses.
