# Testing Umbra Cloud by hand

Three ways to click through the Umbra Cloud flow (create an account, pay, get servers, sign in
on another device), from five minutes on your own computer to the real thing.

## 1. On your computer, in the browser (no accounts or servers needed)

Needs [Node.js](https://nodejs.org) 22.18 or newer and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/SwiftAkira/umbra && cd umbra
git checkout dev
pnpm install
pnpm demo
```

Then open <http://127.0.0.1:1420>. `pnpm demo` starts:

- the real account API, with a fresh database (deleted when you stop the demo with Ctrl+C);
- three demo servers (Tokyo, Singapore, Seoul) that report some data use every few seconds;
- a **test checkout** instead of Paddle: its "Pay (test)" button sends the same signed message
  Paddle would, so the plan switches on exactly as it will for real. No money, no Paddle account;
- the app, in your browser, pointed at that API.

Things to try:

| What | How |
| --- | --- |
| New customer | Home → **Get Umbra Cloud** → Create an account → save the number → pick a plan → Continue to payment → **Pay (test)** in the tab that opens → back in the app it moves on by itself → Connect now |
| The account | Settings → Umbra Cloud: plan, data used (grows every few seconds), devices, account number (show, copy, get a new one), sign out |
| Second device | A private window (or another browser) → <http://127.0.0.1:1420> → Sign in with an account number |
| Too many devices | Sign an account that hasn't paid (2 devices) in on a third browser: it asks which device to sign out |
| Mistakes | A wrong number; 6 new accounts within an hour (the limit is the real one: restart the demo to reset it) |
| Not paid yet | Close the "Finish paying" screen before paying: Settings shows "No active plan" with **Choose a plan** |
| Change plan | Settings → Umbra Cloud → **Change plan** → e.g. Totality, yearly → it switches once "Paddle" confirms |
| Cancel | Settings → **Manage subscription** → the test portal → Cancel → back in the app, Refresh: no plan, no servers |
| Blocked network | Open <http://127.0.0.1:1420/?blocked> (the preview pretends Umbra Cloud can't be reached directly) → Get Umbra Cloud → Create an account → **Connect through a sign-up server** → sign up and pay → the app switches to the new servers by itself |
| Umbra Cloud goes dark | Sign up and pay; add a server (below); then open <http://127.0.0.1:1420/?blocked>: the app can't reach Umbra Cloud and finds the new server in the signed backup list on the demo's mirror (Locations shows Osaka) |
| Apps and sites that skip the VPN | Open <http://127.0.0.1:1420/?demo&android> (the preview pretends to be the Android app) → Settings → Expert mode → *Your own websites* (add a link or a name to either list) and *Apps that skip the VPN* (the Chinese apps among the preview's are suggested) → connect: `document.documentElement.dataset.previewExcludedApps` and `previewSiteRules` show what the tunnel got |
| Crackdown mode | `curl -X PUT -H "Authorization: Bearer <admin token>" -H 'content-type: application/json' http://127.0.0.1:8787/internal/crackdown -d '{"on": true, "hours": 6}'`, then Settings → Umbra Cloud → Refresh: Home says censors are stricter than usual, and connecting leaves Turbo out |
| The promise | Open <http://127.0.0.1:1420/?unreachable&minute=150> (the tunnel comes up but nothing gets through, and a "minute" lasts 150 ms), sign up, pay and connect: after a few seconds Settings → Umbra Cloud says how long Umbra didn't work this month, and that each full day adds 2 free days and 13 GB of data. (Only the demo counts minutes that fast: the real API drops what can't have happened yet.) |
| Family | Settings → Umbra Cloud → Devices → **Manage** → **Add a phone or computer** → in a private window: Get Umbra Cloud → **I have a code from another device** → type the code: that window is in, with its own servers; the first window notices, and can rename or sign it out. The added window can't: no account number, no billing, no adding or signing out others |
| Trip pass | An account without a plan (e.g. after canceling) → Choose a plan → **Just one trip?** → 1 week → pay: Settings says "Trip pass · until …", with **Add days** (a second pass adds its days at the end) and no subscription to manage |
| Lost number | Note the invoice number and email on the "Paid" page → in another browser: Get Umbra Cloud → **Lost your account number?** → a new number; the old one stops working |

Adding a server to the demo (as a rotation would), with the admin token the demo prints:

```bash
curl -X PUT -H "Authorization: Bearer <admin token>" -H 'content-type: application/json' \
  http://127.0.0.1:8787/internal/servers/osaka-1 -d '{"group_id": "demo", "name": "🇯🇵 Osaka",
  "host": "198.51.100.77", "port": 443, "reality_sni": "www.microsoft.com",
  "reality_pbk": "Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM", "reality_sid": "0a1b2c3d",
  "xhttp_path": "/x", "hy2_obfs": "0123456789abcdef", "hy2_pin": "abababababababababababababababababababababababababababababababab"}'
```

Everything goes through the app's own address (the API at `/demo/api`, the checkout at
`/demo/pay`), so the demo also works when it runs on another machine and you look at it through
a preview or a tunnel: start it with `pnpm demo --expose` there (it then answers on every network
interface, so only do that on a machine you trust).

