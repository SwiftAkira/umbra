/**
 * The whole Umbra Cloud flow on your own computer, to click through:  pnpm demo
 *
 *   - the account API with a fresh database (deleted when you stop the demo)
 *   - three demo servers in the lists (made-up addresses: the browser preview's connection is
 *     simulated anyway; with the desktop app, connecting to them fails)
 *   - a test checkout page instead of Paddle: "Pay" sends the same signed notification Paddle
 *     would, so the plan switches on exactly as it will for real; no money, no Paddle account
 *   - a stand-in for Paddle's API and customer portal: receipts (so "Lost your account number?"
 *     works), changing plans, and canceling
 *   - some data use every few seconds, so the "data this month" bar moves
 *   - signed backup server lists, and a mirror of them (on the checkout server, at
 *     /mirror/umbra-list.json) that the app knows: with ?blocked the app still finds its servers
 *   - the app in your browser (http://localhost:1420), pointed at this API
 *
 * Options: --no-app (only the API and checkout, e.g. for `pnpm tauri dev` with
 * VITE_UMBRA_API=http://127.0.0.1:8787), --port <api port> (default 8787; the checkout and the
 * Paddle stand-in use the next two), --app-port <port> (default 1420), --expose (the app
 * answers on every network interface and any host name, e.g. behind a preview proxy; only on a
 * machine you trust, it's a demo). With the app, the API and checkout are also reachable through
 * it at /demo/api and /demo/pay, so the whole demo works from that one address.
 * Nothing here is part of the real API: the test checkout only exists in this script.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publicKeyOf, signingKeyFromSeed } from "../src/backuplist.ts";

const args = process.argv.slice(2);
const apiPort = Number(args[args.indexOf("--port") + 1] || 0) || 8787;
const payPort = apiPort + 1;
const paddlePort = apiPort + 2;
const withApp = !args.includes("--no-app");
const appPort = Number(args[args.indexOf("--app-port") + 1] || 0) || 1420;
const expose = args.includes("--expose");
const API = `http://127.0.0.1:${apiPort}`;
const PAY = `http://127.0.0.1:${payPort}`;
const here = fileURLToPath(new URL(".", import.meta.url));
const apiDir = join(here, "..");
const repo = join(apiDir, "..", "..");

const secret = () => randomBytes(24).toString("hex");
// UMBRA_DEMO_ADMIN_TOKEN: a known admin token, for tests that change the fleet (e2e/cloud.mjs)
const ADMIN = process.env.UMBRA_DEMO_ADMIN_TOKEN || secret();
// The backup lists' signing key; the app is built with its public half
const LIST_SEED = randomBytes(32).toString("hex");
const LIST_KEY = publicKeyOf(signingKeyFromSeed(LIST_SEED));
const WEBHOOK = secret();
const PRICES: Record<string, string> = {};
// Shaped like Paddle's ids (pri_ + 26 characters), as the real API checks
for (const plan of ["penumbra", "umbra", "totality"]) for (const b of ["month", "year"]) PRICES[`pri_${`demo${plan}${b}`.padEnd(26, "0")}`] = `${plan}:${b}`;
// Trip passes: one-off prices in Paddle
for (const days of [7, 14, 30]) PRICES[`pri_${`demopass${days}`.padEnd(26, "0")}`] = `pass:${days}`;
const isPass = (price: string) => PRICES[price]?.startsWith("pass:") ?? false;
const passName = (price: string) => ({ "7": "1 week", "14": "2 weeks", "30": "1 month" })[PRICES[price]!.split(":")[1]!] ?? "?";

const dir = mkdtempSync(join(tmpdir(), "umbra-demo-"));
const children: ChildProcess[] = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    // The app runs in its own process group (pnpm → vite): stop all of it
    try {
      if (c.pid && process.platform !== "win32") process.kill(-c.pid, "SIGTERM");
      else c.kill("SIGTERM");
    } catch {
      c.kill("SIGTERM");
    }
  }
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

const log = (s: string) => console.log(`\x1b[38;5;173m◐\x1b[0m ${s}`);

/* the account API ------------------------------------------------------- */

