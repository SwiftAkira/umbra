import { createHmac } from "node:crypto";
import { parseShareLink } from "@umbra/xray-config";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp, forwardedFor } from "../src/app.ts";
import { parsePasses, parsePrices, type Config } from "../src/config.ts";
import { GRACE_SECONDS } from "../src/paddle.ts";
import { paddleApi, type PaddleApi } from "../src/paddle-api.ts";
import { pruneOld } from "../src/housekeeping.ts";
import { checkFleet, discordNotifier } from "../src/monitor.ts";
import { Store } from "../src/store.ts";

const ADMIN = "admin-token-".padEnd(40, "x");
const PADDLE_SECRET = "pdl_ntfset_test_secret_value";
const config: Config = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  pepper: "pepper-".padEnd(40, "p"),
  adminToken: ADMIN,
  paddleWebhookSecret: PADDLE_SECRET,
  prices: parsePrices(
    JSON.stringify({
      pri_penumbra_m: "penumbra:month",
      pri_umbra_m: "umbra:month",
      pri_umbra_y: "umbra:year",
      pri_totality_y: "totality:year",
    }),
  ),
  passes: parsePasses(JSON.stringify({ pri_pass_7: "pass:7", pri_pass_14: "pass:14", pri_pass_30: "pass:30" })),
  trustProxy: false,
  paddleApiKey: null,
  paddleSandbox: false,
  paddleApiBase: null,
  checkoutUrl: "https://umbra.example/checkout/",
  discordWebhookUrl: null,
  publicUrl: "https://api.umbra.example",
  installerUrl: "https://umbra.example/install.sh",
  sshPublicKey: null,
  rotateHours: 0,
  rotateOnBlock: true,
  drainMinutes: 45,
  corsOrigins: [],
  listSigningKey: null,
  listCert: null,
  listMirrors: [],
  listTargets: [],
  cdn: null,
  linkUrl: "https://swiftakira.github.io/umbra/link/",
  // Tests call from made-up addresses: /internal's address check has tests of its own
  adminAllow: ["any"],
  adminReadToken: null,
  installerSha256: null,
  promiseMaxDownDays: 5,
  groupFill: 0,
  demo: false,
};

const DAY = 24 * 3600;
const GB = 1_000_000_000;

let clock: number;
let store: Store;
let ip: string;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  clock = Date.parse("2026-11-13T12:00:00Z");
  store = new Store(":memory:");
  ip = "203.0.113.1";
  agents = {};
  app = createApp({ store, config, now: () => clock, clientIp: () => ip });
});

const nowSec = () => Math.floor(clock / 1000);
const iso = (sec: number) => new Date(sec * 1000).toISOString();