The demo's stand-in for Paddle keeps receipts, the customer portal and plan changes in memory,
with the same requests and notifications as the real Paddle.

All of the above also runs by itself: `pnpm --filter @umbra/client e2e` clicks through every row in
a real browser (it starts its own demo on other ports), and CI runs it on every push.

In the browser the connection itself is simulated (the "Protected" screens, speeds and
locations are made up), and the demo servers have made-up addresses.

## 2. The desktop app, against the demo

Run the demo without its browser app, then point the desktop app at it:

```bash
pnpm demo --no-app
```

- **An installed test build** (GitHub → Releases → "Umbra test build", see
  [updates.md](updates.md)): Settings → Advanced → **Umbra Cloud address** →
  `http://127.0.0.1:8787` (it can only be changed while signed out). Umbra Cloud then appears on
  Home and in Settings.
- **From source:** `VITE_UMBRA_API=http://127.0.0.1:8787 pnpm tauri dev` (needs Rust and the
  [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)).

The checkout opens in your normal browser. Connecting to the demo servers fails: their addresses
are made up. For real connections, use staging.

## 3. Staging: the real thing, end to end

Everything real except money: Paddle's **sandbox** takes test cards. Needs a domain, a small
server for the API and at least one fleet server (see [progress.md](progress.md), "Needs from
the owners").

1. **Paddle sandbox** (free, separate from the live account): a product with the 6 prices
   (3 plans × monthly/yearly) and 3 one-off prices for the trip passes, a notification
   destination at `https://<api>/webhooks/paddle` for the `subscription.*` events,
   `transaction.completed` (trip passes) and `adjustment.created` / `adjustment.updated`
   (refunds and chargebacks), a client-side token, and an
   API key with `transaction.read`, `customer.read`, `customer_portal_session.write`, `subscription.read` and
   `subscription.write`.
2. **Account API:** deploy as in [apps/api/README.md](../apps/api/README.md) with
   `PADDLE_SANDBOX=1`, the sandbox price ids in `UMBRA_PADDLE_PRICES`, and `UMBRA_PUBLIC_URL`.
   Never with `UMBRA_DEMO=1`: that's the local demo's switch (stand-ins, and outage reports that
   aren't checked against the clock), and the API refuses it behind a reverse proxy. Admin calls
   (`/internal/…`) go through an SSH tunnel to the server, or from the addresses in
   `UMBRA_ADMIN_ALLOW` ([fleet.md](fleet.md), "Admin calls").
3. **Checkout page:** set the repository variable `PADDLE_CLIENT_TOKEN` to the sandbox token
   (the website rebuilds; it uses the sandbox when the token starts with `test_`).
4. **A fleet server:** install Umbra on a VPS and enroll it ([fleet.md](fleet.md), "Adding a
   server").
5. **Test builds:** set the repository variable `UMBRA_API_URL_DEV` to `https://<api>`. The next
   push to `dev` builds apps with Umbra Cloud pointing at staging (`UMBRA_API_URL` does the same
   for releases, later).

Then on a phone or computer with the test build: Get Umbra Cloud → pay with a sandbox test card
(such as 4242 4242 4242 4242, any future date and CVC) → connect for real. Sign in on a second
device, watch data used grow, cancel the subscription in Paddle's sandbox dashboard and see the
servers go.

Worth trying on staging, because the stand-in can only imitate them: refund a trip pass in the
sandbox (its days should come off once Paddle approves the refund, which the sandbox does within
ten minutes) and check the alert; subscribe to an account that already has a subscription, with
the same and with another email; recover an account with the receipt's invoice number and email.

## What runs by itself

Every push runs the unit tests (account API, app, website, server tool) and real-server tests in
CI: a tunnel through every protocol, a fleet server with a paying customer, rotation to a fresh
server, and an onboarding server ([fleet.md](fleet.md), "Tests").