const api = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/main.ts"], {
  cwd: apiDir,
  stdio: ["ignore", "inherit", "inherit"],
  env: {
    ...process.env,
    UMBRA_PEPPER: secret(),
    UMBRA_ADMIN_TOKEN: ADMIN,
    PADDLE_WEBHOOK_SECRET: WEBHOOK,
    UMBRA_PADDLE_PRICES: JSON.stringify(PRICES),
    UMBRA_DB: join(dir, "demo.db"),
    HOST: "127.0.0.1",
    PORT: String(apiPort),
    // The switch for everything demo-only below (stand-ins, browser origins) and for outage
    // reports that aren't checked against the clock: the e2e runs a "day" in seconds
    UMBRA_DEMO: "1",
    // With the app, the checkout goes through its dev server (the browser preview opens it there)
    UMBRA_CHECKOUT_URL: withApp ? `http://127.0.0.1:${appPort}/demo/pay/checkout` : `${PAY}/checkout`,
    UMBRA_CORS_ORIGINS: `http://localhost:${appPort},http://127.0.0.1:${appPort}`,
    // The stand-in for Paddle's API below: receipts (account recovery), portal, plan changes
    PADDLE_API_KEY: "demo",
    PADDLE_API_BASE_URL: `http://127.0.0.1:${paddlePort}`,
    UMBRA_LIST_SIGNING_KEY: LIST_SEED,
  },
});
children.push(api);
api.on("exit", (code) => {
  if (!stopping) {
    console.error(`The account API stopped (${code}). Is port ${apiPort} in use? Try: pnpm demo --port 8797`);
    stop(1);
  }
});

