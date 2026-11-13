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

1. **Account API, follow-ups:**
   - Account recovery from the Paddle receipt (check what the receipt actually shows: transaction
     id? subscription id?)
   - Paddle checkout page on our own domain (or server-created transactions)
   - Deployment: small EU server, Caddy in front with no access log, backups of the DB and,
     separately, the pepper
   - Pruning: exposures older than ~90 days, paddle_events older than ~30 days
2. **Onboarding servers** — a few servers built into the app, running the same disguises, that
   only reach the account API (and the payment page): Xray routing on a separate inbound,
   everything else blackholed. Used for sign-up, payment and fresh servers from inside China.
3. **Fleet agent** on each server (in progress) — pulls its group's users from the API and
   applies the difference live through Xray's API; reports per-user traffic to `/internal/usage`.
   **Verified on Xray 26.10.31** (experiment: real installer in a sandbox, API enabled, users
   added/removed while running, downloads through each protocol):
   - `xray api adu` adds users live to all three inbounds (stealth, stealth-http, turbo),
     including Hysteria2. The JSON it reads must be full inbounds: give each a dummy
     `"listen": "127.0.0.1", "port": 1` or it refuses ("Listen on AnyIP but no Port(s)").
   - `xray api rmu -tag=<inbound> <email>` removes live; new connections are refused everywhere.
   - Per-user counters (`statsquery -pattern user>>>`) are accurate on every protocol (~3.0 MB
     for a 3 MB download; which of up/down gets it varies, so add both). Needs `stats: {}` and
     `policy.levels.0.statsUserUplink/Downlink`, and `api.listen` on localhost.
   - **An open Turbo (Hysteria2) session survives `rmu`** until the client reconnects (Stealth
     and Stealth+ are cut off at once). So after removing users the agent must recycle the
     turbo inbound (drops all Turbo sessions on that server for a moment; apps reconnect).
   - Users added through the API live only in memory: after an Xray restart the agent re-adds.
   - Test pitfall: `NO_PROXY=127.0.0.1` makes curl skip even an explicit `--socks5` proxy, so
     downloads silently go direct. Unset it in tests (e2e.sh does).
   Design:
   - **Per-server agent tokens** (a seized server must not be able to list other groups' users,
     report usage for them, or add servers to the lists); a separate admin token for managing
     servers stays off the servers.
   - Agent in bash inside the `umbra` tool (`umbra fleet info|join|sync`), run every minute by a
     systemd timer; usage counters reset on read and kept in a spool file until reported.
   - Integration test: API + real installer in fleet mode + agent sync + downloads.
4. **IP rotation** across 4–5 smaller providers and many IP ranges: make-before-break (new IP
   in the list first, old one off 30–60 min later), daily per server plus at once when blocked.
5. **CDN fallback route** (XHTTP through a CDN), moved up after the October 2026 wave.
6. **Signed backup server lists** on several big clouds (Ed25519-signed, encrypted), and a
   **"before you travel" check** in the app (sign in, connect once, store everything).
7. **App integration** — sign-in screen with the account number, fetch the server list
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
8. **Burner detection** — accounts whose servers keep getting blocked soon after they see them
   get moved to a quarantine group (uses the `exposures` table).
9. Later: BV + Apple Developer (iPhone app in the EU App Store), Umbra Home box (pre-orders,
   UPnP port opening, relay fallback), Windows code signing, trademark check (other companies
   use the name Umbra), lawyer session (terms, privacy policy, ACM telecom registration).

## Research notes (November 2026)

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
