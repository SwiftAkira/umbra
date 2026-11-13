/**
 * The whole Umbra Cloud flow on your own computer, to click through:  pnpm demo
 *
 *   - the account API with a fresh database (deleted when you stop the demo)
 *   - three demo servers in the lists (made-up addresses: the browser preview's connection is
 *     simulated anyway; with the desktop app, connecting to them fails)
 *   - a test checkout page instead of Paddle: "Pay" sends the same signed notification Paddle
 *     would, so the plan switches on exactly as it will for real; no money, no Paddle account
 *   - some data use every few seconds, so the "data this month" bar moves
 *   - the app in your browser (http://localhost:1420), pointed at this API
 *
 * Options: --no-app (only the API and checkout, e.g. for `pnpm tauri dev` with
 * VITE_UMBRA_API=http://127.0.0.1:8787), --port <api port> (default 8787), --expose (the app
 * answers on every network interface and any host name, e.g. behind a preview proxy; only on a
 * machine you trust, it's a demo). With the app, the API and checkout are also reachable through
 * it at /demo/api and /demo/pay, so the whole demo works from that one address.
 * Nothing here is part of the real API: the test checkout only exists in this script.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const apiPort = Number(args[args.indexOf("--port") + 1] || 0) || 8787;
const payPort = apiPort + 1;
const withApp = !args.includes("--no-app");
const expose = args.includes("--expose");
const API = `http://127.0.0.1:${apiPort}`;
const PAY = `http://127.0.0.1:${payPort}`;
const here = fileURLToPath(new URL(".", import.meta.url));
const apiDir = join(here, "..");
const repo = join(apiDir, "..", "..");

const secret = () => randomBytes(24).toString("hex");
const ADMIN = secret();
const WEBHOOK = secret();
const PRICES: Record<string, string> = {};
for (const plan of ["penumbra", "umbra", "totality"]) for (const b of ["month", "year"]) PRICES[`pri_demo_${plan}_${b}`] = `${plan}:${b}`;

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
    // With the app, the checkout goes through its dev server (the browser preview opens it there)
    UMBRA_CHECKOUT_URL: withApp ? "http://localhost:1420/demo/pay/checkout" : `${PAY}/checkout`,
    UMBRA_CORS_ORIGINS: "http://localhost:1420,http://127.0.0.1:1420",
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

/* the test checkout ------------------------------------------------------ */

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151412;color:#f5f2ea;font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:32px;border-radius:22px;background:#242320;box-shadow:0 18px 48px #0006}
h1{margin:0 0 6px;font-size:22px}p{color:#bdb7aa}small{color:#87837a}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:14px;background:#de8a6a;color:#2a1309;font:600 16px system-ui;cursor:pointer}
.tag{display:inline-block;padding:2px 10px;border-radius:99px;background:#e3b76522;color:#e3b765;font-size:13px;margin-bottom:12px}
</style><main>${body}</main>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function pay(price: string, account: string) {
  const [plan, billing] = (PRICES[price] ?? "").split(":");
  if (!plan || !/^acc_[0-9a-f]{24}$/.test(account)) throw new Error("bad checkout link");
  const now = new Date();
  const ends = new Date(now.getTime() + (billing === "year" ? 365 : 30) * 86400_000);
  const raw = JSON.stringify({
    event_id: `evt_demo_${randomBytes(8).toString("hex")}`,
    event_type: "subscription.created",
    occurred_at: now.toISOString(),
    data: {
      id: `sub_demo_${randomBytes(8).toString("hex")}`,
      status: "active",
      customer_id: "ctm_demo",
      custom_data: { account_id: account },
      items: [{ price: { id: price } }],
      current_billing_period: { starts_at: now.toISOString(), ends_at: ends.toISOString() },
    },
  });
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", WEBHOOK).update(`${ts}:${raw}`).digest("hex");
  const res = await fetch(`${API}/webhooks/paddle`, { method: "POST", headers: { "content-type": "application/json", "paddle-signature": `ts=${ts};h1=${h1}` }, body: raw });
  if (!res.ok) throw new Error(`webhook refused: ${res.status}`);
  return plan;
}

const checkout = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", PAY);
  const send = (status: number, html: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  };
  try {
    if (url.pathname === "/checkout") {
      const price = url.searchParams.get("price") ?? "";
      const account = url.searchParams.get("account") ?? "";
      const [plan = "?", billing = "?"] = (PRICES[price] ?? "").split(":");
      return send(
        200,
        page(
          "Test checkout",
          `<span class="tag">Test checkout · no money moves</span><h1>Umbra Cloud · ${esc(plan[0]!.toUpperCase() + plan.slice(1))}</h1>
<p>Billed ${billing === "year" ? "yearly" : "monthly"}. In the real app this is Paddle's checkout (card, PayPal, Apple Pay).</p>
<form method="post" action="pay"><input type="hidden" name="price" value="${esc(price)}"><input type="hidden" name="account" value="${esc(account)}">
<button>Pay (test)</button></form><small>The demo sends the same signed notification Paddle would.</small>`,
        ),
      );
    }
    if (url.pathname === "/pay" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      const plan = await pay(form.get("price") ?? "", form.get("account") ?? "");
      log(`test payment: ${plan}`);
      // Through the app's dev server, offer the way back (a browser that opened this in the same tab)
      const back = req.headers["x-umbra-demo"] ? `<a href="/"><button type="button">Back to Umbra</button></a>` : "";
      return send(200, page("Paid", `<h1>Paid ✓</h1><p>Your ${esc(plan)} plan is active. Go back to Umbra: it notices by itself within a few seconds.</p>${back}`));
    }
    send(404, page("Not found", "<h1>Not found</h1>"));
  } catch (e) {
    send(400, page("Error", `<h1>That didn't work</h1><p>${esc(e instanceof Error ? e.message : String(e))}</p>`));
  }
});
await new Promise<void>((resolve) => checkout.listen(payPort, "127.0.0.1", resolve));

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
      UMBRA_DEMO_API_PORT: String(apiPort),
      UMBRA_DEMO_PAY_PORT: String(payPort),
      UMBRA_DEMO_EXPOSE: expose ? "1" : "0",
    },
  });
  children.push(app);
  log("the app          http://localhost:1420   (Settings → Umbra Cloud, or Home → Get Umbra Cloud)");
} else {
  log(`the app: run it yourself with VITE_UMBRA_API=${API}  (e.g. pnpm --filter @umbra/client tauri dev)`);
}
log("Ctrl+C stops everything and deletes the demo's data.");