async function call(method: string, path: string, opts: { body?: unknown; token?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function signup(): Promise<string> {
  const r = await call("POST", "/v1/accounts");
  expect(r.status).toBe(201);
  return r.json.account_number;
}

async function login(number: string, extra: Record<string, unknown> = {}) {
  return call("POST", "/v1/login", { body: { account_number: number, device_name: "Phone", platform: "android", ...extra } });
}

/** A Paddle notification, signed the way Paddle signs them */
async function paddle(event: Record<string, unknown>, opts: { ts?: number; secret?: string } = {}) {
  const raw = JSON.stringify(event);
  const ts = opts.ts ?? nowSec();
  const h1 = createHmac("sha256", opts.secret ?? PADDLE_SECRET).update(`${ts}:${raw}`).digest("hex");
  return call("POST", "/webhooks/paddle", { body: raw, headers: { "paddle-signature": `ts=${ts};h1=${h1}` } });
}

let eventN = 0;
function subscriptionEvent(o: {
  type?: string;
  status?: string;
  price?: string;
  accountId?: string;
  subscriptionId?: string;
  periodEnd?: number;
  occurredAt?: number;
  eventId?: string;
}) {
  return {
    event_id: o.eventId ?? `evt_${++eventN}`,
    event_type: o.type ?? "subscription.created",
    occurred_at: iso(o.occurredAt ?? nowSec()),
    data: {
      id: o.subscriptionId ?? "sub_1",
      status: o.status ?? "active",
      customer_id: "ctm_1",
      custom_data: o.accountId ? { account_id: o.accountId } : null,
      items: [{ price: { id: o.price ?? "pri_umbra_m" } }],
      current_billing_period: { starts_at: iso(nowSec()), ends_at: iso(o.periodEnd ?? nowSec() + 30 * DAY) },
    },
  };
}

/** Agent tokens of the servers registered in this test, by server id */
let agents: Record<string, string> = {};

async function server(id: string, extra: Record<string, unknown> = {}) {
  const r = await call("PUT", `/internal/servers/${id}`, {
    token: ADMIN,
    body: {
      group_id: "g1",
      name: `Tokyo ${id}`,
      host: "198.51.100.7",
      port: 443,
      reality_sni: "www.microsoft.com",
      reality_pbk: "pubKeyAbc123",
      reality_sid: "a1b2c3d4",
      xhttp_path: "/x9y8",
      hy2_obfs: "obfsSecret",
      hy2_pin: "AB:CD:EF",
      ...extra,
    },
  });
  if (r.json?.agent_token) agents[id] = r.json.agent_token;
  return r;
}

/** Signs up, logs in and pays for a plan; returns the account number, device token and account id */
async function paidAccount(price = "pri_umbra_m", subscriptionId = "sub_1") {
  const number = await signup();
  const l = await login(number);
  expect(l.status).toBe(201);
  const accountId = l.json.account.account_id as string;
  expect((await paddle(subscriptionEvent({ accountId, price, subscriptionId }))).status).toBe(200);
  return { number, token: l.json.device_token as string, accountId };
}

describe("accounts", () => {
  it("hands out a 16-digit account number, and nothing else", async () => {
    const r = await call("POST", "/v1/accounts");
    expect(r.status).toBe(201);
    expect(r.json.account_number).toMatch(/^\d{4} \d{4} \d{4} \d{4}$/);
    expect(Object.keys(r.json)).toEqual(["account_number"]);
  });

  it("signs in with the number, spaces or not", async () => {
    const number = await signup();
    const r = await login(number.replace(/ /g, ""));
    expect(r.status).toBe(201);
    expect(r.json.device_token).toMatch(/^umb_/);
    expect(r.json.account).toMatchObject({ active: false, plan: null, device_limit: 2 });
    expect(r.json.account.devices).toEqual([expect.objectContaining({ name: "Phone", platform: "android", this_device: true })]);
  });

  it("refuses wrong and malformed numbers", async () => {
    await signup();
    expect((await login("0000 0000 0000 0000")).status).toBe(401);
    expect((await login("1234")).status).toBe(400);
    expect((await login("")).status).toBe(400);
  });

  it("stores only a hash of the account number", async () => {
    const number = (await signup()).replace(/ /g, "");
    const dump = JSON.stringify(store.db.prepare("SELECT * FROM accounts").all());
    expect(dump).not.toContain(number);
  });

  it("swaps the number for a new one, and the old one stops working", async () => {
    const number = await signup();
    const { json } = await login(number);
    const r = await call("POST", "/v1/account/number", { token: json.device_token });
    expect(r.status).toBe(200);
    expect(r.json.account_number).not.toBe(number);
    expect((await login(number)).status).toBe(401);
    expect((await login(r.json.account_number)).status).toBe(201);
  });
});

describe("devices", () => {
  it("stops at the device limit and lets you replace one", async () => {
    const number = await signup();
    await login(number);
    await login(number);
    const full = await login(number);
    expect(full.status).toBe(409);
    expect(full.json).toMatchObject({ error: "device_limit", limit: 2 });
    expect(full.json.devices).toHaveLength(2);
    const r = await login(number, { replace_device_id: full.json.devices[0].id });
    expect(r.status).toBe(201);
    expect(r.json.account.devices).toHaveLength(2);
  });

  it("allows more devices on a paid plan", async () => {
    const { number } = await paidAccount("pri_umbra_m");
    for (let i = 0; i < 4; i++) expect((await login(number)).status).toBe(201);
    expect((await login(number)).status).toBe(409); // 5 devices on Umbra
  });

  it("signs a device out, after which its token is useless", async () => {
    const number = await signup();
    const { json } = await login(number);
    expect((await call("GET", "/v1/account", { token: json.device_token })).status).toBe(200);
    expect((await call("DELETE", `/v1/devices/${json.device.id}`, { token: json.device_token })).status).toBe(204);
    expect((await call("GET", "/v1/account", { token: json.device_token })).status).toBe(401);
  });

  it("can't touch another account's devices", async () => {
    const a = await login(await signup());
    const b = await login(await signup());
    const r = await call("DELETE", `/v1/devices/${b.json.device.id}`, { token: a.json.device_token });
    expect(r.status).toBe(404);
  });
});

describe("servers", () => {
  it("asks for payment first", async () => {
    const { json } = await login(await signup());
    expect((await call("GET", "/v1/servers", { token: json.device_token })).status).toBe(402);
  });

  it("gives a paying device links the app can import, with its own credentials", async () => {
    await server("s1", { hop_ports: "20000-20255" });
    const { token } = await paidAccount();
    const r = await call("GET", "/v1/servers", { token });
    expect(r.status).toBe(200);
    expect(r.json.servers).toHaveLength(1);
    const links: string[] = r.json.servers[0].links;
    expect(links).toHaveLength(4);
    const [stealth, stealthPlus, turbo, hop] = links.map(parseShareLink);
    expect(stealth).toMatchObject({ protocol: "vless", address: "198.51.100.7", port: 443, flow: "xtls-rprx-vision", name: "Tokyo s1 · Stealth" });
    expect(stealth!.security).toMatchObject({ type: "reality", sni: "www.microsoft.com", publicKey: "pubKeyAbc123", shortId: "a1b2c3d4" });
    expect(stealthPlus).toMatchObject({ protocol: "vless", name: "Tokyo s1 · Stealth+" });
    expect(stealthPlus!.transport).toMatchObject({ network: "xhttp", path: "/x9y8" });
    expect(turbo).toMatchObject({ protocol: "hysteria2", name: "Tokyo s1 · Turbo" });
    expect(hop!.name).toBe("Tokyo s1 · Turbo Hop");

    // The credentials are this device's, as the fleet hands them to the servers
    const users = await call("GET", "/agent/users", { token: agents.s1 });
    expect(users.json.users).toEqual([{ email: expect.stringMatching(/^dev_/), uuid: stealth!.uuid, hy2_password: turbo!.password }]);
  });

  it("only shows premium servers to Totality", async () => {
    await server("s1");
    await server("p1", { premium: true });
    const umbra = await paidAccount("pri_umbra_m", "sub_1");
    const totality = await paidAccount("pri_totality_y", "sub_2");
    const names = async (token: string) => (await call("GET", "/v1/servers", { token })).json.servers.map((s: { id: string }) => s.id);
    expect(await names(umbra.token)).toEqual(["s1"]);
    expect(await names(totality.token)).toEqual(["p1", "s1"]);
  });

  it("keeps each account in one group, so it never sees the rest of the fleet", async () => {
    await server("a1", { group_id: "ga" });
    await server("b1", { group_id: "gb" });
    const first = await paidAccount("pri_umbra_m", "sub_1");
    const second = await paidAccount("pri_umbra_m", "sub_2");
    const ids = async (token: string) => (await call("GET", "/v1/servers", { token })).json.servers.map((s: { id: string }) => s.id);
    const a = await ids(first.token);
    const b = await ids(second.token);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a).not.toEqual(b); // spread over the two groups
    expect(await ids(first.token)).toEqual(a); // and refreshing shows nothing new
    const seen = store.db.prepare("SELECT account_id, server_id FROM exposures").all();
    expect(seen).toHaveLength(2);
  });

  it("drops retired servers from the list", async () => {
    await server("s1");
    await server("s2");
    const { token } = await paidAccount();
    expect((await call("DELETE", "/internal/servers/s1", { token: ADMIN })).status).toBe(204);
    const r = await call("GET", "/v1/servers", { token });
    expect(r.json.servers.map((s: { id: string }) => s.id)).toEqual(["s2"]);
  });
});

describe("paddle", () => {
  it("refuses unsigned, wrongly signed and old notifications", async () => {
    const number = await signup();
    const accountId = (await login(number)).json.account.account_id;
    const e = subscriptionEvent({ accountId });
    expect((await call("POST", "/webhooks/paddle", { body: e })).status).toBe(401);
    expect((await paddle(e, { secret: "someone-elses-secret" })).status).toBe(401);
    expect((await paddle(e, { ts: nowSec() - 3600 })).status).toBe(401);
  });

  it("gives access until the period ends, plus grace for a late renewal", async () => {
    const { token } = await paidAccount();
    const acct = (await call("GET", "/v1/account", { token })).json;
    expect(acct).toMatchObject({ active: true, plan: { id: "umbra" }, device_limit: 5 });
    expect(Date.parse(acct.access_until) / 1000).toBe(nowSec() + 30 * DAY + GRACE_SECONDS);
    clock += (30 * DAY + GRACE_SECONDS + 60) * 1000;
    expect((await call("GET", "/v1/account", { token })).json.active).toBe(false);
  });

  it("ends access when the subscription is canceled", async () => {
    await server("s1");
    const { token } = await paidAccount();
    expect((await call("GET", "/v1/servers", { token })).status).toBe(200);
    clock += 1000;
    await paddle(subscriptionEvent({ type: "subscription.canceled", status: "canceled" }));
    clock += 1000;
    expect((await call("GET", "/v1/servers", { token })).status).toBe(402);
    expect((await call("GET", "/agent/users", { token: agents.s1 })).json.users).toEqual([]);
  });

  it("ignores retries and events older than what it already applied", async () => {
    const { token, accountId } = await paidAccount();
    // A retry of an event already handled changes nothing
    const upgrade = subscriptionEvent({ type: "subscription.updated", price: "pri_totality_y", occurredAt: nowSec() + 10, eventId: "evt_up" });
    clock += 20_000;
    await paddle(upgrade);
    expect((await call("GET", "/v1/account", { token })).json.plan.id).toBe("totality");
    // An older "canceled" arriving late doesn't undo the newer upgrade
    await paddle(subscriptionEvent({ type: "subscription.canceled", status: "canceled", occurredAt: nowSec() - 15, accountId }));
    expect((await call("GET", "/v1/account", { token })).json.active).toBe(true);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM paddle_events").get()).toEqual({ n: 3 });
    expect((await paddle(upgrade)).status).toBe(200);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM paddle_events").get()).toEqual({ n: 3 });
  });

  it("gives the app what it needs to open the checkout", async () => {
    const { json } = await login(await signup());
    const r = await call("GET", "/v1/checkout?plan=umbra&billing=year", { token: json.device_token });
    expect(r.json).toEqual({
      price_id: "pri_umbra_y",
      custom_data: { account_id: json.account.account_id },
      // In the #fragment: the website's host never sees which account is paying
      url: `https://umbra.example/checkout/#price=pri_umbra_y&account=${json.account.account_id}&plan=umbra&billing=year`,
    });
    expect((await call("GET", "/v1/checkout?plan=gold", { token: json.device_token })).status).toBe(404);
  });
});

describe("server agents", () => {
  it("hands each server its own token once, and replaces it on request", async () => {
    const first = await server("s1");
    expect(first.json.agent_token).toMatch(/^umbs_/);
    expect((await server("s1")).json.agent_token).toBeUndefined(); // updating doesn't hand it out again
    const old = agents.s1!;
    const again = await server("s1", { new_agent_token: true });
    expect(again.json.agent_token).toMatch(/^umbs_/);
    expect((await call("GET", "/agent/users", { token: old })).status).toBe(403);
    expect((await call("GET", "/agent/users", { token: again.json.agent_token })).status).toBe(200);
  });

  it("shows a server only its own group's users", async () => {
    await server("a1", { group_id: "ga" });
    await server("b1", { group_id: "gb" });
    const first = await paidAccount("pri_umbra_m", "sub_1");
    const second = await paidAccount("pri_umbra_m", "sub_2");
    await call("GET", "/v1/servers", { token: first.token }); // joins ga
    await call("GET", "/v1/servers", { token: second.token }); // joins gb
    const a = (await call("GET", "/agent/users", { token: agents.a1 })).json.users;
    const b = (await call("GET", "/agent/users", { token: agents.b1 })).json.users;
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0].email).not.toBe(b[0].email);
  });

  it("lets only Totality onto premium servers", async () => {
    await server("s1");
    await server("p1", { premium: true });
    const umbra = await paidAccount("pri_umbra_m", "sub_1");
    const totality = await paidAccount("pri_totality_y", "sub_2");
    await call("GET", "/v1/servers", { token: umbra.token });
    await call("GET", "/v1/servers", { token: totality.token });
    expect((await call("GET", "/agent/users", { token: agents.s1 })).json.users).toHaveLength(2);
    expect((await call("GET", "/agent/users", { token: agents.p1 })).json.users).toHaveLength(1);
  });

  it("doesn't let a server report usage for another group", async () => {
    await server("a1", { group_id: "ga" });
    await server("b1", { group_id: "gb" });
    const first = await paidAccount("pri_penumbra_m", "sub_1");
    await call("GET", "/v1/servers", { token: first.token }); // joins ga
    const deviceId = (await call("GET", "/v1/account", { token: first.token })).json.devices[0].id;
    const r = await call("POST", "/agent/usage", { token: agents.b1, body: { devices: { [deviceId]: 40 * GB } } });
    expect(r.json).toEqual({ applied: 0 });
    expect((await call("GET", "/v1/account", { token: first.token })).json.data.used_bytes).toBe(0);
  });

  it("empties a retired server", async () => {
    await server("s1");
    await server("s2");
    const { token } = await paidAccount();
    await call("GET", "/v1/servers", { token });
    expect((await call("GET", "/agent/users", { token: agents.s1 })).json.users).toHaveLength(1);
    await call("DELETE", "/internal/servers/s1", { token: ADMIN });
    expect((await call("GET", "/agent/users", { token: agents.s1 })).json.users).toEqual([]);
    expect((await call("GET", "/agent/users", { token: agents.s2 })).json.users).toHaveLength(1);
  });
});

