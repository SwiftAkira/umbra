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
| Fresh addresses | **Replace whole servers**, not IPs: a new server at the same provider/region/size (cloud-init installs and enrolls it), make-before-break, then delete the old one. Hourly-billed clouds with an API (Hetzner, Vultr, DigitalOcean, Akamai/Linode) are automatic; premium-route hosts without an API change IP in their panel + `umbra address auto`. | Works the same on every provider; reserved/floating IPs differ per provider and some need a restart. Cost: about an hour of extra server time per rotation |
| Simple and Expert | **Simple is the default** and assumes no technical knowledge ("like Apple"): Home is the button, Protected / Not protected, where websites see you, and the location; three tabs (Home, Locations, Settings); one row per location, speed only mentioned when it's a problem; Settings: the plan and data, block ads, connect on open, version, and an **Expert mode** toggle at the bottom that brings back everything (protocols, milliseconds, charts, Usage, advanced settings) | Owners' request: the most user-friendly VPN, with a switch between basic and expert |
| Standing out | Built for where VPNs are blocked (three disguised protocols with automatic failover, self-healing servers, sign-up servers), censors can't harvest the server list (small groups), no email/password/logs, smart routing for Chinese apps by default, Umbra Home. Ideas to add: **gift an account number** (pay abroad for family in China), plain-language status ("your network blocks Turbo, using Stealth") and a public "works in China today" page, the "before you travel" check | Owners: it must offer benefits other VPNs don't |
| The promise | For every full day Umbra doesn't work for someone (the network works, no Umbra route does): 2 free days (the next payment moves back in Paddle) and two days' worth of data, carried into the next month; no refunds | Owners: a free month is too expensive; free days and data cost little and still make it right |
| The promise's limits | A day's outage only counts as far as that day has passed and the account had paid for it. At most **5 down days a month** are made up for automatically (`UMBRA_PROMISE_MAX_DOWN_DAYS`); more is flagged to the owners, who give it per account and month (`PUT /internal/promise/:account`) or not. Whether servers saw traffic from the account isn't checked. | Reports come from the app, and an app can be changed to report 24 hours every day and never pay again. Checking traffic would mean keeping per-day activity per account, which we don't. **Owners: confirm the number 5.** |
| Admin access | `/internal` only answers the API server itself (use an SSH tunnel) unless `UMBRA_ADMIN_ALLOW` lists addresses; an optional read-only token; every change logged with its address | The admin token can create and delete cloud servers: a leaked token alone should be worth nothing |
| Whose account it is | The Paddle customer who paid for the access it has now. While an account has access, a payment from another customer isn't applied (the owners get an alert to refund it), and recovery needs a receipt from that customer. An account with nothing running takes anyone's payment. | The account id is in checkout links and alerts. Paying for someone's account must not hand it over (recovery), or let the payer cancel it |
| Devices added with a code | They're "linked": they use the plan, and can't get a new account number, touch billing, make codes, or rename and sign out other devices | A code given to family or a friend shouldn't be able to take the account or run up the card |
| Refunds and chargebacks | A refunded or charged-back trip pass loses its days; a charged-back subscription ends at once; a refunded subscription is the owners' call (cancel it in Paddle) | Money-back guarantee, and "charge back after the trip" |
| Signed builds | Only `main`, `dev` and `v*` tags are built with the update key and the Android keystore | Any branch push used to produce builds that installed apps accept as updates |
| Backup-list keys | The apps can be built with a root key that stays off every server; it vouches for the API's signing key with a certificate that runs out (90 days). One key still works. | Whoever gets into the API server shouldn't be able to sign lists that apps trust for good. **Owners: decide before the first public build**, since the key is in the app |
| Open or closed source | The source repository is **private** (since 14 November 2026), and Umbra is described as free for personal use, never as open source. The apps, the website, the installer (served by the website) and the releases (their own public repository, with a copy of the public guides) stay public. | Owners: a censor shouldn't be able to read how the service is run (the account API, grouping, rotation and block thresholds, these notes). The apps and the installer are public by nature, so they were never the secret |
| When to rotate | When apps report a server blocked (2 accounts in an hour; 1 in a single-account group), max 4 per group per day; by hand; daily rotation available but **off by default** | Rotating on every report would let a censor's account in a group farm fresh addresses; turn on daily rotation after seeing real block rates |