async function call(method: string, path: string, body?: unknown, token = ADMIN) {
  const res = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

for (let i = 0; ; i++) {
  try {
    await fetch(`${API}/health`);
    break;
  } catch {
    if (i > 50) throw new Error("The account API didn't start");
    await new Promise((r) => setTimeout(r, 200));
  }
}

/* demo servers ----------------------------------------------------------- */

const agents: string[] = [];
const servers = [
  { id: "tokyo-1", name: "🇯🇵 Tokyo", host: "198.51.100.7" },
  { id: "singapore-1", name: "🇸🇬 Singapore", host: "198.51.100.23" },
  { id: "seoul-1", name: "🇰🇷 Seoul", host: "203.0.113.41" },
];
for (const s of servers) {
  const r = await call("PUT", `/internal/servers/${s.id}`, {
    group_id: "demo",
    name: s.name,
    host: s.host,
    port: 443,
    reality_sni: "www.microsoft.com",
    reality_pbk: "Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM",
    reality_sid: randomBytes(4).toString("hex"),
    xhttp_path: `/${randomBytes(4).toString("hex")}`,
    hy2_obfs: randomBytes(16).toString("hex"),
    hy2_pin: randomBytes(32).toString("hex"),
    hop_ports: "20000-20255",
  });
  agents.push(r.agent_token);
}

// A sign-up (onboarding) server, built into the app: try the app with ?blocked to see it used
const signupLinks = [
  `vless://${randomUUID()}@198.51.100.99:443?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision&sni=www.microsoft.com&fp=chrome&pbk=Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM&sid=6ba85179#Sign-up%20%C2%B7%20Stealth`,
  `hysteria2://${randomBytes(16).toString("hex")}@198.51.100.99:443/?sni=www.microsoft.com&obfs=salamander&obfs-password=${randomBytes(16).toString("hex")}&insecure=1&pinSHA256=${randomBytes(32).toString("hex")}#Sign-up%20%C2%B7%20Turbo`,
];
await call("PUT", "/internal/onboarding/signup-1", { name: "Sign-up", host: "198.51.100.99", links: signupLinks });

// Data use: each demo server reports a bit of traffic for everyone on it, every few seconds
setInterval(async () => {
  for (const token of agents) {
    try {
      const { users } = await call("GET", "/agent/users", undefined, token);
      if (!users.length) continue;
      const devices = Object.fromEntries(users.map((u: { email: string }) => [u.email, Math.round(20e6 + Math.random() * 60e6)]));
      await call("POST", "/agent/usage", { devices }, token);
    } catch {
      /* the demo carries on */
    }
  }
}, 5000).unref();

/* the test checkout and a stand-in for Paddle --------------------------- */

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151412;color:#f5f2ea;font:16px/1.5 system-ui,sans-serif}
main{max-width:440px;margin:16px;padding:32px;border-radius:22px;background:#242320;box-shadow:0 18px 48px #0006}
h1{margin:0 0 6px;font-size:22px}p{color:#bdb7aa}small{color:#87837a}label{display:block;margin-top:14px;font-size:14px;color:#bdb7aa}
input{box-sizing:border-box;width:100%;margin-top:6px;padding:12px;border-radius:12px;border:1px solid #3b3935;background:#1a1917;color:#f5f2ea;font:15px system-ui}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:14px;background:#de8a6a;color:#2a1309;font:600 16px system-ui;cursor:pointer}
button.ghost{background:#302f2b;color:#f5f2ea}
.tag{display:inline-block;padding:2px 10px;border-radius:99px;background:#e3b76522;color:#e3b765;font-size:13px;margin-bottom:12px}
.receipt{margin-top:14px;padding:12px 14px;border-radius:12px;background:#1a1917;font-size:14px;color:#bdb7aa}.receipt b{color:#f5f2ea}
</style><main>${body}</main>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const paddleId = (prefix: string) => `${prefix}_${randomBytes(13).toString("hex")}`;

/** What "Paddle" knows in this demo */
interface Sub {
  /** A subscription (sub_…), or a trip pass's one-off transaction (txn_…) */
  id: string;
  pass: boolean;
  accountId: string;
  customerId: string;
  price: string;
  status: "active" | "canceled";
  periodStart: Date;
  periodEnd: Date;
  invoices: string[];
}
const subs = new Map<string, Sub>();
const emails = new Map<string, string>(); // customer id → email
let invoiceN = 10000;

const periodFrom = (start: Date, price: string) =>
  new Date(start.getTime() + (PRICES[price]?.endsWith(":year") ? 365 : 30) * 86400_000);

/** Sends a signed notification for `sub`, exactly as Paddle would: subscription.*, or a trip pass's transaction.completed */
async function notifyApi(type: string, sub: Sub) {
  const raw = JSON.stringify({
    event_id: paddleId("evt"),
    event_type: type,
    occurred_at: new Date().toISOString(),
    data: sub.pass
      ? {
          id: sub.id,
          status: "completed",
          customer_id: sub.customerId,
          subscription_id: null,
          custom_data: { account_id: sub.accountId },
          items: [{ price: { id: sub.price }, quantity: 1 }],
          invoice_number: sub.invoices[0],
        }
      : {
          id: sub.id,
          status: sub.status,
          customer_id: sub.customerId,
          custom_data: { account_id: sub.accountId },
          items: [{ price: { id: sub.price } }],
          current_billing_period: { starts_at: sub.periodStart.toISOString(), ends_at: sub.periodEnd.toISOString() },
        },
  });
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", WEBHOOK).update(`${ts}:${raw}`).digest("hex");
  const res = await fetch(`${API}/webhooks/paddle`, { method: "POST", headers: { "content-type": "application/json", "paddle-signature": `ts=${ts};h1=${h1}` }, body: raw });
  if (!res.ok) throw new Error(`webhook refused: ${res.status}`);
}

function pay(price: string, account: string, email: string): Sub {
  if (!PRICES[price] || !/^acc_[0-9a-f]{24}$/.test(account)) throw new Error("bad checkout link");
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("that email doesn't look right");
  const customerId = [...emails].find(([, e]) => e === email.toLowerCase())?.[0] ?? paddleId("ctm");
  emails.set(customerId, email.toLowerCase());
  const now = new Date();
  const pass = isPass(price);
  const sub: Sub = {
    id: paddleId(pass ? "txn" : "sub"),
    pass,
    accountId: account,
    customerId,
    price,
    status: "active",
    periodStart: now,
    periodEnd: periodFrom(now, price),
    invoices: [`325-${++invoiceN}`],
  };
  subs.set(sub.id, sub);
  return sub;
}

// Pages people see: the test checkout, and a test version of Paddle's customer portal
const checkout = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", PAY);
  const viaApp = !!req.headers["x-umbra-demo"];
  const back = viaApp ? `<a href="/"><button type="button" class="ghost">Back to Umbra</button></a>` : "";
  const send = (status: number, html: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  };
  const form = async () => {
    let body = "";
    for await (const chunk of req) body += chunk;
    return new URLSearchParams(body);
  };
  try {
    // A mirror of the backup list (the real ones are copies on big hosts, see docs/fleet.md)
    if (url.pathname === "/mirror/umbra-list.json") {
      const r = await fetch(`${API}/v1/list`);
      res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" });
      res.end(await r.text());
      return;
    }
    if (url.pathname === "/checkout") {
      const price = url.searchParams.get("price") ?? "";
      const account = url.searchParams.get("account") ?? "";
      const [plan = "?", billing = "?"] = (PRICES[price] ?? "").split(":");
      const what = isPass(price) ? `Trip pass · ${passName(price)}` : cap(plan);
      const terms = isPass(price) ? "One payment, no subscription: it simply ends." : `Billed ${billing === "year" ? "yearly" : "monthly"}.`;
      return send(
        200,
        page(
          "Test checkout",
          `<span class="tag">Test checkout · no money moves</span><h1>Umbra Cloud · ${esc(what)}</h1>
<p>${terms} In the real app this is Paddle's checkout (card, PayPal, Apple Pay).</p>
<form method="post" action="pay"><input type="hidden" name="price" value="${esc(price)}"><input type="hidden" name="account" value="${esc(account)}">
<label>Email for the receipt<input name="email" type="email" value="you@example.com" required></label>
<button>Pay (test)</button></form><small>The demo sends the same signed notification Paddle would.</small>`,
        ),
      );
    }
    if (url.pathname === "/pay" && req.method === "POST") {
      const f = await form();
      const sub = pay(f.get("price") ?? "", f.get("account") ?? "", (f.get("email") ?? "").trim());
      await notifyApi(sub.pass ? "transaction.completed" : "subscription.created", sub);
      const [plan] = PRICES[sub.price]!.split(":");
      const what = sub.pass ? `trip pass (${passName(sub.price)})` : `${cap(plan!)} plan`;
      log(`test payment: ${sub.pass ? `trip pass ${passName(sub.price)}` : plan}, receipt ${sub.invoices[0]} to ${emails.get(sub.customerId)}`);
      return send(
        200,
        page(
          "Paid",
          `<h1>Paid ✓</h1><p>Your ${esc(what)} is active. Go back to Umbra: it notices by itself within a few seconds.</p>
<div class="receipt">Receipt emailed to <b>${esc(emails.get(sub.customerId)!)}</b><br>Invoice number <b>${esc(sub.invoices[0]!)}</b><br><small>(with these two, "Lost your account number?" gets you in again)</small></div>${back}`,
        ),
      );
    }
    if (url.pathname === "/portal") {
      const sub = subs.get(url.searchParams.get("sub") ?? "");
      if (!sub) return send(404, page("Not found", "<h1>No such subscription</h1>"));
      const [plan, billing] = PRICES[sub.price]!.split(":");
      const canceled = sub.status === "canceled";
      return send(
        200,
        page(
          "Test portal",
          `<span class="tag">Test portal · stands in for Paddle's</span><h1>Umbra Cloud · ${esc(cap(plan!))}</h1>
<p>${canceled ? "Canceled." : `Billed ${billing === "year" ? "yearly" : "monthly"}, renews on ${sub.periodEnd.toISOString().slice(0, 10)}.`}</p>
<div class="receipt">Invoices: <b>${sub.invoices.map(esc).join(", ")}</b><br>Email: <b>${esc(emails.get(sub.customerId) ?? "")}</b></div>
${canceled ? "" : `<form method="post" action="cancel"><input type="hidden" name="sub" value="${esc(sub.id)}"><button>Cancel subscription (test)</button></form>
<small>Paddle's real portal cancels at the end of the paid period; the demo cancels right away, so you can see the servers go.</small>`}${back}`,
        ),
      );
    }
    if (url.pathname === "/cancel" && req.method === "POST") {
      const sub = subs.get((await form()).get("sub") ?? "");
      if (!sub) return send(404, page("Not found", "<h1>No such subscription</h1>"));
      sub.status = "canceled";
      await notifyApi("subscription.canceled", sub);
      log(`test portal: ${sub.id} canceled`);
      return send(200, page("Canceled", `<h1>Canceled</h1><p>Umbra takes the servers away within a minute.</p>${back}`));
    }
    send(404, page("Not found", "<h1>Not found</h1>"));
  } catch (e) {
    send(400, page("Error", `<h1>That didn't work</h1><p>${esc(e instanceof Error ? e.message : String(e))}</p>${back}`));
  }
});
await new Promise<void>((resolve) => checkout.listen(payPort, "127.0.0.1", resolve));

// The API's calls to "Paddle": the same paths and shapes as Paddle's API (src/paddle-api.ts)
const portalBase = withApp ? `http://127.0.0.1:${appPort}/demo/pay` : PAY;
const paddle = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://paddle");
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.headers.authorization !== "Bearer demo") return json(403, { error: { code: "forbidden" } });
  let body = "";
  for await (const chunk of req) body += chunk;
  let m: RegExpExecArray | null;
  if (req.method === "GET" && url.pathname === "/transactions") {
    const n = url.searchParams.get("invoice_number");
    const sub = [...subs.values()].find((s) => s.invoices.includes(n ?? ""));
    return json(200, {
      data: sub ? [{ invoice_number: n, customer_id: sub.customerId, subscription_id: sub.pass ? null : sub.id, custom_data: { account_id: sub.accountId } }] : [],
    });
  }
  if (req.method === "GET" && (m = /^\/customers\/(ctm_\w+)$/.exec(url.pathname))) {
    const email = emails.get(m[1]!);
    return email ? json(200, { data: { id: m[1], email } }) : json(404, { error: { code: "entity_not_found" } });
  }
  if (req.method === "POST" && (m = /^\/customers\/(ctm_\w+)\/portal-sessions$/.exec(url.pathname))) {
    const ids: string[] = JSON.parse(body || "{}").subscription_ids ?? [];
    return json(201, {
      data: {
        urls: {
          general: { overview: `${portalBase}/portal?sub=${ids[0] ?? ""}` },
          subscriptions: ids.map((id) => ({ id, view_subscription: `${portalBase}/portal?sub=${id}` })),
        },
      },
    });
  }
  if (req.method === "GET" && (m = /^\/subscriptions\/(sub_\w+)$/.exec(url.pathname))) {
    const sub = subs.get(m[1]!);
    if (!sub) return json(404, { error: { code: "entity_not_found" } });
    return json(200, { data: { id: sub.id, status: sub.status, next_billed_at: sub.status === "active" ? sub.periodEnd.toISOString() : null } });
  }
  if (req.method === "PATCH" && (m = /^\/subscriptions\/(sub_\w+)$/.exec(url.pathname))) {
    const sub = subs.get(m[1]!);
    const patch = JSON.parse(body || "{}");
    if (!sub || sub.status !== "active") return json(404, { error: { code: "entity_not_found" } });
    // The promise's free days: the next payment moves back, nothing charged
    if (patch.next_billed_at) {
      const at = new Date(patch.next_billed_at);
      if (Number.isNaN(at.getTime()) || at <= new Date() || patch.proration_billing_mode !== "do_not_bill") {
        return json(400, { error: { code: "invalid_field" } });
      }
      sub.periodEnd = at;
      json(200, { data: { id: sub.id, status: sub.status, next_billed_at: at.toISOString() } });
      log(`test free days: ${sub.id} next billed ${at.toISOString().slice(0, 10)}`);
      setTimeout(() => void notifyApi("subscription.updated", sub).catch(() => undefined), 1500);
      return;
    }
    const price = patch.items?.[0]?.price_id;
    if (!PRICES[price]) return json(400, { error: { code: "price_not_found" } });
    const yearlyBefore = PRICES[sub.price]!.endsWith(":year");
    sub.price = price;
    if (PRICES[price]!.endsWith(":year") !== yearlyBefore) {
      // Another billing period starts now (Paddle prorates what's left of the old one)
      sub.periodStart = new Date();
      sub.periodEnd = periodFrom(sub.periodStart, price);
    }
    sub.invoices.push(`325-${++invoiceN}`);
    json(200, { data: { id: sub.id, status: sub.status } });
    log(`test plan change: ${PRICES[price]}`);
    setTimeout(() => void notifyApi("subscription.updated", sub).catch(() => undefined), 1500); // Paddle notifies shortly after
    return;
  }
  json(404, { error: { code: "not_found" } });
});
await new Promise<void>((resolve) => paddle.listen(paddlePort, "127.0.0.1", resolve));

/* the app ----------------------------------------------------------------- */

log(`account API      ${API}`);
log(`test checkout    ${PAY}/checkout`);
if (withApp) {
  const app = spawn("pnpm", ["--filter", "@umbra/client", "dev"], {
    cwd: repo,
    detached: process.platform !== "win32",
    shell: process.platform === "win32",
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      VITE_UMBRA_API: "/demo/api",
      VITE_UMBRA_ONBOARDING: signupLinks.join(" "),
      VITE_UMBRA_LIST_KEY: LIST_KEY,
      VITE_UMBRA_LIST_URLS: "/demo/pay/mirror/umbra-list.json",
      UMBRA_DEMO_API_PORT: String(apiPort),
      UMBRA_DEMO_PAY_PORT: String(payPort),
      UMBRA_DEMO_APP_PORT: String(appPort),
      UMBRA_DEMO_EXPOSE: expose ? "1" : "0",
    },
  });
  children.push(app);
  log(`the app          http://127.0.0.1:${appPort}   (Settings → Umbra Cloud, or Home → Get Umbra Cloud)`);
  log(`                 http://127.0.0.1:${appPort}/?blocked   pretends Umbra Cloud is blocked here: the app offers a sign-up server`);
} else {
  log(`the app: run it yourself with VITE_UMBRA_API=${API}  (e.g. pnpm --filter @umbra/client tauri dev)`);
  log(`  backup lists: VITE_UMBRA_LIST_KEY=${LIST_KEY} VITE_UMBRA_LIST_URLS=${PAY}/mirror/umbra-list.json`);
}
log(`admin token      ${ADMIN}   (for /internal/…, e.g. adding a server: docs/testing.md)`);
log("Ctrl+C stops everything and deletes the demo's data.");