describe("account recovery", () => {
  /** A stand-in for Paddle: one receipt, INV-1001, paid by alice@example.com (customer ctm_1) on sub_1 */
  const fakePaddle = (accountId: string, receipt: { customerId?: string; subscriptionId?: string | null } = {}): PaddleApi => ({
    transactionByInvoice: async (n) =>
      n === "INV-1001" ? { customerId: receipt.customerId ?? "ctm_1", subscriptionId: receipt.subscriptionId === undefined ? "sub_1" : receipt.subscriptionId, accountId } : null,
    customerEmail: async (id) => (id === "ctm_1" ? "Alice@Example.com" : id === "ctm_mallory" ? "mallory@example.com" : null),
    portalUrl: async () => null,
    changePrice: async () => undefined,
    nextBilledAt: async () => null,
    postponeBilling: async () => undefined,
  });

  it("swaps a lost number for a new one with the receipt's invoice number and email", async () => {
    const { number, token, accountId } = await paidAccount();
    app = createApp({ store, config, now: () => clock, clientIp: () => ip, paddle: fakePaddle(accountId) });
    const r = await call("POST", "/v1/recover", { body: { email: " alice@example.COM ", invoice_number: "INV-1001" } });
    expect(r.status).toBe(200);
    expect(r.json.account_number).toMatch(/^\d{4} \d{4} \d{4} \d{4}$/);
    expect((await login(number)).status).toBe(401); // the lost one is dead
    expect((await login(r.json.account_number)).status).toBe(201);
    expect((await call("GET", "/v1/account", { token })).status).toBe(200); // devices stay signed in
  });

  it("gives the same answer for every mismatch", async () => {
    const { accountId } = await paidAccount();
    app = createApp({ store, config, now: () => clock, clientIp: () => ip, paddle: fakePaddle(accountId) });
    const wrongEmail = await call("POST", "/v1/recover", { body: { email: "bob@example.com", invoice_number: "INV-1001" } });
    const wrongInvoice = await call("POST", "/v1/recover", { body: { email: "alice@example.com", invoice_number: "INV-9999" } });
    expect(wrongEmail.status).toBe(404);
    expect(wrongInvoice.status).toBe(404);
    expect(wrongEmail.json).toEqual(wrongInvoice.json);
    expect((await call("POST", "/v1/recover", { body: { email: "nope", invoice_number: "INV-1001" } })).status).toBe(400);
  });

  it("only takes a receipt from the customer who pays for the account", async () => {
    // Mallory knows Alice's account id and paid for something with it in the checkout's
    // custom data: her own receipt and her own email, but it isn't her account
    const { number, accountId } = await paidAccount();
    app = createApp({ store, config, now: () => clock, clientIp: () => ip, paddle: fakePaddle(accountId, { customerId: "ctm_mallory", subscriptionId: null }) });
    const r = await call("POST", "/v1/recover", { body: { email: "mallory@example.com", invoice_number: "INV-1001" } });
    expect(r.status).toBe(404);
    expect((await login(number)).status).toBe(201); // Alice's number still works
  });

  it("tells the owners, and limits tries per email and per invoice (invoice numbers run in sequence)", async () => {
    const sent: string[] = [];
    const { accountId } = await paidAccount();
    app = createApp({ store, config, now: () => clock, clientIp: () => ip, paddle: fakePaddle(accountId), notify: async (m) => void sent.push(m) });
    // Walking through invoice numbers for one known email, from ever new addresses
    for (let i = 0; i < 5; i++) {
      ip = `198.51.100.${i + 1}`;
      expect((await call("POST", "/v1/recover", { body: { email: "alice@example.com", invoice_number: `INV-20${i}` } })).status).toBe(404);
    }
    ip = "198.51.100.99";
    expect((await call("POST", "/v1/recover", { body: { email: "ALICE@example.com", invoice_number: "INV-1001" } })).status).toBe(429);
    // …and through emails for one invoice
    for (let i = 0; i < 5; i++) {
      ip = `198.51.100.${i + 101}`;
      expect((await call("POST", "/v1/recover", { body: { email: `guess${i}@example.com`, invoice_number: "INV-1001" } })).status).toBe(404);
    }
    ip = "198.51.100.200";
    expect((await call("POST", "/v1/recover", { body: { email: "other@example.com", invoice_number: "inv-1001" } })).status).toBe(429);
    expect(sent).toEqual([]);
    clock += 86400_000;
    expect((await call("POST", "/v1/recover", { body: { email: "alice@example.com", invoice_number: "INV-1001" } })).status).toBe(200);
    expect(sent).toEqual([`🔑 Account ${accountId} got a new account number through recovery (invoice number + email)`]);
  });

  it("is limited per address, and off without a Paddle API key", async () => {
    expect((await call("POST", "/v1/recover", { body: { email: "a@b.c", invoice_number: "X" } })).status).toBe(503);
    app = createApp({ store, config, now: () => clock, clientIp: () => ip, paddle: fakePaddle("acc_x") });
    for (let i = 0; i < 5; i++) expect((await call("POST", "/v1/recover", { body: { email: "a@b.c", invoice_number: "X" } })).status).toBe(404);
    expect((await call("POST", "/v1/recover", { body: { email: "a@b.c", invoice_number: "X" } })).status).toBe(429);
  });

  it("asks Paddle's API the right questions", async () => {
    const asked: string[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      asked.push(`${u} ${(init?.headers as Record<string, string>).Authorization}`);
      if (u.includes("/transactions?")) {
        return Response.json({ data: [{ invoice_number: "325-1", customer_id: "ctm_abc12345", subscription_id: "sub_9", custom_data: { account_id: "acc_1" } }] });
      }
      if (u.endsWith("/customers/ctm_abc12345")) return Response.json({ data: { email: "a@b.c" } });
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const api = paddleApi("pdl_key", true, fakeFetch);
    expect(await api.transactionByInvoice("325-1")).toEqual({ customerId: "ctm_abc12345", subscriptionId: "sub_9", accountId: "acc_1" });
    expect(await api.transactionByInvoice("325-2")).toBeNull(); // Paddle answered with a different invoice
    expect(await api.customerEmail("ctm_abc12345")).toBe("a@b.c");
    expect(await api.customerEmail("../admin")).toBeNull(); // never sent
    expect(asked[0]).toBe("https://sandbox-api.paddle.com/transactions?invoice_number=325-1&per_page=1 Bearer pdl_key");
    expect(asked).toHaveLength(3);
  });
});

describe("housekeeping", () => {
  it("forgets old webhook ids, exposures and data use, and keeps recent ones", async () => {
    await server("s1");
    const { token, accountId } = await paidAccount(); // a webhook today
    await call("GET", "/v1/servers", { token }); // an exposure this month
    store.db.prepare("INSERT INTO paddle_events (id, received_day) VALUES ('evt_old', '2026-09-01')").run();
    store.db.prepare("INSERT INTO usage (account_id, month, bytes) VALUES (?, '2026-06', 5)").run(accountId);
    store.db.prepare("INSERT INTO usage (account_id, month, bytes) VALUES (?, '2026-11', 7)").run(accountId);
    store.db.prepare("UPDATE exposures SET first_month = '2026-07'").run();
    expect(pruneOld(store, clock)).toEqual({ events: 1, exposures: 1, usage: 1, fleet: 0 });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM paddle_events").get()).toEqual({ n: 1 });
    expect(store.usage(accountId, "2026-11")).toBe(7);
  });
});

describe("onboarding servers", () => {
  const links = [
    "vless://11111111-2222-3333-4444-555555555555@203.0.113.50:443?type=tcp&security=reality#Onboarding%20%C2%B7%20Stealth",
    "hysteria2://abcdef0123456789@203.0.113.50:443/?obfs=salamander#Onboarding%20%C2%B7%20Turbo",
  ];

  it("are kept apart from the customers' servers", async () => {
    const put = await call("PUT", "/internal/onboarding/ob1", { token: ADMIN, body: { name: "Onboarding 1", host: "203.0.113.50", links } });
    expect(put.status).toBe(200);
    expect((await call("GET", "/internal/onboarding", { token: ADMIN })).json.servers).toEqual([
      { id: "ob1", name: "Onboarding 1", host: "203.0.113.50", links },
    ]);
    // a paying account never gets an onboarding server
    const { token } = await paidAccount();
    expect((await call("GET", "/v1/servers", { token })).json).toEqual({ error: "no_servers" });
    expect((await call("DELETE", "/internal/onboarding/ob1", { token: ADMIN })).status).toBe(204);
    expect((await call("GET", "/internal/onboarding", { token: ADMIN })).json.servers).toEqual([]);
  });

  it("only take real share links, from the admin", async () => {
    const bad = (body: unknown) => call("PUT", "/internal/onboarding/ob1", { token: ADMIN, body });
    expect((await bad({ name: "x", host: "h", links: [] })).status).toBe(400);
    expect((await bad({ name: "x", host: "h", links: ["https://evil.example"] })).status).toBe(400);
    expect((await bad({ name: "x", host: "h", links: ["vless://a b c d e f g h i j"] })).status).toBe(400);
    expect((await call("PUT", "/internal/onboarding/ob1", { body: { name: "x", host: "h", links } })).status).toBe(403);
    expect((await call("GET", "/internal/onboarding")).status).toBe(403);
  });

  it("count as shared addresses for rate limits", async () => {
    await call("PUT", "/internal/onboarding/ob1", { token: ADMIN, body: { name: "Onboarding 1", host: "203.0.113.50", links } });
    ip = "203.0.113.50";
    for (let i = 0; i < 8; i++) expect((await call("POST", "/v1/accounts")).status).toBe(201);
  });
});

describe("fleet monitoring", () => {
  it("shows when each server's agent last checked in", async () => {
    await server("s1");
    await server("s2");
    await call("GET", "/agent/users", { token: agents.s1 });
    clock += 30_000;
    const list = (await call("GET", "/internal/servers", { token: ADMIN })).json.servers;
    expect(list).toEqual([
      expect.objectContaining({ id: "s1", joined: true, last_seen_seconds_ago: 30, quiet: false }),
      expect.objectContaining({ id: "s2", joined: true, last_seen_seconds_ago: null, quiet: true }),
    ]);
    expect((await call("GET", "/internal/servers", { token: agents.s1 })).status).toBe(403);
  });

  it("alerts once when a server goes quiet, and once when it's back", async () => {
    await server("s1");
    await server("s2"); // registered, never checked in: no alarm
    await call("GET", "/agent/users", { token: agents.s1 });
    const sent: string[] = [];
    const notify = async (m: string) => void sent.push(m);
    const check = () => checkFleet(store, Math.floor(clock / 1000), notify);
    clock += 9 * 60_000;
    expect(await check()).toBe(0);
    clock += 2 * 60_000; // 11 minutes quiet
    expect(await check()).toBe(1);
    expect(await check()).toBe(0); // not again
    expect(sent[0]).toContain("Tokyo s1");
    await call("GET", "/agent/users", { token: agents.s1 }); // back
    expect(await check()).toBe(1);
    expect(sent[1]).toContain("checking in again");
  });

  it("posts alerts to Discord without letting anyone be pinged", async () => {
    let body: unknown;
    const fakeFetch = (async (_u: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    await discordNotifier("https://discord.com/api/webhooks/1/abc", fakeFetch)("hello @everyone");
    expect(body).toEqual({ content: "hello @everyone", allowed_mentions: { parse: [] } });
  });
});

describe("data limits", () => {
  it("cuts off at the plan's monthly data and comes back next month", async () => {
    await server("s1");
    const { token } = await paidAccount("pri_penumbra_m");
    const deviceId = (await call("GET", "/v1/account", { token })).json.devices[0].id;
    const report = (bytes: number) => call("POST", "/agent/usage", { token: agents.s1, body: { devices: { [deviceId]: bytes } } });
    expect((await call("GET", "/v1/servers", { token })).status).toBe(200); // joins the group, as before connecting

    expect((await report(20 * GB)).json).toEqual({ applied: 1 });
    expect((await call("GET", "/v1/servers", { token })).status).toBe(200);
    await report(11 * GB); // 31 GB of 30
    const acct = (await call("GET", "/v1/account", { token })).json;
    expect(acct.data).toMatchObject({ used_bytes: 31 * GB, limit_bytes: 30 * GB, limit_reached: true, resets_on: "2026-12-01" });
    expect((await call("GET", "/v1/servers", { token })).status).toBe(403);
    expect((await call("GET", "/agent/users", { token: agents.s1 })).json.users).toEqual([]);

    clock = Date.parse("2026-12-01T00:00:01Z");
    expect((await call("GET", "/v1/servers", { token })).status).toBe(200);
  });

  it("rejects bad usage reports", async () => {
    await server("s1");
    expect((await call("POST", "/agent/usage", { token: agents.s1, body: { devices: { dev_x: -5 } } })).status).toBe(400);
    expect((await call("POST", "/agent/usage", { token: agents.s1, body: { devices: [] } })).status).toBe(400);
  });
});

describe("protection", () => {
  it("keeps server and admin endpoints apart", async () => {
    await server("s1");
    expect((await call("GET", "/agent/users")).status).toBe(403);
    expect((await call("GET", "/agent/users", { token: "umbs_nope" })).status).toBe(403);
    expect((await call("GET", "/agent/users", { token: ADMIN })).status).toBe(403); // admin isn't a server
    expect((await call("PUT", "/internal/servers/s9", { token: agents.s1, body: {} })).status).toBe(403); // a server isn't admin
    expect((await call("DELETE", "/internal/servers/s1", { token: agents.s1 })).status).toBe(403);
    const device = await login(await signup());
    expect((await call("GET", "/agent/users", { token: device.json.device_token })).status).toBe(403);
    expect((await call("PUT", "/internal/servers/s9", { token: device.json.device_token, body: {} })).status).toBe(403);
  });

  it("limits sign-ups per address", async () => {
    for (let i = 0; i < 5; i++) expect((await call("POST", "/v1/accounts")).status).toBe(201);
    expect((await call("POST", "/v1/accounts")).status).toBe(429);
    ip = "203.0.113.2";
    expect((await call("POST", "/v1/accounts")).status).toBe(201);
    ip = "203.0.113.1";
    clock += 3600_000;
    expect((await call("POST", "/v1/accounts")).status).toBe(201);
  });

  it("slows down guessing, without punishing the right number", async () => {
    const number = await signup();
    for (let i = 0; i < 20; i++) expect((await login("1111 2222 3333 4444")).status).toBe(401);
    expect((await login("1111 2222 3333 4444")).status).toBe(429);
    expect((await login(number)).status).toBe(429); // the address is cooling down
    ip = "203.0.113.9";
    expect((await login(number)).status).toBe(201);
  });

  it("trusts only the address our own proxy added", () => {
    expect(forwardedFor("198.51.100.9")).toBe("198.51.100.9");
    expect(forwardedFor("6.6.6.6, 198.51.100.9")).toBe("198.51.100.9"); // the client made up the first one
    expect(forwardedFor(undefined)).toBe("unknown");
    expect(forwardedFor(" , ")).toBe("unknown");
  });

  it("doesn't let one customer lock out everyone behind an Umbra server", async () => {
    await server("s1"); // host 198.51.100.7
    ip = "198.51.100.7";
    for (let i = 0; i < 8; i++) expect((await call("POST", "/v1/accounts")).status).toBe(201);
    for (let i = 0; i < 25; i++) expect((await login("1111 2222 3333 4444")).status).toBe(401);
    expect((await login(await signup())).status).toBe(201); // still let in: only the overall limits apply here
  });

  it("answers unknown paths and oversized bodies plainly", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    const big = "x".repeat(70 * 1024);
    expect((await call("POST", "/v1/login", { body: { account_number: big } })).status).toBe(413);
  });
});