## Done

- **Release 0.1.6, and releases in a public repository** (14 November 2026). `SwiftAkira/umbra-releases`
  holds the releases, the guides, the licence and the changelog. 0.1.6 went to both repositories,
  so apps on 0.1.5 find it at the old address and from 0.1.6 on they look at the new one. Checked
  for real, not just in tests:
  - The token: test build 0.1.6-76 was published to both repositories before the release.
  - The release: `latest` in both repositories is 0.1.6, every update link leads to the public
    repository, the checksums are the same in both, and all ten files download.
  - The website: it serves the installer byte for byte as on `main`, and every link on the page
    leads to the public repository.
  - The guides: copied by the "Public guides" workflow on its first run.
  - Found on the way: a pull request that is merged seconds after it was opened starts its run
    with the base branch as its ref. That run cancelled the release build of the merge and did
    the release itself (same commit, signed, so 0.1.6 is fine). build.yml and ci.yml now give
    pull requests their own concurrency groups, a pull request's run never signs or publishes,
    and one that was already merged builds nothing.
  - What the public sees no longer says the code is open: the website's banner, and the app's
    Settings row is "License" and opens the public copy (in the next version). The installer's
    guide links lead to the website. The public repository gets a front page
    (`.github/public/README.md`) and the security policy, copied with the guides.
