/**
 * The account API.
 *
 *   POST   /v1/accounts          new account; returns its number (shown once)
 *   POST   /v1/login             account number → a token for this device
 *   GET    /v1/account           plan, access, devices, data used this month
 *   GET    /v1/servers           this device's server links (only the account's own group)
 *   DELETE /v1/devices/:id       sign a device out (also this one)
 *   POST   /v1/account/number    swap the account number for a new one (if it leaked)
 *   GET    /v1/checkout          the Paddle price and custom data for a plan
 *   POST   /v1/recover           lost the number: invoice number + email from the receipt → a new one
 *   POST   /webhooks/paddle      subscription changes from Paddle (signed)
 *
 *   Servers (Bearer agent token, one per server, only for that server's group):
 *   GET    /agent/users                 who may connect to this server right now
 *   POST   /agent/usage                 bytes used per device since the last report
 *
 *   Admin (Bearer UMBRA_ADMIN_TOKEN, which never goes on a server):
 *   PUT    /internal/servers/:id        add or change a server; hands out its agent token once
 *   DELETE /internal/servers/:id        take a server out of the lists
 *   PUT    /internal/onboarding/:id     add or change an onboarding server (its links go into the app)
 *   DELETE /internal/onboarding/:id     retire one
 *   GET    /internal/onboarding         the active ones, for app builds and the signed backup lists
 *   GET    /internal/servers            every server and when its agent last checked in
 *
 * Nothing here logs requests. Rate limits keep addresses in memory only.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Config } from "./config.ts";
import { shareLinks } from "./links.ts";
import { parsePaddleEvent, subscriptionChange, verifyPaddleSignature } from "./paddle.ts";
import { paddleApi, type PaddleApi } from "./paddle-api.ts";
import { PLANS, UNPAID_DEVICES, type Plan } from "./plans.ts";
import { QUIET_SECONDS } from "./monitor.ts";
import { RateLimiter } from "./ratelimit.ts";
import {
  formatAccountNumber,
  hashAccountNumber,
  hashToken,
  newAccountNumber,
  newAgentToken,
  newDeviceToken,
  newId,
  newPassword,
  newUuid,
  normalizeAccountNumber,
  safeEqual,
} from "./secrets.ts";
import type { Account, Device, Server, Store } from "./store.ts";

export interface AppDeps {
  store: Store;
  config: Config;
  /** Milliseconds since the epoch (tests pass their own clock) */
  now?: () => number;
  /** The caller's address, for rate limiting only */
  clientIp?: (c: Context) => string;
  /** Paddle's API, for account recovery (tests pass a fake; null switches recovery off) */
  paddle?: PaddleApi | null;
}

/**
 * The client's address from X-Forwarded-For, behind a reverse proxy we run. The last entry is
 * the one our proxy added; anything before it came from the client and could be made up.
 */
