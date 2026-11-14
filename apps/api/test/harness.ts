/** A test API with its own clock, database and alert inbox, plus helpers to drive it */
import { createHmac } from "node:crypto";
import { expect } from "vitest";
import { createApp } from "../src/app.ts";
import { parsePasses, parsePrices, type Config } from "../src/config.ts";
import type { PaddleApi } from "../src/paddle-api.ts";
import type { NewServer, Provider } from "../src/providers.ts";
import { Rotator, type RotationSettings } from "../src/rotation.ts";
import { Store } from "../src/store.ts";

export const ADMIN = "admin-token-".padEnd(40, "x");
export const PADDLE_SECRET = "pdl_ntfset_test_secret_value";
export const DAY = 24 * 3600;

export const testConfig: Config = {
  host: "127.0.0.1",
  port: 0,
  dbPath: ":memory:",
  pepper: "pepper-".padEnd(40, "p"),
  adminToken: ADMIN,
  paddleWebhookSecret: PADDLE_SECRET,
  prices: parsePrices(
    JSON.stringify({ pri_umbra_m: "umbra:month", pri_umbra_y: "umbra:year", pri_penumbra_m: "penumbra:month", pri_totality_y: "totality:year" }),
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

/** A provider that remembers what it was asked, and fails when told to */
export class FakeProvider implements Provider {
  readonly name: string;
  created: (NewServer & { id: string })[] = [];
  destroyed: string[] = [];
  failCreate = 0;
  failDestroy = 0;
  private n = 0;

  constructor(name = "hetzner") {
    this.name = name;
  }

  async create(s: NewServer): Promise<string> {
    if (this.failCreate > 0) {
      this.failCreate--;
      throw new Error("quota exceeded");
    }
    const id = `vm-${++this.n}`;
    this.created.push({ ...s, id });
    return id;
  }

  async destroy(id: string): Promise<void> {
    if (this.failDestroy > 0) {
      this.failDestroy--;
      throw new Error("server is locked");
    }
    this.destroyed.push(id);
  }
}

/** What `umbra fleet info` sends */
export const serverInfo = (host: string, extra: Record<string, unknown> = {}) => ({
  name: "Tokyo",
  host,
  port: 443,
  reality_sni: "www.microsoft.com",
  reality_pbk: "pubKeyAbc123",
  reality_sid: "a1b2c3d4",
  xhttp_path: "/x9y8",
  hy2_obfs: "obfsSecret",
  hy2_pin: "AB:CD:EF",
  hop_ports: null,
  ...extra,
});

export function harness(o: { config?: Partial<Config>; providers?: Provider[]; settings?: Partial<RotationSettings>; paddle?: PaddleApi } = {}) {
  const config = { ...testConfig, ...o.config };
  const h = {
    clock: Date.parse("2026-11-13T12:00:00Z"),
    ip: "203.0.113.1",
    store: new Store(":memory:"),
    /** Alerts sent (Discord, in production) */
    sent: [] as string[],
    /** Agent tokens by server id */
    agents: {} as Record<string, string>,
  };
  const now = () => h.clock;
  const notify = async (m: string) => void h.sent.push(m);
  const providers = new Map((o.providers ?? []).map((p) => [p.name, p]));
  const rotator = providers.size
    ? new Rotator(
        h.store,
        providers,
        {
          publicUrl: config.publicUrl!,
          installerUrl: config.installerUrl,
          sshPublicKey: config.sshPublicKey,
          rotateHours: config.rotateHours,
          onBlock: config.rotateOnBlock,
          drainMinutes: config.drainMinutes,
          ...o.settings,
        },
        notify,
        now,
      )
    : null;
  const app = createApp({ store: h.store, config, now, clientIp: () => h.ip, notify, rotator, ...(o.paddle ? { paddle: o.paddle } : {}) });

  const nowSec = () => Math.floor(h.clock / 1000);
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

  let eventN = 0;
  /** A signed subscription.* notification, the way Paddle sends them */
  async function pay(accountId: string, subscriptionId: string, price = "pri_umbra_m", type = "subscription.created", status = "active") {
    const raw = JSON.stringify({
      event_id: `evt_${++eventN}`,
      event_type: type,
      occurred_at: iso(nowSec()),
      data: {
        id: subscriptionId,
        status,
        customer_id: "ctm_1",
        custom_data: { account_id: accountId },
        items: [{ price: { id: price } }],
        current_billing_period: { starts_at: iso(nowSec()), ends_at: iso(nowSec() + 30 * DAY) },
      },
    });
    const ts = nowSec();
    const h1 = createHmac("sha256", PADDLE_SECRET).update(`${ts}:${raw}`).digest("hex");
    const r = await call("POST", "/webhooks/paddle", { body: raw, headers: { "paddle-signature": `ts=${ts};h1=${h1}` } });
    expect(r.status).toBe(200);
  }

  /** A trip pass bought: Paddle's transaction.completed for a one-off price */
  async function buyPass(accountId: string, price = "pri_pass_7", transactionId = `txn_${++eventN}`) {
    const raw = JSON.stringify({
      event_id: `evt_${++eventN}`,
      event_type: "transaction.completed",
      occurred_at: iso(nowSec()),
      data: {
        id: transactionId,
        status: "completed",
        customer_id: "ctm_1",
        subscription_id: null,
        custom_data: { account_id: accountId },
        items: [{ price: { id: price }, quantity: 1 }],
      },
    });
    const ts = nowSec();
    const h1 = createHmac("sha256", PADDLE_SECRET).update(`${ts}:${raw}`).digest("hex");
    const r = await call("POST", "/webhooks/paddle", { body: raw, headers: { "paddle-signature": `ts=${ts};h1=${h1}` } });
    expect(r.status).toBe(200);
  }

  let subN = 0;
  /** Signs up, signs in and pays; returns the device token and account id */
  async function customer(price = "pri_umbra_m") {
    const number = (await call("POST", "/v1/accounts")).json.account_number;
    const l = await call("POST", "/v1/login", { body: { account_number: number, device_name: "Phone", platform: "android" } });
    expect(l.status).toBe(201);
    const accountId = l.json.account.account_id as string;
    await pay(accountId, `sub_${++subN}`, price);
    return { token: l.json.device_token as string, accountId, number: number as string };
  }

  /** Registers a server the manual way (admin PUT) */
  async function server(id: string, extra: Record<string, unknown> = {}) {
    const r = await call("PUT", `/internal/servers/${id}`, { token: ADMIN, body: { group_id: "g1", ...serverInfo("198.51.100.7"), name: `Tokyo ${id}`, ...extra } });
    expect(r.status).toBe(200);
    if (r.json.agent_token) h.agents[id] = r.json.agent_token;
    return r;
  }

  /** The ids of the servers a device is handed */
  async function listed(token: string): Promise<string[]> {
    const r = await call("GET", "/v1/servers", { token });
    return r.status === 200 ? r.json.servers.map((s: { id: string }) => s.id) : [];
  }

  /** The device ids a server's agent is told to let in */
  async function users(serverId: string): Promise<string[]> {
    const r = await call("GET", "/agent/users", { token: h.agents[serverId] });
    expect(r.status).toBe(200);
    return r.json.users.map((u: { email: string }) => u.email);
  }

  return Object.assign(h, { app, rotator, config, nowSec, call, pay, buyPass, customer, server, listed, users });
}