- **Closed source, said accurately everywhere** (14 November 2026, version 0.1.7). The source
  went private a few hours after 0.1.6. Since then:
  - Nothing public says "open source": the website's banner, the banner picture, the app's
    Settings row (now "License", in 0.1.7), the Discord server's welcome. The website's build
    refuses to deploy a page that says it or that links into this repository.
  - The public repository's front page is the old README, corrected: free for personal use,
    the code isn't published. This repository's README is a short one for the owners.
  - `docs/mobile.md` is now the public guide to installing on phones; building the phone apps
    moved to `docs/building-mobile.md`, which isn't copied anywhere.
  - Discord: the welcome's dead "GitHub" button is "Get the app", and the security link in the
    ideas forum leads to the public repository.
  - Not possible any more, and the notes say so: fetching the installer at a commit (pin the
    website's copy with `UMBRA_INSTALLER_SHA256`), cloning without a key (deploy key).
  - The build workflow, for a private source: a release is published only in the public
    repository, so the job now tags the released commit here and a version counts as released
    when either repository has its tag (before, the next push to `main` would have published
    the same version again); and a test build's public notes no longer list this repository's
    commit messages.
  - Artifacts, which a private repository pays for in storage: the first build after the
    switch was refused for a full quota. Pull request builds upload none now, published builds
    delete theirs, the rest live a day, and "Clean up artifacts" removes what is left.
- **Expert review and hardening** ([review-handoff.md](review-handoff.md) says what was found and
  what's still open, item by item). In short:
  - **The promise** can no longer be gamed into never paying: only time that has passed and was
    paid for counts, 5 down days a month at most without the owners' OK, and an override per
    account (see Decisions).
  - **The admin endpoints**: an address check (this machine by default), a read-only token,
    limits and an alert on wrong tokens, an audit log (`GET /internal/audit`). The caller's
    address is taken from `X-Forwarded-For` only when the connection comes from our own proxy.
  - **Billing**: payments are tied to the payer (see Decisions), recovery checks the customer on
    record and is limited per email and invoice (invoice numbers run in sequence), refunds and
    chargebacks are handled (`adjustment.*`), two passes bought at once give twice the days.
  - **Linked devices** (see Decisions), in the API and in the app.
  - **Limits**: IPv6 counted per /64; Umbra's own servers' addresses get a roomier limit instead
    of none (anyone can use a sign-up server); the limits everyone shares alert when hit; wrong
    device codes no longer lock sign-ins.
  - **Demo-only settings** need `UMBRA_DEMO=1`, which the API refuses behind a reverse proxy.
  - **The app**: a server link could make Xray write files on the device (as root in
    whole-device mode): the config builder strips such settings and the desktop engine checks
    every config before running it. The script that runs as root on macOS and Linux can no
    longer be swapped or pointed at other files. Native HTTP reads at most 1 MiB, follows few
    redirects and never re-sends a body. Backup lists: expired, future-dated and older-than-seen
    lists are refused, several keys or a root key with a certificate are accepted, learned mirrors
    must be https. The API's address follows the build unless set by hand.
  - **The servers**: sign-up servers let no UDP out (after one datagram to an allowed resolver a
    UDP session reached any address: the links in every app were a free UDP VPN). The installer
    only takes the exact Xray files whose checksums it carries; it can check its own download
    (`UMBRA_INSTALLER_SHA256`) and the API pins the installer new servers run
    (`UMBRA_INSTALLER_URL` at a commit + `UMBRA_INSTALLER_SHA256`). The refusal of private
    addresses at connect time (the server's own Xray API, the cloud's metadata service) is
    written into the config and tested, not left to Xray's default. Tokens never appear on a
    command line; the CDN relay's firewall fails shut, and `umbra cdn on` no longer stops the
    service (Xray couldn't read the relay's key). Signing devices in and out in a loop can't
    keep restarting Turbo for a group any more (10 new devices an hour per account).
  - **Builds and deployment**: only `main`, `dev` and tags are signed; actions pinned to commits;
    read-only tokens for build jobs; Caddy logs no client addresses on errors; tighter systemd
    units.
  - New settings: `UMBRA_ADMIN_ALLOW`, `UMBRA_ADMIN_READ_TOKEN`, `UMBRA_PROMISE_MAX_DOWN_DAYS`,
    `UMBRA_INSTALLER_SHA256`, `UMBRA_LIST_CERT`, `UMBRA_GROUP_FILL`, `UMBRA_DEMO`
    (apps/api/README.md). 184 API tests, 42 app tests, 10 website tests, 10 engine tests (new, in
    CI), 12 browser flows; the server tests try UDP through a sign-up server and a name that
    turns private at connect time.
  **Needs from the owners:** add `adjustment.created` and `adjustment.updated` to Paddle's
  notification destination; decide the open points under "Next", item 0.
- **Ads** (apps/client/marketing): eight concepts, each its own idea in Umbra's eclipse style,
  with real screenshots of the app: the phone inside a giant eclipse ("The VPN that doesn't quit
  mid-trip"), a 3:12 a.m. log of a blocked server being swapped while you sleep, a calendar with
  June 4 circled (crackdown mode), two phones and a QR code (family), a boarding pass (trip
  passes), a receipt where you pay €0.00 (the promise), one giant "Tap" button (Simple mode) and
  an account-number card (no email, no password). Each as square (feed), story and landscape,
  rendered at twice the platforms' sizes. `node marketing/shoot.mjs` retakes the screenshots
  against `pnpm demo`; `pnpm --filter @umbra/client ads` renders them (to marketing/out, not in
  git).
- **Trip passes**: a separate one-off purchase, no subscription: 1 week €7.99, 2 weeks €11.99,
  1 month €19.99 (€0.67–1.14 a day, against €0.33 for Umbra monthly; owners to confirm), with
  5 devices, 200 GB a month and the premium routes into China. Paddle one-off prices
  (`"pass:7"` etc. in `UMBRA_PADDLE_PRICES`); `transaction.completed` sets the access, a second
  pass adds its days at the end, no grace when it runs out; not sold over a running subscription
  (a stray one alerts for a refund). The app: "Just one trip?" under the plans → three passes
  with the price per day → Paddle → done; the account card says "Trip pass · until …" (and
  "ends in 2 days" near the end) with **Add days** and **Subscribe instead**. The website's
  checkout page shows passes; the demo sells them. e2e flow 11 buys one and adds two weeks.
  142 API tests.
  **Needs from the owners:** confirm the prices, create the three one-off prices in Paddle and add
  `transaction.completed` to the notification destination.
- **Family on one plan**: Settings → Umbra Cloud → Devices → Manage shows everyone on the plan
  (rename, sign out) and **Add a phone or computer**: a one-time code (8 characters without
  look-alikes, 10 minutes, `POST /v1/account/link`) plus a QR code that opens the website's
  `link/` page (the code stays in the #fragment; download links, this device's first). On the new
  device: Get Umbra Cloud → I have a code from another device → it's in, with its own servers and
  credentials, without ever seeing the account number (`POST /v1/link`, same device limits and
  wrong-guess limits as signing in). The payer's sheet notices the new device by itself.
  `PATCH /v1/devices/:id` renames. e2e flow 10 adds a phone, renames it and signs it out.
  136 API tests, 7 website tests.
- **The promise** ("never goes dark", part d): "for every day Umbra doesn't work for you, you get
  2 free days and extra data" (owners: no refunds). The app counts minutes when it wants to
  protect you through Umbra Cloud and nothing gets through (tunnel up but dead, or a failed
  connect in the last hour) while a direct request to a big website works, and reports them per
  day every 15 minutes (`POST /v1/account/outage`); the API keeps the most any device saw per day.
  Every full 24 hours in a month is a down day: 2 free days (a subscription's next payment moves
  back in Paddle with `do_not_bill`, retried every 10 minutes when Paddle refuses; a trip pass
  ends later; each down day once) and two days' worth of data (Penumbra +2 GB, Umbra and trip
  passes +13 GB, Totality has no limit), usable right away, and what's left carries into the next
  month. The account card: "We made up for it: Umbra didn't work for you for 1 day this month, so
  you get 2 free days and 13 GB more data". Each new down day alerts the owners (something is
  likely blocked for that customer); `GET /internal/promise` lists them. e2e flow 9 checks the
  renewal moving back two days through the demo's Paddle stand-in. 148 API tests.
  **Needs from the owners:** the Paddle API key also needs `subscription.read`; put the promise
  on the website once it has a pricing page.
- **CDN relays** ("never goes dark", part c; docs/fleet.md, "CDN relays"): `sudo umbra cdn on
  [name] [port]` adds a fourth inbound, VLESS + XHTTP + TLS on a Cloudflare HTTPS port (2053 by
  default) with its own certificate (Cloudflare's "Full" mode), its port open only to
  Cloudflare's ranges (iptables, refreshed at boot by `umbra-cdn.service`); `umbra doctor`
  checks both. The link (**Relay**) uses packet-up through the CDN name. Fleet servers report it
  in `fleet info`, the agent adds customers to it, and the account API names each relay
  (random label under `UMBRA_CDN_DOMAIN`) through Cloudflare's DNS API, proxied, follows address
  changes, deletes the record when the server is retired, and alerts after 30 minutes of
  failures; rotation carries the relay over to the new server. The app counts it as stealthy in
  crackdown mode. Tested for real: e2e.sh and fleet.sh send 3 MB through a stand-in CDN edge
  (HTTP/2 in, HTTP/1.1 + TLS to the server, like Cloudflare); fleet.sh also has a stand-in for
  Cloudflare's API (naming, following `umbra address`, the customer refused after canceling).
  125 API tests.
  **Needs from the owners:** a domain on Cloudflare for relay names (separate from the
  website's), an API token for its DNS, and a decision on Cloudflare's free plan vs. a paid
  plan or another CDN for a paid service.
- **Crackdown mode** ("never goes dark", part b; docs/fleet.md, "Crackdown mode"): the API turns
  it on for sensitive dates in China (1–15 March, 28 May – 5 June, 28 September – 8 October,
  China time), for a wave of blocks (servers in more than one group marked blocked in 48 hours,
  at least 3 and a tenth of the fleet), or by hand (`PUT /internal/crackdown`, on or off for some
  hours, which wins). Apps get it in `/v1/servers` (and refresh every 10 minutes) and in the
  signed backup list (so also while the API is blocked); they connect only through REALITY
  (Stealth, Stealth+), quietly taking Turbo back if none of those works for 90 seconds, fetch the
  backup lists hourly, and Home says it in one sentence ("Censors are usually stricter around
  the June 4 anniversary, so Umbra is staying extra hidden and keeping spare servers ready.").
  Alerts when it starts and ends. e2e flow 8 turns it on while the app can't reach the API.
  119 API tests, 30 app tests. Not done: switching a connection that's already up (it applies
  from the next connect, so a call isn't cut off).
- **Signed backup server lists** ("never goes dark", part a; docs/fleet.md, "Backup lists"): the
  API signs a list (Ed25519) with every group's servers, each group's part AES-256-GCM encrypted
  with that group's own key (handed only to its accounts by `/v1/servers`, with the device's
  credentials to fill into the links), plus every mirror and the current sign-up servers. Served
  at `GET /v1/list`, rebuilt as soon as the servers change, and uploaded by a publisher to
  S3-compatible buckets (Signature V4, checked against AWS's published examples) within a minute,
  hourly anyway; a mirror that refuses for 6 hours alerts. The app checks the lists (built-in
  addresses, learned mirrors, the API's own) when Umbra Cloud can't be reached and every 6 hours,
  verifies the signature, decrypts its group, fills in its credentials, and takes the servers if
  the list is newer than its last answer from the API; sign-up servers from the list replace the
  built-in ones. `node src/list-cli.ts keygen` makes the key pair. The demo signs lists and serves
  a mirror; e2e flow 7 adds a server while the app can't reach the API and sees it arrive through
  the mirror. 112 API tests, 26 app tests.
  **Needs from the owners:** buckets at 2–4 clouds (R2, B2, Spaces, S3…) with write-only keys,
  the key pair (`UMBRA_LIST_SIGNING_KEY` on the API, repository variables `UMBRA_LIST_KEY` and
  `UMBRA_LIST_URLS`, `_DEV` for staging).
- **Simple and Expert mode** (Settings → Expert mode, off by default): Simple shows the eclipse,
  Protected / Not protected, where websites see you and the location; tabs Home, Locations,
  Settings; locations as one row each (all of a server's protocols, failing over inside it;
  selection `group:<key>`), speed only when slow or not working, no "…" for cloud servers;
  Settings with the plan (Monthly/Yearly · renews), data, devices count, block ads, connect on
  open, version. Expert brings back the protocol rows, milliseconds, charts, Usage, subscriptions
  and all settings. Cloud server links are never offered for sharing (they carry the device's own
  credentials). Square flags (1x1) instead of cropped 3:2 ones. The browser e2e checks both modes.
- **When nothing works** (the app's side of onboarding servers): builds carry sign-up server links
  (`VITE_UMBRA_ONBOARDING` from the repository variables `UMBRA_ONBOARDING_LINKS_DEV` /
  `UMBRA_ONBOARDING_LINKS`). When the account API can't be reached directly, the Umbra Cloud sheet
  offers **Connect through a sign-up server**, then tries the same step again; Home and the sidebar
  say "Sign-up connection" (health and location checks are skipped, they can't get through), and
  as soon as the customer's own servers arrive the app switches to them. Settings offers "Get
  fresh servers" the same way when a signed-in account can't reach Umbra Cloud. The browser
  preview has `?blocked` to pretend the network blocks Umbra Cloud; the browser e2e covers it
  (6 flows now). CI fix on the way: the demo's app server listens on 127.0.0.1 (on CI runners
  "localhost" was IPv6 only).
- **App integration, second part:** **Change plan** (Settings → the plan sheet marks yours;
  switching calls `POST /v1/account/plan`, which moves the Paddle subscription to the new price,
  prorated now; the plan changes here when Paddle's `subscription.updated` arrives; monthly ↔
  yearly too), **Manage subscription** (`POST /v1/account/portal`: a signed-in link to Paddle's
  customer portal to cancel, change the card or get invoices; checked against Paddle's API
  reference), and **Lost your account number?** in the app (email + invoice number from the
  receipt). Accounts now record the billing period (migration for older databases). The demo got
  a stand-in for Paddle's API (receipts, portal, plan changes, cancel) so all of it can be clicked.
  **`pnpm --filter @umbra/client e2e`** (in CI): a real browser clicks through sign-up, payment,
  connecting, a second device, the device limit, changing plans, canceling and recovery against its
  own demo, and fails on any error in the page. It caught a crash on the way (a store selector
  that re-rendered forever once a plan was active), fixed before it shipped.
- **App integration, first part** (apps/client, "Umbra Cloud"): Home and Servers offer **Get
  Umbra Cloud** when the build has an API address (`VITE_UMBRA_API`, from the repository
  variables `UMBRA_API_URL_DEV` for test builds and `UMBRA_API_URL` for releases; Settings →
  Advanced can point an installed app elsewhere while signed out). The sheet: create an account
  (the number shown once, "I've saved it"), or sign in with one (typed with spaces; at the
  device limit it lists the devices to sign one out), choose a plan (monthly/yearly, prices for
  display only), pay in the browser, and the app moves on by itself once Paddle's notification
  arrives, then "Connect now". Settings has an Umbra Cloud card: plan, data used (in decimal GB
  like the API), account number (masked, show, copy, new number), devices (sign others out),
  sign out. Cloud servers sit in the server list like a subscription ("Cloud" pill), refreshed
  every `refresh_after` and when the tunnel comes up. All account API calls go through the
  engine: through the tunnel while connected (direct as a fallback), else direct. New native
  commands `http_request` (any method, headers, body) and `open_url` (https only) on desktop
  (Rust), Android (Kotlin + Go bridge `HttpRequest`) and iOS (Swift + tunnel extension). The app
  reports a cloud server it can't reach while others work, after 2 minutes, once an hour.
  **`pnpm demo`** (docs/testing.md): the real API with a fresh database, demo servers, a test
  checkout that sends a signed Paddle-style notification, and the app in the browser; driven end
  to end with Playwright (create → pay → servers → connect → account card; second device; device
  limit) with no console errors. The API got opt-in CORS (`UMBRA_CORS_ORIGINS`) for this only.
- **IP rotation** (docs/fleet.md "Rotation"): the API replaces servers with fresh ones on its own,
  make-before-break. New pieces: enrollment tokens (`POST /internal/enrollments`, single use,
  2 h; `sudo umbra fleet enroll <api> <token>` registers and joins in one go); draining
  (`POST /internal/servers/:id/drain`: out of the lists now, customers kept until `retire_at`);
  placements (`PATCH /internal/servers/:id`: provider, id, region, size); provider adapters for
  Hetzner, Vultr, DigitalOcean and Akamai/Linode (create + delete only, Debian 12, request
  shapes checked against Hetzner's OpenAPI spec, Vultr's Terraform provider and OS list, Linode's
  public image/region lists and DigitalOcean's reference); the rotation engine (ordering,
  waiting for enrollment, draining, deleting; retries, 20-min join timeout, refusing addresses in
  a /24 blocked in the last 30 days, at most 3 at once, one scheduled per group, 4 blocked per
  group per day, alerts); "can't reach this server" reports from apps
  (`POST /v1/servers/:id/unreachable`, memory only) that mark a server blocked; `umbra address` on
  a fleet server tells the API (`POST /agent/address`) for hosts that change IP in their panel.
  `apps/server/test/rotation.sh` (in CI) runs the real engine with a stand-in provider that boots
  the new server on the same machine from the API's own cloud-init script: A enrolls, carries a
  customer; B boots, enrolls, takes over; A drains (still working), retires, gets deleted; the
  customer carries on through B. 88 API tests.
  **Needs from the owners:** accounts and API tokens at 2–4 of these providers, then
  placements for the servers (or let rotation create them). Until a release brings
  `umbra fleet enroll` to `main`, set `UMBRA_INSTALLER_URL` to the `dev` branch's installer.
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

0. **After going private** ([updates.md](updates.md), "A private source repository"). The
   source is private since 14 November 2026. What's left, for the owners:
   - Merge `dev` to `main`: that releases 0.1.7, and puts the corrected website, installer and
     public front page in place (until then the live site still says "Open source" and the
     installer's guide links lead into this repository).
   - Switch on private vulnerability reporting in the public repository: the security policy
     copied there sends reports to it.
   - Apps on 0.1.5 or older, and servers set up before 0.1.6, can't update by themselves any
     more (the switch came hours, not days, after 0.1.6). Only the owners had Umbra installed
     then: install once from the website, and run the install command once on the server.
   - **Storage:** uploads are refused until the old artifacts are gone and GitHub has counted
     the space (6 to 12 hours), or the account's Actions budget allows going over. Until then
     nothing can be built, released or deployed. The clean-up runs by itself when the workflow
     reaches `dev`.
   - Decide whether PolyForm Noncommercial stays the licence now that the code isn't published.
     It still fits (free for personal use, no commercial use), but it speaks of changing and
     sharing the software, which only applies to what is released.
   - Leftovers, none of them blocking: commits made by hand in the public repository carry
     their author's git name and email (the workflow's own don't); the issue forms
     (`.github/ISSUE_TEMPLATE`) only exist here, so public issues are free-form.
0. **After the review** ([review-handoff.md](review-handoff.md), "After the review"). For the
   owners to decide:
   - The promise's cap (5 down days a month now), and whether to keep "every day" in its wording.
   - **How new accounts are put into groups.** Today each new account goes to the emptiest group,
     so as many accounts as there are groups see the whole fleet, and the money-back guarantee
     makes that nearly free. `UMBRA_GROUP_FILL=N` fills one group before the next (new sign-ups
     stay together); pick N with the group sizes, and consider refunds only after a look at the
     account. Burner detection (item 6) is the other half.
   - Admin from SSH only (now), or your own addresses in `UMBRA_ADMIN_ALLOW`.
   - One list key or a root key with certificates, before the first public build.
   - Rules on GitHub for who can push to `main`, `dev` and `v*` tags (docs/updates.md): those
     pushes produce signed builds.
   Still open in the code, most important first:
   - The device token in the OS keychain, and a native "account request" with the API's address
     fixed natively instead of the open `http_request` (days of work on four platforms).
   - iPhone: native HTTP still buffers whole answers and follows redirects with a body; Android:
     `allowBackup` (a cloud backup could clone a device), config left in app files.
   - A privileged helper for whole-device mode (root still runs the app's own Xray binary and
     reads a config the user owns); Windows runs the whole app elevated, and its builds are
     unsigned.
   - Checksums for the geo data files the app builds download (they decide what bypasses the
     tunnel), as for Xray and wintun.
   - A removed customer (canceled, over the data limit) keeps service over a connection that's
     already open; only Turbo is restarted. Restarting the other inbounds needs a debounce.
   - Sign-up servers: DoH to the public resolvers can still carry a slow tunnel (the app would
     have to stop needing them there), and the checkout page shares its host with every other
     GitHub Pages site (give it a domain of its own).
   - Credentials per server instead of per group (a seized server knows what the group's other
     servers accept); deleting accounts that never paid; database backups encrypted before they
     leave the server; more systemd hardening for `umbra.service` (needs a real server to try).
1. **Never goes dark** (owners' first choice: "it never dies mid-trip"):
   a. ~~Signed backup server lists~~ (done, see above). Still to do: a "before you travel" check
      that makes sure the app has fresh servers, mirrors and sign-up servers before a trip.
   b. ~~Crackdown mode~~ (done, see above).
   c. ~~CDN fallback route~~ (done, see above).
   d. ~~The promise~~ (done, see above).
2. ~~Family on one plan~~ (done, see above). Later: scanning the QR code from inside the app
   (needs a camera plugin per platform), and per-device data limits for kids.
3. ~~Trip passes~~ (done, see above). Still open: pausing a subscription between trips (Paddle
   can pause subscriptions; needs a button and the `subscription.paused`/`resumed` handling).
4. **App integration, the rest** (sign-up, billing, recovery and the sign-up servers are done):
   - Staging (docs/testing.md, part 3) once the owners have a domain, a server and a Paddle
     sandbox: test on real phones, Android and iPhone. The Paddle API key needs
     `transaction.read`, `customer.read`, `customer_portal_session.write`, `subscription.read`,
     `subscription.write`.
     Also list every host Paddle's checkout loads on the onboarding servers.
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
5. **Standing out, the rest:** plain-language connection status in the app, a public "works in
   China today" page; gifting (less important: customers pay for themselves).
6. **Burner detection** — accounts whose servers keep getting blocked soon after they see them
   get moved to a quarantine group (uses the `exposures` table).
7. Later: BV + Apple Developer (iPhone app in the EU App Store), Umbra Home box (pre-orders,
   UPnP port opening, relay fallback), Windows code signing, trademark check (other companies
   use the name Umbra), lawyer session (terms, privacy policy, ACM telecom registration).

## Research notes (November 2026)

- **Customers, from the owners (November 2026):** foreigners in China (expats, students,
  business travellers), overseas Chinese visiting home, and people in other censored countries;
  they pay for themselves. Stays range from short trips to a few months to living there, alone or
  with a partner/family. They use it for everything (messaging and calls, work and study,
  streaming home content, social media) and hit every pain (dies suddenly, too slow for video,
  breaks Chinese apps, hard to set up and pay). **The one thing that matters most: it never dies
  mid-trip.** When something goes wrong they want it to fix itself silently, or one clear sentence
  on what to do; not a helpdesk. So gifting is less important than first thought.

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
- **IP changes at providers (November 2026):** hourly-billed clouds give a new address by
  deleting and recreating a server (free apart from the overlap). Premium China-route hosts
  (CN2 GIA / CMI lines) change IPs only in their panels, e.g. one host allows a free change every
  15 days, others charge $5–8 per change. A whole range can be blocked at once, and if the
  traffic itself is detected a new IP gets blocked again, so rotation complements, not replaces,
  the protocols. Telling a block from an outage needs a test from inside China (multi-province
  ping/TCP sites); Umbra uses its own apps' reports instead (they connect from inside, and only
  report when another server works). Hetzner's API even marks IPs it blocks itself
  (`public_net.ipv4.blocked`), unrelated to the GFW.
- **CDN route (first look, for item 2):** REALITY can't run behind a CDN, so the CDN path is
  VLESS + XHTTP **packet-up** (the most CDN-compatible mode) with normal TLS at the edge; the
  origin needs a cert (e.g. Cloudflare's origin CA, "Full (strict)") on a Cloudflare HTTPS
  port (443, 2053, 2083, 2087, 2096, 8443) or an Origin Rule, and can be locked to the CDN's IP
  ranges. Chinese guides pair it with "preferred" CDN edge IPs (Cloudflare is slow in China;
  CloudFront and Gcore are alternatives, some of their edges are blocked). Open question for the
  owners: Cloudflare's free plan terms vs. carrying VPN traffic for a paid service (no clear
  2026 cases found); a paid CDN plan or Gcore/CloudFront may be the safer choice.
