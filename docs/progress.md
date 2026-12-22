# Umbra: progress and plan

Working notes for turning Umbra into a paid service. Read this first when picking the work back
up; update it whenever something is done or decided. Newest status at the top of each list.

Last updated: 2026-12-22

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
| Simple and Expert | **Simple is the default** and assumes no technical knowledge ("like Apple"): Home is the button, Protected / Not protected, where websites see you, and the location; three tabs (Home, Locations, Settings); one row per location, speed only mentioned when it's a problem; Settings: the plan and data, Android app exclusions, block ads, connect on open, version, and an **Expert mode** toggle at the bottom that brings back everything (protocols, milliseconds, charts, Usage, advanced settings) | Owners' request: the most user-friendly VPN, with a switch between basic and expert |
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
| Xray version | **26.11.9** in the server and every app (December 2026). Not a build of Xray's `main`: it has a large listen/dial refactor that its author expects to bring new bugs, and the next release renames Freedom's `finalRules` to `firewall` (the server's config and the e2e test use it) and folds the Blackhole outbound into Freedom (the server's and the apps' configs use it). Take the next release only after testing that migration, and never update a server from inside China on the day a release comes out | 26.11.9's `chrome` fingerprint is Chrome 155 (26.10.31's was Chrome 133, which no current Chrome sends), and its REALITY library stops waiting forever on a cover site that doesn't answer the startup probe |
| Cover websites | Samsung, NVIDIA, AMD, Cisco, Oracle, IBM. **No Microsoft or Apple** (nor .cn/.ru/.ir names): Xray has warned since 26.7 that they make a block more likely. `umbra doctor` flags an old server's, `umbra cover` switches it (new links) | 2 of the 8 sites before 0.1.7 were Microsoft's, and the installer fell back to www.microsoft.com when none passed its checks |
| Your own routing | **Sites:** two lists (always direct, always through the VPN), in every routing mode, applied after private addresses and the ad blocker and before Smart routing; the most specific name wins (a site inside one on the other list; `siteGroups` orders the rules and DNS entries by depth), through-the-VPN wins a tie; direct sites are looked up with the domestic resolver, through-the-VPN ones only through the tunnel (`finalQuery`, no fallback to the domestic resolver); names only (`domain:` matchers, subdomains included), never raw text, and Umbra's own check hosts (www.google.com, ipwho.is, ip.sb) can't go direct. **Apps:** Android only, through VpnService's `addDisallowedApplication` (excluded apps never reach Xray). App selection is in both modes. Website rules and Smart / Everything stay in Expert mode. | The owner asked for it before a trip. Desktop per-app (Xray process rules) is held back: see Next |
| Routing lists (geodata) | The apps bundle a **pinned** Loyalsoldier release (`GEO_RELEASE` in fetch-core.mjs), checked by its published SHA-256, not `latest`. Move on by comparing `geosite:cn` of the new release with the pinned one | `latest` broke on 17 December 2026: `geosite:cn` lost ~690 China CDN entries (App Store, Steam…) |

## Done

- **Adaptive connections** (22 December 2026, experimental). Off by default under
  Settings → Connection on Android and macOS in both Simple and Expert. A change
  waits for the next connection unless the user chooses **Reconnect now**.
  - On compatible Stealth+ profiles, schedule new streams across three shared
    pools and a fourth for likely small requests under load. Keep the original
    Xray handler for automatic fallback. Leave automatic route selection, site
    rules, app exclusions and other transports intact. No server update.
  - The Mac sidecar now builds with Go from the mobile bridge's pinned Xray
    dependency. See [the bridge notes](../apps/client/native/xraybridge/README.md)
    for thresholds, local counters, limitations and the loopback tests.
  - The opt-in report separates app checks by mode and shows the subset
    taken during VPN transfers of at least 64 KiB/s. It adds no network probes.
  - Before release, compare on and off on real hardware. Check uploads on slow
    Wi-Fi, network changes with Android locked, Mac approval and sleep/wake.
    Confirm the reserve is used and that disabling restores standard behavior.

- **Connection diagnostics** (21 December 2026). In Settings → About, choose Connection
  diagnostics → Start 24-hour recording. Works in either mode, even mid-session. Mark a
  problem when it happens. Reopen the sheet or refresh it, review the preview and copy the
  report. Stop and clear deletes the recording early. After 24 hours it stays local until
  cleared. No uploads, new probes, raw engine logs, addresses, identifiers or free text.
  - The report shows elapsed times, outcomes of existing HTTP checks, estimates of the
    selected protocol, latency percentiles, missed checks and reconnects. A gap between
    observations cannot establish outage duration. A backup success means the primary
    target failed. On Android the service records its independent checks, available physical
    links and core restarts even with the UI suspended.
  - Device check before stable release: start while connected, lock the OnePlus, switch
    Wi-Fi to cellular, reopen and mark a problem. Confirm the preview and clipboard match,
    exclusions stay active and the recording clears. Repeat across Mac sleep and wake.

- **Mac session startup** (21 December 2026, after dev 0.1.8-89). The Mac listener polls
  for approval. Its accepted socket now explicitly returns to blocking mode with eight-second
  read and write timeouts before the first exchange. This addresses error 35 on a delayed
  helper reply. Tests cover a delayed handshake, subsequent replies and a helper that quits.
  Until updated, turn off *Approve once per session* in Settings for the original prompt.

- **Client recovery and Mac approval** (21 December 2026, dev 0.1.8-89). Keep dev 0.1.8-88
  available until testing on a Mac and OnePlus. No server changes.
  - Android's VPN service watches underlying networks and checks two destinations before
    repairing the core on its existing interface. The WebView defers to the service. Manual
    stops and Android permission revocation cancel recovery. A persistent outage gets at most
    two restarts, at least a minute apart. The client continues checking for a working route.
  - On macOS, *Approve once per session* under Whole device asks for system approval once
    while Umbra is open. The app verifies the helper, Xray and geodata copies against hashes
    taken before approval. The helper checks the connecting app's identity and accepts only
    VPN start, stop and status over a single local socket. Quitting ends the session. Disable
    the option for the previous prompt on every connection. Automatic repair never requests
    fresh administrator authorization or drops to proxy mode.
  - On Android and Mac, groups of two to four routes use a 15-second probe interval.
    A change of active route discards the old latency probe connection. The app continues
    to display measured round trips, including spikes.
  - Before release, test approval, server switching, disconnect, sleep/wake, cancellation,
    quit and relaunch on macOS. Check Wi-Fi to cellular handover with the screen locked on
    OnePlus, WeChat exclusions, Android notification stop and another VPN taking over.
    Keep the signed 0.1.8-88 installers for rollback.

- **Client reliability** (21 December 2026, dev 0.1.8-88). Settings and server switches during
  startup now apply the latest choice. Reset replaces the running tunnel too. Android saves
  a single snapshot after a successful start and reports lockdown or exclusion failures in the
  notification. The app picker is in Simple settings too. Local DNS accepts IPv6 and rejects
  hostnames before reconnecting. Unreadable subscriptions retain the previous list, sign-out
  invalidates outstanding refreshes, and missed metrics no longer inflate usage. The client
  batches local traffic writes every five seconds and flushes when hidden or a session ends.
  When Android comes back online, two failed probes trigger one retry of a running tunnel,
  limited to once a minute. The Android installer follows changes to the automatic update
  switch after an APK is staged.
  Device checks still needed for Always-on, changes of network, and quiet installation.

- **Your own routing** (19 December 2026, in 0.1.7). Settings → Expert mode, under *What goes
  through the VPN*:
  - **Your own websites**, on every platform: always direct / always through the VPN. Typed or
    pasted (links, `*.x`, `www.`, `domain:` rules, several at once) and cleaned up by
    `normalizeSite` (packages/xray-config/src/sites.ts), one list per site (adding moves it),
    Umbra's own check hosts refused for direct. Builder: one `domain:` rule per list (more when
    sites sit inside each other: the most specific first), DNS entries to match, the
    through-the-VPN ones with `finalQuery`; nothing at all for empty lists, so every config
    without lists is byte for byte what it was (tested across modes, and the desktop guard's
    fixture gained three configs with sites). Real Xray accepts them on every target. A Local DNS
    written as `IP:port` now works (Xray reads it as a URL, so it becomes an address and a port).
  - **Apps that skip the VPN**, Android: a new plugin command `installed_apps` (launchable apps,
    visible through `<queries>` in the plugin manifest), `excludedApps` on connect, applied with
    `addDisallowedApplication` (one bad or missing app is skipped, never Umbra itself), and saved
    with the last config so Always-on restarts keep it. The picker suggests the installed Chinese
    apps (`CHINESE_APPS` in apps/client/src/lib/routing.ts) and warns about the browser,
    Android's lockdown mode and Private DNS. Changes reconnect once, when the sheet closes or the
    app is left with it open; Android's Back now closes the open sheet (lib/back.ts, every sheet).
  - A review found, and this fixed: the health check (`PROBE_URL`) used www.gstatic.com, which
    is in geosite:cn, so with Smart routing it went direct and could report a dead server as
    fine; it now probes www.google.com/generate_204 (blocked in China, routed through the VPN).
    Also: through-the-VPN names could fall back to the domestic resolver in plain text when the
    tunnel's lookup failed (now `finalQuery`), a direct site inside a through-the-VPN one was
    ignored, and the sheets kept old lists in the tunnel after Back or leaving the app. A
    second review found the two routing sheets drawn inside their glass card (backdrop-filter
    contains fixed elements): every Sheet now renders through a portal on document.body; Escape
    and Back blur the focused field first (a server rename typed then Back was lost); and
    applying on blur/hidden was dropped again (a reconnect per window switch on desktop, a
    password prompt each time in TUN mode, and a stop-then-start started as the app is left).
  - Tested: unit tests (sites, rules, DNS, the most-specific order, defaults unchanged, the
    lists' logic), the desktop engine's tests, and a browser flow (5c in e2e/cloud.mjs, on the
    preview's new `?android`) that adds sites, lets the suggested apps skip the VPN and checks
    what the tunnel got. The Kotlin compiles here against Robolectric's android-all (API 36) and
    the real Tauri Android library with Kotlin 2.2.10, as CI builds it (no Android SDK here:
    dl.google.com is blocked), with stand-ins for androidx; it still needs a try on a phone.
- **Checked before a trip to China** (19 December 2026, in 0.1.7, on top of the 0.1.7 pull
  request). An owner flew to China the next day; this is what the check found and changed.
  - **Xray 26.11.9** everywhere: the installer (and its three checksums), `fetch-core`, the
    phone bridge's go.mod (the v26.11.9 commit: uTLS with Chrome 155, REALITY with the probe
    deadline), the iOS version string. Tested here: all unit tests, every generated config
    through `xray run -test`, the bridge's `go vet`/`go test` and builds for Android
    (arm64, arm, x86_64) and Apple arm64, and the server tests (e2e, fleet, onboarding,
    rotation). Also **mixed versions**: a 26.11.9 server with 0.1.6 apps (26.10.31) and a 0.1.6
    server with 26.11.9 apps both pass the whole e2e test, so servers and apps can update in
    either order.
  - **Cover websites:** Microsoft is gone from the list and from the fallback; `umbra doctor`
    warns about a cover site Xray warns about, and **`umbra cover [site]`** switches it: new
    REALITY name, a new Turbo certificate and pin (they carry the name), new links, the relay
    kept. Refused on fleet and onboarding servers, whose links live in the API or in the apps.
    The e2e test runs every protocol on links made by `umbra cover`.
  - **`umbra update` in one run:** it used to install the old copy's Xray first and fetch the
    new tool afterwards, so a new Xray took two runs (never noticed: every release until now had
    the same Xray). Now the new tool comes first and finishes the update; a downloaded installer
    run with `update` is itself the new tool. Tested from a server set up by the 0.1.6
    installer, three ways (downloaded installer, `umbra update`, piped from the website), with
    stand-ins for systemd: Xray 26.11.9, config valid, devices and keys unchanged. Servers on
    0.1.6 still need two runs, or the piped `… | sudo bash -s -- update` once (CHANGELOG).
  - **Routing lists pinned** (see Decisions): checked here, `geosite:cn` has 108,659 entries in
    the pinned release and 108,259 in `latest`, which lost 689 (`mzstatic.com`, Steam and Epic
    China downloads, Trip.com's CDN…); the big Chinese apps' domains are in both.
  - **Tests no longer need the internet for REALITY:** the e2e, fleet and onboarding tests wrote
    the config again (`cdn on`, `fleet join`, `onboarding on`) without the stand-in cover site's
    address, so REALITY's target silently became the real www.example.com: Stealth and Stealth+
    only passed where that site was reachable (CI), and failed in a sandbox without internet.
  - **Artifacts:** still 475 (about 20 GB) on 19 December, so the clean-up hadn't run yet; this
    session's token may not delete them (HTTP 403). Merging the 0.1.7 pull request runs it.
  - **Reviewed** by three independent reviewers and a verifier, which found and got fixed:
    - **Root code from a file called `main`:** through a pipe (`curl … | sudo bash`), bash names
      the script "main" inside functions, and the installer took `${BASH_SOURCE[0]}` for its own
      file: run from a directory holding a file called `main`, it copied that file over
      `/usr/local/bin/umbra` (first install too, since long before this change) and, in the new
      update, ran it as root. The tool now decides once, at the top, whether it runs from a file
      (`SELF_FILE`).
    - **Silent downgrades:** `umbra update` now refuses a tool older than the running one
      (`UMBRA_ALLOW_DOWNGRADE=1` to go back), e.g. a server updated from a downloaded 0.1.7 while
      the website still serves 0.1.6. It ends with "Up to date: umbra X, Xray Y".
    - **A half-done update shows:** `umbra doctor` warns when the installed Xray isn't the one the
      tool comes with (0.1.6 servers updated once), and `umbra version` shows both.
    - **`umbra cover` is all or nothing:** the new certificate is made aside and put in place, and
      the state saved, only after Xray accepted the new config; names over 64 characters (a
      certificate's limit) are refused.
    - **The website's install command on an existing server** now replaces an older `umbra` tool
      too (it kept the old one, so servers set up before 0.1.6 stayed on a tool that updates from
      a dead address); never a newer one.
    All tested with stand-ins for systemd from a server set up by the 0.1.6 installer (scripts not
    in the repository: a CI test for the update path is still to do).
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
     reaches `dev`. (19 December: still 475 artifacts, about 20 GB.)
   - Decide whether PolyForm Noncommercial stays the licence now that the code isn't published.
     It still fits (free for personal use, no commercial use), but it speaks of changing and
     sharing the software, which only applies to what is released.
   - Leftovers, none of them blocking: commits made by hand in the public repository carry
     their author's git name and email (the workflow's own don't); the issue forms
     (`.github/ISSUE_TEMPLATE`) only exist here, so public issues are free-form.
0. **The app skips links it takes for copies** (found 19 December, not fixed): `addFromText`
   (apps/client/src/store/servers.ts) calls a pasted link "already in your list" when protocol,
   address, port, uuid/password and transport match. So **Turbo Hop is skipped** when Turbo is
   there (same everything but `mport`), and after `umbra cover` **every new link is skipped**
   (only `sni`/`pbk`/pin changed), leaving the old, broken entries. Checked with the real parser
   and the app's own rule. Fix: a hop range makes a different entry, and a pasted link with the
   same identity but different settings replaces the old entry (keeping its id and name). Until
   then the `umbra` tool, the guide and the changelog say to remove the server in the app first.
0. **Your own routing, the rest** (after the trip):
   - **Desktop apps that skip the VPN.** Xray can match processes on macOS, Windows and Linux
     (`process` rules, which the desktop guard lets through), but: names match exactly and
     case-sensitively (the executable, not the bundle: on macOS a folder entry like
     `/Applications/WeChat.app/` also covers its helpers), WebKit, URLSession and DNS traffic
     belongs to Apple's processes, every new connection scans the processes (2–90 ms per rule on
     Linux, unmeasured on a Mac), failed lookups log `[Error] Unables to find local process name`
     (which `last_error_line` in desktop/mod.rs would report as the reason the core stopped), and
     in proxy mode only apps that use the system proxy reach Xray at all. One rule for all apps,
     after geoip:private; never for mobile. Try it on a real Mac first.
   - **The desktop guard** passes routing through untouched, including what the builder never
     writes: in rules, `webhook` (posts connection details to any URL or local socket, as root in
     whole-device mode); in routing itself, `script` (Lua); and a top-level `geodata` section
     (re-downloads the .dat files). Allow only the builder's keys in routing and in its rules,
     and refuse `geodata`.
   - Android: verify the lockdown warning and per-app routing on a real device. On Xiaomi
     phones, the installed-apps permission (`com.android.permission.GET_INSTALLED_APPS`) if the
     list comes back empty; check the `CHINESE_APPS` package names on real phones (Tencent
     Meeting and Trip.com were corrected from store listings, not on a phone).
   - From the second review (released without them, 19 December): build the site groups once
     per config and count depth by walking parent names (it's n² now: ~0.3 s at 5,000 names);
     merge neighbouring groups that go the same way and drop the direct copy of a name on both
     lists (same-list nesting asks the Local DNS twice: 8 s instead of 4 s when it's down);
     closing the sites sheet adds typed text but can move a name the user
     just added to the other list, and drops refused text without a word; sanitise the saved
     lists in the settings store's persist merge (the sheets crash on damaged entries; connect()
     is safe); back.ts should unregister a listener left behind; filter always-direct entries
     against OWN_CHECKS at connect; a test with real Xray that the check hosts route through the
     VPN with the bundled geodata (the drift test can't see a geodata bump);
     `nic` out of the shared-namespace list, `idv` in.
0. **The next Xray release** (after the trip; none since 26.11.9 as of 19 December):
   - Migrate first: Freedom's `finalRules` becomes `firewall` (server config, and the e2e
     test's patch of it), and Blackhole becomes part of Freedom (server and app configs). Run
     every server test and the mixed-version e2e before shipping it.
   - It brings fixes Umbra wants: the XHTTP server crashes on a second GET for an active session,
     before any password check (#7579): anyone with a relay's name and path can restart that
     server's Xray (it's back in 3 s), which matters for Umbra Cloud, where customers share
     relays. The Hysteria UDP fragment panic (#7591, needs a valid password). The macOS
     whole-device UDP loop (#7596: hours in, Xray spins on one UDP port). The DNS outbound
     spinning a CPU on pipelined TCP queries (#7473). Closing a removed user's open connections
     (#7545, the open item "a removed customer keeps service over a connection that's already
     open").
   - iPhone: XHTTP's HTTP/2 client can take about 16 MiB at 32 streams of the Network
     Extension's ~48 MB (#7595). Consider `h2Params.maxReadFrameSize` on the Stealth+ inbound.
   - Servers' kernels: CVE-2026-98432 is a remote root through TCP; the published exploit came
     in through MPTCP listeners, which Go turns on by default and Xray 26.10.31 turned off. The
     real fix is a patched kernel. Rotation's cloud-init and the installer apply no OS updates:
     make new Cloud servers start from patched images or upgrade on first boot, and tell
     self-hosters (the guide already says to keep the OS updated).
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

## Research notes (December 2026)

Six research angles (measurement community, Xray, UDP/Hysteria, Chinese community, papers,
dependencies): 95 findings, the 24 rated medium or higher checked again by someone trying to refute
them (20 confirmed, 4 plausible, 1 refuted detail). GitHub and GFW Report pages were read in full;
Chinese forums, X and Telegram only through search results. The public summary is in
anti-censorship.md, "December 2026: what changed". Bullets marked † come from findings rated low
or info, which weren't checked a second time.

- **Waves:** from 26 October (Fifth Plenum, 26–29 October) and from 17 November (APEC in Shenzhen,
  17–19 November): TCP blocked by port, then every TCP port of the address, nearly all on rented
  servers; reports contradict each other on UDP. Nothing similar found for 12 November to
  19 December. No big political meeting in late December or January; next: the Two Sessions in
  early March 2027, and the 21st Party Congress in the second half of 2027.
- † **No detection of Umbra's methods** published from July to December 2026. All Xray issues opened
  from 1 November to 19 December about blocking concern Russia's TSPU.
- **Xray upstream:** Project X said on Telegram (5 July 2026) it would "fully turn to Russia and
  Iran" and no longer handle GFW events; the REALITY server's default `minClientVer` 26.3.27 that
  followed (af7eb68, 11 July) was withdrawn in September. Expect no quick upstream fix for a
  China-only block.
- **CVE-2026-98432** (CVSS 9.8): use-after-free in the kernel's IPv4 TCP SYN handling, remote root.
  RPRX: every IPv4 TCP listener counts, SSH too; MPTCP listeners were the published exploit's way
  in (Xray 26.10.31 turned MPTCP off). Debian fixed it in 6.12.113-1. Fix: a patched kernel.
- **Fingerprint:** Xray 26.10.x "chrome" = Chrome 133, JA4 t13d1516h2_8daaf6152771_d8a2da3f94cd;
  26.11.9 = Chrome 155, t13d1517h2_8daaf6152771_cb7bf5808d99 (adds trust_anchors and ML-DSA). Chrome
  stable is 159 in December (same hello as 155 as far as known). TSPU is said to target 133.
- **Cover sites:** Xray's warning (#6508, July 2026) rests on Russian anecdotes; net4people #668
  quotes RPRX on Chinese IPs that posed as Microsoft or Apple being cut off for 180 s.
- † **QUIC:** forged CONNECTION_CLOSE + Version Negotiation against SNI `x.com` since 17 November
  (net4people #689). Some Chinese campus Wi-Fi drops QUIC Initials of 1252 bytes or more.
- † **Cloudflare's self-serve terms** forbid using it to "provide a virtual private network or other
  similar proxy services" (§2.2.1(j)), also in the version in force from 15 January 2027: a risk
  for the Relay and an input to the owners' open CDN question.
- † **Turbo's buffers:** with Salamander (any finalmask) quic-go can't raise its socket buffers
  (Xray #6662, closed: "tune sysctl"), so the server's Turbo sockets stay at
  `net.core.rmem_default`/`wmem_default`; the installer only raises the `_max` values. Raising the
  defaults (and running the tuning on `update`, which it doesn't today) is a cheap follow-up.
- † **Salamander gecko** (randomised handshake packet sizes) is in Xray since 26.6.1 as Salamander's
  `packetSize`: the "gecko still to do" item can be done, with a client and server test.
- † **Account API dependencies** before launch: hono 4.13.27 and @hono/node-server 2.1.13 (a run of
  November–December advisories), Node.js 22.24.0 (14 CVEs, among them an HTTP/2 remote crash).
- † **Still open upstream:** cover sites that send an empty EncryptedExtensions break authenticated
  REALITY since 26.10.21 (#7243, closed as not planned); REALITY dials sometimes stall (#7306);
  XHTTP's HTTP/2 framing differs from Chrome's (#7659; PR #7674 unmerged).
- † **Papers worth knowing:** CenShaper (arXiv 2611.31016) and obfsgen (2611.15019): classifiers
  catch unshaped proxy flows, shaping the first ~20 packets cuts that sharply; CenKL (S&P '27);
  "Geedge Cases" (FOCI '26); the USENIX Security '26 Geedge analysis (its code matches the GFW's).
  Chinese ISPs' fibre modems carry monitoring plugins that see visited domain names (net4people,
  November).
- † **Travel:** foreign roaming SIMs and most travel eSIMs leave the country before the GFW (a
  fallback when nothing else works); no public case in 2026 of a tourist fined for personal VPN
  use (residents were); a draft Cybercrime Prevention Law restricting circumvention tools is on the
  2026 legislative plan.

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