export function forwardedFor(header: string | undefined): string {
  const parts = (header ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? "unknown";
}

/** How often the app should fetch its server list again */
export const REFRESH_SECONDS = 30 * 60;

const PLATFORMS = new Set(["android", "ios", "macos", "windows", "linux", "box", "other"]);

type Json = Record<string, unknown>;

export function createApp({ store, config, now = Date.now, clientIp, paddle }: AppDeps): Hono {
  const app = new Hono();
  const paddleClient =
    paddle !== undefined ? paddle : config.paddleApiKey ? paddleApi(config.paddleApiKey, config.paddleSandbox) : null;
  const nowSec = () => Math.floor(now() / 1000);
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const month = () => new Date(now()).toISOString().slice(0, 7);
  const nextMonthStart = () => {
    const d = new Date(now());
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  };

  const ipOf = clientIp ?? ((c: Context) => (config.trustProxy ? forwardedFor(c.req.header("x-forwarded-for")) : "unknown"));
  // Customers reach the API through Umbra's own servers too, many behind one address: per-address
  // limits would let one person lock out everyone there, so those addresses only get the overall ones
  const shared = (ip: string) => ip !== "unknown" && store.isFleetAddress(ip);

  // Signing up: a few per address per hour, and a ceiling for everyone together
  const signupPerIp = new RateLimiter(5, 3600_000, now);
  const signupAll = new RateLimiter(60, 60_000, now);
  // Wrong account numbers: guessing a 16-digit number is hopeless, and this keeps it that way
  const failPerIp = new RateLimiter(20, 600_000, now);
  const failAll = new RateLimiter(100, 60_000, now);
  // Recovery asks Paddle on every try: a few per address per hour
  const recoverPerIp = new RateLimiter(5, 3600_000, now);
  const recoverAll = new RateLimiter(30, 60_000, now);

  const isActive = (a: Account) => a.accessUntil !== null && a.accessUntil > nowSec();
  const planOf = (a: Account): Plan | null => (a.plan && isActive(a) ? PLANS[a.plan] : null);
  const deviceLimit = (a: Account) => planOf(a)?.devices ?? UNPAID_DEVICES;
  const overDataLimit = (a: Account, used: number) => {
    const p = planOf(a);
    return p?.monthlyBytes != null && used >= p.monthlyBytes;
  };

  const deviceJson = (d: Device, current?: string) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    created_day: d.createdDay,
    ...(current !== undefined ? { this_device: d.id === current } : {}),
  });

  function summary(a: Account, currentDevice?: string): Json {
    const plan = planOf(a);
    const used = store.usage(a.id, month());
    return {
      account_id: a.id,
      plan: plan ? { id: plan.id, name: plan.name } : null,
      active: isActive(a),
      access_until: a.accessUntil ? new Date(a.accessUntil * 1000).toISOString() : null,
      device_limit: deviceLimit(a),
      devices: store.devicesOf(a.id).map((d) => deviceJson(d, currentDevice)),
      data: {
        month: month(),
        used_bytes: used,
        limit_bytes: plan?.monthlyBytes ?? null,
        limit_reached: overDataLimit(a, used),
        resets_on: nextMonthStart(),
      },
    };
  }

  async function readJson(c: Context): Promise<Json | null> {
    try {
      const v: unknown = await c.req.json();
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
    } catch {
      return null;
    }
  }

  /** The signed-in device and its account, or null */
  function auth(c: Context): { device: Device; account: Account } | null {
    const h = c.req.header("authorization") ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    if (!token.startsWith("umb_") || token.length > 100) return null;
    const device = store.deviceByTokenHash(hashToken(token));
    const account = device && store.accountById(device.accountId);
    return device && account ? { device, account } : null;
  }

  const bearer = (c: Context) => {
    const h = c.req.header("authorization") ?? "";
    return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  };
  const isAdmin = (c: Context) => safeEqual(bearer(c), config.adminToken);
  /** The server an agent token belongs to */
  const agentServer = (c: Context): Server | null => {
    const token = bearer(c);
    return token.startsWith("umbs_") && token.length < 100 ? store.serverByAgentToken(hashToken(token)) : null;
  };

  app.use("*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "too_large" }, 413) }));
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.onError((err, c) => {
    console.error("internal error:", err instanceof Error ? err.message : err);
    return c.json({ error: "internal" }, 500);
  });
  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.get("/health", (c) => c.json({ ok: true }));

  /* accounts --------------------------------------------------------------- */

  app.post("/v1/accounts", (c) => {
    const ip = ipOf(c);
    if (!signupAll.available("all") || (!shared(ip) && !signupPerIp.take(ip)) || !signupAll.take("all")) {
      return c.json({ error: "slow_down" }, 429);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const number = newAccountNumber();
      const hash = hashAccountNumber(config.pepper, number);
      if (store.accountByNumberHash(hash)) continue;
      store.createAccount(newId("acc"), hash, day());
      return c.json({ account_number: formatAccountNumber(number) }, 201);
    }
    throw new Error("couldn't find a free account number");
  });

  app.post("/v1/login", async (c) => {
    const body = await readJson(c);
    const number = normalizeAccountNumber(body?.account_number);
    if (!number) return c.json({ error: "invalid_account_number" }, 400);
    const ip = ipOf(c);
    const viaFleet = shared(ip);
    if ((!viaFleet && !failPerIp.available(ip)) || !failAll.available("all")) return c.json({ error: "slow_down" }, 429);

    const account = store.accountByNumberHash(hashAccountNumber(config.pepper, number));
    if (!account) {
      if (!viaFleet) failPerIp.take(ip);
      failAll.take("all");
      return c.json({ error: "wrong_account_number" }, 401);
    }

    const name = typeof body?.device_name === "string" && body.device_name.trim() ? body.device_name.trim().slice(0, 40) : "Device";
    const platform = typeof body?.platform === "string" && PLATFORMS.has(body.platform) ? body.platform : "other";
    const replace = typeof body?.replace_device_id === "string" ? body.replace_device_id : null;

    const out = store.tx(() => {
      if (replace) store.deleteDevice(replace, account.id);
      const devices = store.devicesOf(account.id);
      const limit = deviceLimit(account);
      if (devices.length >= limit) return { full: true as const, devices, limit };
      const token = newDeviceToken();
      const device: Device = {
        id: newId("dev"),
        accountId: account.id,
        name,
        platform,
        uuid: newUuid(),
        hy2Password: newPassword(),
        createdDay: day(),
      };
      store.createDevice(device, hashToken(token));
      return { full: false as const, token, device };
    });

    if (out.full) {
      return c.json({ error: "device_limit", limit: out.limit, devices: out.devices.map((d) => deviceJson(d)) }, 409);
    }
    return c.json({ device_token: out.token, device: deviceJson(out.device), account: summary(account, out.device.id) }, 201);
  });

  app.get("/v1/account", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    return c.json(summary(me.account, me.device.id));
  });

  app.delete("/v1/devices/:id", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    return store.deleteDevice(c.req.param("id"), me.account.id) ? c.body(null, 204) : c.json({ error: "not_found" }, 404);
  });

  app.post("/v1/account/number", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    for (let attempt = 0; attempt < 5; attempt++) {
      const number = newAccountNumber();
      const hash = hashAccountNumber(config.pepper, number);
      if (store.accountByNumberHash(hash)) continue;
      store.setNumberHash(me.account.id, hash);
      return c.json({ account_number: formatAccountNumber(number) });
    }
    throw new Error("couldn't find a free account number");
  });

  // Lost account number: the invoice number from a Paddle receipt plus the email it was paid
  // with (both checked against Paddle's records; we never store the email) gets a new number.
  // The old one stops working; devices stay signed in.
  app.post("/v1/recover", async (c) => {
    if (!paddleClient) return c.json({ error: "not_available" }, 503);
    const body = await readJson(c);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const invoice = typeof body?.invoice_number === "string" ? body.invoice_number.trim() : "";
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email) || !/^[A-Za-z0-9-]{1,64}$/.test(invoice)) {
      return c.json({ error: "bad_request" }, 400);
    }
    const ip = ipOf(c);
    if (!recoverAll.available("all") || (!shared(ip) && !recoverPerIp.take(ip)) || !recoverAll.take("all")) {
      return c.json({ error: "slow_down" }, 429);
    }
    const receipt = await paddleClient.transactionByInvoice(invoice);
    const paidWith = receipt?.customerId ? await paddleClient.customerEmail(receipt.customerId) : null;
    const account = receipt
      ? ((receipt.subscriptionId && store.accountBySubscription(receipt.subscriptionId)) ||
        (receipt.accountId && store.accountById(receipt.accountId)) ||
        null)
      : null;
    // One answer for every kind of mismatch, so the endpoint can't confirm emails or invoices
    if (!account || !paidWith || !safeEqual(hashToken(paidWith.trim().toLowerCase()), hashToken(email))) {
      return c.json({ error: "no_match" }, 404);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const number = newAccountNumber();
      const hash = hashAccountNumber(config.pepper, number);
      if (store.accountByNumberHash(hash)) continue;
      store.setNumberHash(account.id, hash);
      return c.json({ account_number: formatAccountNumber(number) });
    }
    throw new Error("couldn't find a free account number");
  });

  /* servers ----------------------------------------------------------------- */

  app.get("/v1/servers", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    const plan = planOf(me.account);
    if (!plan) return c.json({ error: "payment_required" }, 402);
    if (overDataLimit(me.account, store.usage(me.account.id, month()))) {
      return c.json({ error: "data_limit_reached", resets_on: nextMonthStart() }, 403);
    }

    // Each account sees only its own small group, so one account can never learn the fleet
    let groupId = me.account.groupId;
    if (!groupId) {
      groupId = store.leastLoadedGroup();
      if (!groupId) return c.json({ error: "no_servers" }, 503);
      store.setGroup(me.account.id, groupId);
    }
    const servers: Server[] = store.activeServers(groupId, plan.premium);
    if (!servers.length) return c.json({ error: "no_servers" }, 503);
    store.recordExposures(
      me.account.id,
      servers.map((s) => s.id),
      month(),
    );
    return c.json({
      refresh_after: REFRESH_SECONDS,
      servers: servers.map((s) => ({ id: s.id, name: s.name, premium: s.premium, links: shareLinks(s, me.device) })),
    });
  });

  /* billing ----------------------------------------------------------------- */

  app.get("/v1/checkout", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    const plan = c.req.query("plan");
    const billing = c.req.query("billing") ?? "month";
    for (const [priceId, p] of config.prices) {
      if (p.plan === plan && p.billing === billing) {
        // The website's checkout page opens Paddle with these; the app just opens the url
        const url = new URL(config.checkoutUrl);
        for (const [k, v] of Object.entries({ price: priceId, account: me.account.id, plan: p.plan, billing: p.billing })) {
          url.searchParams.set(k, v);
        }
        return c.json({ price_id: priceId, custom_data: { account_id: me.account.id }, url: url.toString() });
      }
    }
    return c.json({ error: "unknown_plan" }, 404);
  });

  app.post("/webhooks/paddle", async (c) => {
    const raw = await c.req.text();
    if (!verifyPaddleSignature(config.paddleWebhookSecret, c.req.header("paddle-signature"), raw, nowSec())) {
      return c.json({ error: "bad_signature" }, 401);
    }
    const event = parsePaddleEvent(raw);
    if (!event) return c.json({ error: "bad_request" }, 400);

    store.tx(() => {
      if (!store.markPaddleEvent(event.eventId, day())) return; // a retry of one we've handled
      const change = subscriptionChange(event, config.prices);
      if (!change) return;
      const account =
        store.accountBySubscription(change.subscriptionId) ?? (change.accountId ? store.accountById(change.accountId) : null);
      if (!account) {
        console.warn(`Paddle ${event.eventType}: no account for this subscription`);
        return;
      }
      store.applySubscription(account.id, change);
    });
    return c.json({ ok: true });
  });

  /* servers (agents) ------------------------------------------------------- */

  app.get("/agent/users", (c) => {
    const server = agentServer(c);
    if (!server) return c.json({ error: "forbidden" }, 403);
    store.touchServer(server.id, nowSec());
    // A retired server drops everyone; a premium one only takes plans with premium routes
    if (!server.active) return c.json({ users: [] });
    const used = new Map<string, number>();
    const users = store
      .groupDevices(server.groupId)
      .filter(({ device, plan, accessUntil }) => {
        if (!plan || accessUntil === null || accessUntil <= nowSec()) return false;
        if (server.premium && !PLANS[plan].premium) return false;
        if (!used.has(device.accountId)) used.set(device.accountId, store.usage(device.accountId, month()));
        const limit = PLANS[plan].monthlyBytes;
        return limit === null || used.get(device.accountId)! < limit;
      })
      // "email" is what Xray calls a user's tag; per-user traffic stats come back under it
      .map(({ device }) => ({ email: device.id, uuid: device.uuid, hy2_password: device.hy2Password }));
    return c.json({ users });
  });

  app.post("/agent/usage", async (c) => {
    const server = agentServer(c);
    if (!server) return c.json({ error: "forbidden" }, 403);
    const body = await readJson(c);
    const devices = body?.devices;
    if (!devices || typeof devices !== "object" || Array.isArray(devices)) return c.json({ error: "bad_request" }, 400);
    const byDevice = new Map<string, number>();
    for (const [id, bytes] of Object.entries(devices as Json)) {
      if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return c.json({ error: "bad_request" }, 400);
      if (bytes > 0) byDevice.set(id, bytes);
    }
    const m = typeof body?.month === "string" && /^\d{4}-\d{2}$/.test(body.month) ? body.month : month();
    const applied = store.tx(() => store.addUsage(m, byDevice, server.groupId));
    return c.json({ applied });
  });

  /* admin ------------------------------------------------------------------- */

  app.use("/internal/*", async (c, next) => {
    if (!isAdmin(c)) return c.json({ error: "forbidden" }, 403);
    await next();
  });

  app.put("/internal/servers/:id", async (c) => {
    const b = await readJson(c);
    const text = (k: string, max = 200) => (typeof b?.[k] === "string" && b[k] && (b[k] as string).length <= max ? (b[k] as string) : null);
    const port = b?.port;
    const fields = {
      groupId: text("group_id", 64),
      name: text("name", 60),
      host: text("host", 255),
      realitySni: text("reality_sni", 255),
      realityPbk: text("reality_pbk", 100),
      realitySid: text("reality_sid", 32),
      xhttpPath: text("xhttp_path", 100),
      hy2Obfs: text("hy2_obfs", 100),
      hy2Pin: text("hy2_pin", 200),
    };
    const missing = Object.entries(fields)
      .filter(([, v]) => v === null)
      .map(([k]) => k);
    if (missing.length || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      return c.json({ error: "bad_request", missing: missing.length ? missing : ["port"] }, 400);
    }
    const hop = text("hop_ports", 20);
    if (hop !== null && !/^\d{1,5}-\d{1,5}$/.test(hop)) return c.json({ error: "bad_request", missing: ["hop_ports"] }, 400);
    store.upsertServer(
      {
        id: c.req.param("id"),
        groupId: fields.groupId!,
        name: fields.name!,
        host: fields.host!,
        port,
        realitySni: fields.realitySni!,
        realityPbk: fields.realityPbk!,
        realitySid: fields.realitySid!,
        xhttpPath: fields.xhttpPath!,
        hy2Obfs: fields.hy2Obfs!,
        hy2Pin: fields.hy2Pin!,
        hopPorts: hop,
        premium: b?.premium === true,
        active: b?.active !== false,
      },
      text("group_label", 60) ?? fields.groupId!,
    );
    // The server's own token, shown once: for a new server, or when asked to replace it
    if (b?.new_agent_token === true || !store.hasAgentToken(c.req.param("id"))) {
      const token = newAgentToken();
      store.setAgentToken(c.req.param("id"), hashToken(token));
      return c.json({ ok: true, agent_token: token });
    }
    return c.json({ ok: true });
  });

  app.delete("/internal/servers/:id", (c) =>
    store.retireServer(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not_found" }, 404),
  );

  // Onboarding servers: never handed to paying accounts; they only reach this API and the
  // checkout. Their links come from the server itself (`umbra onboarding info`).
  app.put("/internal/onboarding/:id", async (c) => {
    const b = await readJson(c);
    const name = typeof b?.name === "string" && b.name.length <= 60 ? b.name : "";
    const host = typeof b?.host === "string" && b.host.length <= 255 ? b.host : "";
    const links = Array.isArray(b?.links) ? b.links : [];
    const linksOk =
      links.length >= 1 &&
      links.length <= 6 &&
      links.every((l): l is string => typeof l === "string" && /^(vless|hysteria2):\/\/\S{10,2000}$/.test(l));
    if (!name || !host || !linksOk || !/^[A-Za-z0-9_-]{1,64}$/.test(c.req.param("id"))) {
      return c.json({ error: "bad_request" }, 400);
    }
    store.upsertOnboarding({ id: c.req.param("id"), name, host, links: links as string[], active: b?.active !== false });
    return c.json({ ok: true });
  });

  app.delete("/internal/onboarding/:id", (c) =>
    store.retireOnboarding(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not_found" }, 404),
  );

  app.get("/internal/onboarding", (c) => c.json({ servers: store.activeOnboarding() }));

  app.get("/internal/servers", (c) => {
    const t = nowSec();
    return c.json({
      servers: store.serverStatus().map((s) => ({
        id: s.id,
        group_id: s.groupId,
        name: s.name,
        host: s.host,
        premium: s.premium,
        active: s.active,
        joined: s.joined,
        last_seen_seconds_ago: s.lastSeen === null ? null : t - s.lastSeen,
        quiet: s.active && s.joined && (s.lastSeen === null || t - s.lastSeen > QUIET_SECONDS),
      })),
    });
  });

  return app;
}
