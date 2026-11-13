/**
 * The account API.
 *
 *   POST   /v1/accounts          new account; returns its number (shown once)
 *   POST   /v1/login             account number → a token for this device
 *   GET    /v1/account           plan, access, devices, data used this month
 *   GET    /v1/servers           this device's server links (only the account's own group), and the
 *                                 key to its part of the backup lists
 *   GET    /v1/list              the signed backup server list (public; each group's part encrypted)
 *   POST   /v1/servers/:id/unreachable  "couldn't reach this one, got through another": blocked?
 *   POST   /v1/account/outage           minutes per day Umbra didn't work for this device (the promise)
 *   POST   /v1/account/link             a short code to add another device (family, a new phone)
 *   POST   /v1/link                     add this device with such a code (no account number needed)
 *   PATCH  /v1/devices/:id              rename a device ("Mum's iPhone"); PUT does the same
 *   DELETE /v1/devices/:id       sign a device out (also this one)
 *   POST   /v1/account/number    swap the account number for a new one (if it leaked)
 *   GET    /v1/checkout          the Paddle price and custom data for a plan
 *   POST   /v1/recover           lost the number: invoice number + email from the receipt → a new one
 *   POST   /v1/account/portal    a signed-in link to Paddle's portal (cancel, payment method, invoices)
 *   POST   /v1/account/plan      switch plan or billing period (Paddle prorates, then notifies us)
 *   POST   /webhooks/paddle      subscription changes from Paddle (signed)
 *
 *   Servers (Bearer agent token, one per server, only for that server's group):
 *   GET    /agent/users                 who may connect to this server right now
 *   POST   /agent/usage                 bytes used per device since the last report
 *   POST   /agent/address               the server's address changed (new IP in place)
 *   POST   /agent/enroll                (Bearer enrollment token) a new server registers itself
 *
 *   Admin (Bearer UMBRA_ADMIN_TOKEN, which never goes on a server):
 *   PUT    /internal/servers/:id        add or change a server; hands out its agent token once
 *   PATCH  /internal/servers/:id        where it runs (provider, id, region, size); clear "blocked"
 *   DELETE /internal/servers/:id        take a server out of the lists
 *   POST   /internal/servers/:id/drain  out of the lists now, customers kept for some minutes
 *   POST   /internal/servers/:id/rotate replace it with a fresh server (new address)
 *   POST   /internal/enrollments        a single-use token for `umbra fleet enroll`
 *   GET    /internal/rotations          recent rotations
 *   PUT    /internal/onboarding/:id     add or change an onboarding server (its links go into the app)
 *   DELETE /internal/onboarding/:id     retire one
 *   GET    /internal/onboarding         the active ones, for app builds and the signed backup lists
 *   GET    /internal/crackdown          crackdown mode now, and the owners' switch
 *   GET    /internal/promise?month=     accounts Umbra didn't work for for a day or more that month
 *   PUT    /internal/promise/:account   {month, max_down_days}: make up for more down days than the automatic cap
 *   GET    /internal/audit              what was done through /internal lately, and from where
 *   PUT    /internal/crackdown          {on, hours, note?}: turn it on (or off) by hand for a while
 *   DELETE /internal/crackdown          back to automatic (sensitive dates, waves of blocks)
 *   GET    /internal/servers            every server and when its agent last checked in
 *
 *   /internal only answers addresses on UMBRA_ADMIN_ALLOW (this machine, unless set), and
 *   UMBRA_ADMIN_READ_TOKEN, if set, can only GET.
 *
 * Nothing here logs customers' requests. Rate limits keep addresses in memory only.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { addressMatcher, forwardedFor, limitKey } from "./addresses.ts";
import type { Config } from "./config.ts";
import { shareLinks } from "./links.ts";
import { moneyBack, parsePaddleEvent, passPurchase, subscriptionChange, verifyPaddleSignature } from "./paddle.ts";
import { paddleApi, PaddleApiError, type PaddleApi } from "./paddle-api.ts";
import { PLANS, UNPAID_DEVICES, type Plan } from "./plans.ts";
import { backupListSource, signingKeyFromSeed, type SignedList } from "./backuplist.ts";
import { CRACKDOWN_REFRESH_SECONDS, currentCrackdown, manualCrackdown } from "./crackdown.ts";
import { creditableMinutes, DOWN_DAY_MINUTES, downDayCap, downDays, FREE_DAYS_PER_DOWN_DAY, FreeDays, previousMonth, promiseData, reportedDownDays } from "./promise.ts";
import { logNotifier, QUIET_SECONDS, type Notify } from "./monitor.ts";
import { PROVIDER_NAMES } from "./providers.ts";
import { RateLimiter } from "./ratelimit.ts";
import { BlockReports, reportsNeeded } from "./reports.ts";
import { ROTATION, type Rotator } from "./rotation.ts";
import {
  formatAccountNumber,
  hashAccountNumber,
  hashLinkCode,
  hashToken,
  newAccountNumber,
  newAgentToken,
  newDeviceToken,
  newEnrollToken,
  newId,
  newLinkCode,
  newPassword,
  newUuid,
  normalizeAccountNumber,
  normalizeLinkCode,
  safeEqual,
} from "./secrets.ts";
import type { Account, Device, Rotation, Server, ServerInfo, Store } from "./store.ts";

export interface AppDeps {
  store: Store;
  config: Config;
  /** Milliseconds since the epoch (tests pass their own clock) */
  now?: () => number;
  /** The caller's address, for rate limiting only */
  clientIp?: (c: Context) => string;
  /** The caller's address as the admin allowlist sees it (the same one, unless given) */
  adminSource?: (c: Context) => string;
  /** Paddle's API, for account recovery (tests pass a fake; null switches recovery off) */
  paddle?: PaddleApi | null;
  /** Where fleet alerts go (a server that looks blocked) */
  notify?: Notify;
  /** Replaces servers with fresh ones; null when no provider token is set */
  rotator?: Rotator | null;
  /** The backup list (shared with the publisher); made from the config when not given */
  backupLists?: (() => SignedList) | null;
  /** Called when a server is added, changed or moves (the CDN relays' names follow right away) */
  onServersChanged?: () => void;
  /** Retry free days Paddle refused this often (the promise); off when not given (tests) */
  freeDaysEveryMs?: number;
}

export { forwardedFor } from "./addresses.ts";
export { DOWN_DAY_MINUTES } from "./promise.ts";

/** How long a code for adding a device works */
export const LINK_SECONDS = 10 * 60;

/** How often the app should fetch its server list again */
export const REFRESH_SECONDS = 30 * 60;

const PLATFORMS = new Set(["android", "ios", "macos", "windows", "linux", "box", "other"]);

/** The most a server can report for one device at once: 100 TB */
const MAX_REPORT_BYTES = 1e14;

type Json = Record<string, unknown>;

const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9A-Fa-f:]{2,39}$/;
const HOSTNAME = /^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
/** An address apps can connect to: an IPv4, IPv6 or DNS name */
export const validHost = (h: string): boolean => IPV4.test(h) || (h.includes(":") && IPV6.test(h)) || HOSTNAME.test(h);

/**
 * What a server says about itself (`umbra fleet info`): its address and keys. The group, the
 * id and whether it's premium are the admin's (or the enrollment's) to decide, not the server's.
 */
export function parseServerInfo(b: Json | null): Omit<ServerInfo, "id" | "groupId" | "premium" | "active"> | { missing: string[] } {
  const text = (k: string, max = 200) => (typeof b?.[k] === "string" && b[k] && (b[k] as string).length <= max ? (b[k] as string) : null);
  const fields = {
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
  if (fields.host !== null && !validHost(fields.host)) missing.push("host");
  const port = b?.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) missing.push("port");
  const hop = b?.hop_ports ?? null;
  if (hop !== null && (typeof hop !== "string" || !/^\d{1,5}-\d{1,5}$/.test(hop))) missing.push("hop_ports");
  // The CDN relay: both or neither
  const cdnPort = b?.cdn_port ?? null;
  const cdnPath = b?.cdn_path ?? null;
  if (cdnPort !== null && (typeof cdnPort !== "number" || !Number.isInteger(cdnPort) || cdnPort < 1 || cdnPort > 65535)) missing.push("cdn_port");
  if (cdnPath !== null && (typeof cdnPath !== "string" || !/^\/[A-Za-z0-9._~-]{1,64}$/.test(cdnPath))) missing.push("cdn_path");
  if ((cdnPort === null) !== (cdnPath === null)) missing.push(cdnPort === null ? "cdn_port" : "cdn_path");
  if (missing.length) return { missing };
  return {
    name: fields.name!,
    host: fields.host!,
    port: port as number,
    realitySni: fields.realitySni!,
    realityPbk: fields.realityPbk!,
    realitySid: fields.realitySid!,
    xhttpPath: fields.xhttpPath!,
    hy2Obfs: fields.hy2Obfs!,
    hy2Pin: fields.hy2Pin!,
    hopPorts: hop as string | null,
    cdnPort: cdnPort as number | null,
    cdnPath: cdnPath as string | null,
  };
}

const rotationJson = (r: Rotation) => ({
  id: r.id,
  old_server: r.oldServer,
  new_server: r.newServer,
  group_id: r.groupId,
  reason: r.reason,
  state: r.state,
  provider: r.provider,
  attempts: r.attempts,
  started_at: new Date(r.startedAt * 1000).toISOString(),
  updated_at: new Date(r.updatedAt * 1000).toISOString(),
  note: r.note,
});

export function createApp({
  store,
  config,
  now = Date.now,
  clientIp,
  adminSource,
  paddle,
  notify = logNotifier,
  rotator = null,
  backupLists,
  onServersChanged = () => undefined,
  freeDaysEveryMs,
}: AppDeps): Hono {
  const app = new Hono();
  const paddleClient =
    paddle !== undefined
      ? paddle
      : config.paddleApiKey
        ? paddleApi(config.paddleApiKey, config.paddleSandbox, fetch, config.paddleApiBase)
        : null;
  const nowSec = () => Math.floor(now() / 1000);
  // The promise's free days (data is worked out on the fly)
  const maxDownDays = config.promiseMaxDownDays;
  const freeDays = new FreeDays(store, paddleClient, { notify, now, maxDownDays });
  if (freeDaysEveryMs) setInterval(() => void freeDays.sweep(month()).catch((e) => console.error("free days:", e)), freeDaysEveryMs).unref();
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const month = () => new Date(now()).toISOString().slice(0, 7);
  const nextMonthStart = () => {
    const d = new Date(now());
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  };

  const ipOf = clientIp ?? ((c: Context) => (config.trustProxy ? forwardedFor(c.req.header("x-forwarded-for")) : "unknown"));
  // Customers reach the API through Umbra's own servers too, many behind one address. The usual
  // per-address limits would let one person lock out everyone there, so those addresses get a
  // roomier one of their own (never none: anyone can connect through a sign-up server, and from
  // there a single person could otherwise use up the limits everyone shares)
  const shared = (ip: string) => ip !== "unknown" && store.isFleetAddress(ip);
  const SHARED = 5;
  /** A limit per address, with SHARED times the room for our own servers' addresses */
  const perAddress = (capacity: number, windowMs: number) => {
    const own = new RateLimiter(capacity, windowMs, now);
    const fleet = new RateLimiter(capacity * SHARED, windowMs, now);
    const pick = (ip: string) => (shared(ip) ? fleet : own);
    // IPv6 by its /64: one line has all of those addresses
    return { available: (ip: string) => pick(ip).available(limitKey(ip)), take: (ip: string) => pick(ip).take(limitKey(ip)) };
  };
  /** A ceiling for everyone together; the owners hear about it when it's hit (at most every 10 minutes) */
  const ceiling = (what: string, capacity: number, windowMs: number) => {
    const all = new RateLimiter(capacity, windowMs, now);
    let toldAt = 0;
    const tell = () => {
      if (now() - toldAt < 600_000) return;
      toldAt = now();
      void notify(`🚦 The limit on ${what} for everyone together was hit: someone may be trying to guess, or to lock others out`).catch(() => undefined);
    };
    return {
      available: () => all.available("all") || (tell(), false),
      take: () => all.take("all") || (tell(), false),
    };
  };

  // Signing up: a few per address per hour, and a ceiling for everyone together
  const signupPerIp = perAddress(5, 3600_000);
  const signupAll = ceiling("new accounts", 60, 60_000);
  // Wrong account numbers: guessing a 16-digit number is hopeless, and this keeps it that way.
  // Link codes have limits of their own, so hammering one can't lock the other.
  const failPerIp = perAddress(20, 600_000);
  const failAll = ceiling("wrong account numbers", 100, 60_000);
  const linkFailPerIp = perAddress(20, 600_000);
  const linkFailAll = ceiling("wrong device codes", 100, 60_000);
  // Recovery asks Paddle on every try: a few per address per hour. Invoice numbers run in
  // sequence, so someone who knows a customer's email could walk through them: a few tries per
  // email and per invoice a day (memory only, as hashes)
  const recoverPerIp = perAddress(5, 3600_000);
  const recoverAll = ceiling("account recovery", 30, 60_000);
  const recoverPerEmail = new RateLimiter(5, 86400_000, now);
  const recoverPerInvoice = new RateLimiter(5, 86400_000, now);
  // "Can't reach this server" reports: memory only, a few per account per hour
  const reports = new BlockReports(3600_000, now);
  const reportsPerAccount = new RateLimiter(10, 3600_000, now);
  // Billing changes reach Paddle (and can charge a card): a few per account per hour
  const billingPerAccount = new RateLimiter(10, 3600_000, now);
  // Outage reports: every 15 minutes or so per device
  const outagesPerAccount = new RateLimiter(30, 3600_000, now);
  // Codes for adding a device: a few per account per hour
  const linksPerAccount = new RateLimiter(10, 3600_000, now);
  // Devices signed in per account. Every device that leaves makes its group's servers restart
  // their Turbo inbound (an open session outlives its user otherwise), which drops everyone on
  // Turbo there for a moment: signing in and out in a loop must not be a way to do that to others
  const devicesPerAccount = new RateLimiter(10, 3600_000, now);
  const devicesPerAccountDay = new RateLimiter(30, 86400_000, now);
  // Wrong admin tokens: a few per address, then not even looked at
  const adminFailPerIp = new RateLimiter(10, 3600_000, now);
  // Accounts already flagged this month for reporting more down days than the cap (memory only)
  const overCapTold = new Set<string>();

  // The signed backup list (null without a signing key)
  const backupList: (() => SignedList) | null =
    backupLists !== undefined
      ? backupLists
      : config.listSigningKey
        ? backupListSource(store, { signingKey: signingKeyFromSeed(config.listSigningKey), mirrors: config.listMirrors, cert: config.listCert, now })
        : null;

  const isActive = (a: Account) => a.accessUntil !== null && a.accessUntil > nowSec();
  const planOf = (a: Account): Plan | null => (a.plan && isActive(a) ? PLANS[a.plan] : null);
  const deviceLimit = (a: Account) => planOf(a)?.devices ?? UNPAID_DEVICES;
  /** This month's data: the plan's, plus the promise's extra (this month's and what carried in); null = no limit */
  const dataLimit = (accountId: string, p: Plan | null, m: string) => promiseData(store, accountId, p, m, maxDownDays).limit;
  const overDataLimit = (a: Account, used: number) => {
    const limit = dataLimit(a.id, planOf(a), month());
    return limit !== null && used >= limit;
  };

  const deviceJson = (d: Device, current?: string) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    created_day: d.createdDay,
    // Added with a code from another device: it uses the plan, the account stays with its owner
    linked: d.linked,
    ...(current !== undefined ? { this_device: d.id === current } : {}),
  });

  function summary(a: Account, current?: Device): Json {
    const plan = planOf(a);
    const currentDevice = current?.id;
    const used = store.usage(a.id, month());
    const extra = promiseData(store, a.id, plan, month(), maxDownDays);
    return {
      account_id: a.id,
      plan: plan ? { id: plan.id, name: plan.name } : null,
      billing: plan ? a.billing : null,
      // A subscription can be managed in Paddle's portal (a trip pass has nothing to manage)
      manage: paddleClient !== null && a.paddleCustomerId !== null && a.billing !== "pass" && !current?.linked,
      // False on a device added with a code: the number, billing and other devices are the owner's
      owner: !current?.linked,
      active: isActive(a),
      access_until: a.accessUntil ? new Date(a.accessUntil * 1000).toISOString() : null,
      device_limit: deviceLimit(a),
      devices: store.devicesOf(a.id).map((d) => deviceJson(d, currentDevice)),
      data: {
        month: month(),
        used_bytes: used,
        limit_bytes: extra.limit,
        // Included in limit_bytes: the promise's extra data (this month's, and what carried in from last month)
        extra_bytes: extra.extra,
        carried_bytes: extra.carried,
        limit_reached: overDataLimit(a, used),
        resets_on: nextMonthStart(),
      },
      // The promise, this month: how long Umbra didn't work for this account, and what it earned
      outage: {
        month_minutes: store.outageMinutes(a.id, month()),
        // Down days that count; more than max_down_days a month needs the owners' OK
        down_days: downDays(store, a.id, month(), maxDownDays),
        max_down_days: downDayCap(store, a.id, month(), maxDownDays),
        extra_bytes_per_day: plan?.downDayBytes ?? null,
        free_days_per_day: FREE_DAYS_PER_DOWN_DAY,
        free_days_given: store.creditedDownDays(a.id, month()) * FREE_DAYS_PER_DOWN_DAY,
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
  /** Which admin token the request carries: the full one, the read-only one, or neither */
  const adminToken = (c: Context): "admin" | "read" | null => {
    const token = bearer(c);
    if (!token) return null;
    // Both compared every time, so the answer's timing doesn't say which one came close
    const full = safeEqual(token, config.adminToken);
    const read = config.adminReadToken !== null && safeEqual(token, config.adminReadToken);
    return full ? "admin" : read ? "read" : null;
  };
  const adminAllowed = addressMatcher(config.adminAllow);
  const adminIpOf = adminSource ?? ipOf;
  /** The server an agent token belongs to */
  const agentServer = (c: Context): Server | null => {
    const token = bearer(c);
    return token.startsWith("umbs_") && token.length < 100 ? store.serverByAgentToken(hashToken(token)) : null;
  };

  app.use("*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "too_large" }, 413) }));
  if (config.corsOrigins.length) {
    app.use(
      "/v1/*",
      cors({ origin: config.corsOrigins, allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"], allowHeaders: ["authorization", "content-type"], maxAge: 600 }),
    );
  }
  app.use("*", async (c, next) => {
    await next();
    // Nothing is cached, except what says otherwise (the public backup list)
    if (!c.res.headers.get("Cache-Control")) c.header("Cache-Control", "no-store");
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
    if (!signupAll.available() || !signupPerIp.take(ip) || !signupAll.take()) {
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
    if (!failPerIp.available(ip) || !failAll.available()) return c.json({ error: "slow_down" }, 429);

    const account = store.accountByNumberHash(hashAccountNumber(config.pepper, number));
    if (!account) {
      failPerIp.take(ip);
      failAll.take();
      return c.json({ error: "wrong_account_number" }, 401);
    }

    return addDevice(c, account, body, { linked: false });
  });

  /**
   * Signs a new device in to an account (after the account number or a link code checked out):
   * at the plan's device limit it answers with the devices, so the person can pick one to sign
   * out (replace_device_id) and try again.
   */
  function addDevice(c: Context, account: Account, body: Json | null, o: { linked: boolean; done?: () => void }) {
    const name = typeof body?.device_name === "string" && body.device_name.trim() ? body.device_name.trim().slice(0, 40) : "Device";
    const platform = typeof body?.platform === "string" && PLATFORMS.has(body.platform) ? body.platform : "other";
    const replace = typeof body?.replace_device_id === "string" ? body.replace_device_id : null;
    if (!devicesPerAccount.available(account.id) || !devicesPerAccountDay.available(account.id)) return c.json({ error: "slow_down" }, 429);

    const out = store.tx(() => {
      // With a code, only a device that came in with a code itself can be pushed out: the
      // account number's own devices are the owner's to sign out
      if (replace && (!o.linked || store.deviceById(replace, account.id)?.linked)) store.deleteDevice(replace, account.id);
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
        linked: o.linked,
      };
      store.createDevice(device, hashToken(token));
      devicesPerAccount.take(account.id);
      devicesPerAccountDay.take(account.id);
      o.done?.();
      return { full: false as const, token, device };
    });

    if (out.full) {
      return c.json({ error: "device_limit", limit: out.limit, devices: out.devices.map((d) => deviceJson(d)) }, 409);
    }
    return c.json({ device_token: out.token, device: deviceJson(out.device), account: summary(account, out.device) }, 201);
  }

  /**
   * What only a device signed in with the account number may do: a device added with a code
   * (family, a friend) uses the plan, but can't take the account over or run up a bill.
   */
  const ownerOnly = (c: Context) => c.json({ error: "owner_only", hint: "Sign in with the account number to do this" }, 403);

  // A code to add another device from this one (shown as text and as a QR code): 10 minutes,
  // single use, and a new one replaces the last
  app.post("/v1/account/link", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    if (me.device.linked) return ownerOnly(c);
    if (!linksPerAccount.take(me.account.id)) return c.json({ error: "slow_down" }, 429);
    const code = newLinkCode();
    const expiresAt = nowSec() + LINK_SECONDS;
    store.createLinkCode(hashLinkCode(config.pepper, code), me.account.id, expiresAt);
    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
    return c.json({ code: shown, expires_at: new Date(expiresAt * 1000).toISOString(), url: config.linkUrl ? `${config.linkUrl}#${code}` : null }, 201);
  });

  // The new device: the code instead of the account number (same limits as wrong numbers)
  app.post("/v1/link", async (c) => {
    const body = await readJson(c);
    const code = normalizeLinkCode(body?.code);
    if (!code) return c.json({ error: "invalid_code" }, 400);
    const ip = ipOf(c);
    if (!linkFailPerIp.available(ip) || !linkFailAll.available()) return c.json({ error: "slow_down" }, 429);
    const hash = hashLinkCode(config.pepper, code);
    const accountId = store.linkCodeAccount(hash, nowSec());
    const account = accountId ? store.accountById(accountId) : null;
    if (!account) {
      linkFailPerIp.take(ip);
      linkFailAll.take();
      return c.json({ error: "wrong_code" }, 401);
    }
    // Used up only once a device got in (at the device limit it can be tried again)
    return addDevice(c, account, body, { linked: true, done: () => store.deleteLinkCode(hash) });
  });

  // PUT as well as PATCH: Android's built-in HTTP client, which the app uses while it isn't
  // connected, can't send PATCH
  app.on(["PATCH", "PUT"], "/v1/devices/:id", async (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    const name = (await readJson(c))?.name;
    if (typeof name !== "string" || !name.trim() || name.trim().length > 40) return c.json({ error: "bad_request", expected: "{name: 1–40 characters}" }, 400);
    if (me.device.linked && c.req.param("id") !== me.device.id) return ownerOnly(c);
    return store.renameDevice(c.req.param("id"), me.account.id, name.trim()) ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  app.get("/v1/account", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    return c.json(summary(me.account, me.device));
  });

  app.delete("/v1/devices/:id", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    // A linked device can sign itself out, not the others
    if (me.device.linked && c.req.param("id") !== me.device.id) return ownerOnly(c);
    return store.deleteDevice(c.req.param("id"), me.account.id) ? c.body(null, 204) : c.json({ error: "not_found" }, 404);
  });

  app.post("/v1/account/number", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    if (me.device.linked) return ownerOnly(c);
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
    const emailKey = hashToken(`recover-email:${email}`);
    const invoiceKey = hashToken(`recover-invoice:${invoice.toLowerCase()}`);
    if (!recoverAll.available() || !recoverPerEmail.available(emailKey) || !recoverPerInvoice.available(invoiceKey) || !recoverPerIp.take(ip) || !recoverAll.take()) {
      return c.json({ error: "slow_down" }, 429);
    }
    recoverPerEmail.take(emailKey);
    recoverPerInvoice.take(invoiceKey);
    const receipt = await paddleClient.transactionByInvoice(invoice);
    const paidWith = receipt?.customerId ? await paddleClient.customerEmail(receipt.customerId) : null;
    const found = receipt
      ? ((receipt.subscriptionId && store.accountBySubscription(receipt.subscriptionId)) ||
        (receipt.accountId && store.accountById(receipt.accountId)) ||
        null)
      : null;
    // The receipt must be from the customer our own records say pays for this account. The account
    // id on a receipt is whatever the buyer's checkout sent: on its own it proves nothing, or
    // anyone could pay for someone else's account once and then "recover" it.
    const account = found && receipt?.customerId && found.paddleCustomerId === receipt.customerId ? found : null;
    // One answer for every kind of mismatch, so the endpoint can't confirm emails or invoices
    if (!account || !paidWith || !safeEqual(hashToken(paidWith.trim().toLowerCase()), hashToken(email))) {
      return c.json({ error: "no_match" }, 404);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const number = newAccountNumber();
      const hash = hashAccountNumber(config.pepper, number);
      if (store.accountByNumberHash(hash)) continue;
      store.setNumberHash(account.id, hash);
      // Worth knowing every time: it's rare, and it's how an account would be taken over
      await notify(`🔑 Account ${account.id} got a new account number through recovery (invoice number + email)`).catch(() => undefined);
      return c.json({ account_number: formatAccountNumber(number) });
    }
    throw new Error("couldn't find a free account number");
  });

  /* subscription ------------------------------------------------------------ */

  // Paddle's own portal, signed in: cancel, change the card, see invoices
  app.post("/v1/account/portal", async (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    if (me.device.linked) return ownerOnly(c);
    if (!paddleClient) return c.json({ error: "not_available" }, 503);
    if (!me.account.paddleCustomerId) return c.json({ error: "no_subscription" }, 404);
    if (!billingPerAccount.take(me.account.id)) return c.json({ error: "slow_down" }, 429);
    try {
      const url = await paddleClient.portalUrl(me.account.paddleCustomerId, me.account.paddleSubscriptionId);
      return url ? c.json({ url }) : c.json({ error: "no_subscription" }, 404);
    } catch (e) {
      console.error("Paddle portal:", e instanceof Error ? e.message : e);
      return c.json({ error: "paddle_error", code: e instanceof PaddleApiError ? e.code : "unknown" }, 502);
    }
  });

  // Another plan or billing period for the running subscription. Paddle charges or credits the
  // difference now and sends subscription.updated, which switches the plan here.
  app.post("/v1/account/plan", async (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    if (me.device.linked) return ownerOnly(c);
    if (!paddleClient) return c.json({ error: "not_available" }, 503);
    const body = await readJson(c);
    const want = [...config.prices].find(([, p]) => p.plan === body?.plan && p.billing === body?.billing);
    if (!want) return c.json({ error: "unknown_plan" }, 400);
    if (!isActive(me.account) || !me.account.paddleSubscriptionId) return c.json({ error: "no_subscription" }, 404);
    if (me.account.plan === want[1].plan && me.account.billing === want[1].billing) {
      return c.json({ error: "same_plan" }, 409);
    }
    if (!billingPerAccount.take(me.account.id)) return c.json({ error: "slow_down" }, 429);
    try {
      await paddleClient.changePrice(me.account.paddleSubscriptionId, want[0]);
      return c.json({ ok: true }, 202);
    } catch (e) {
      console.error("Paddle plan change:", e instanceof Error ? e.message : e);
      return c.json({ error: "paddle_error", code: e instanceof PaddleApiError ? e.code : "unknown" }, 502);
    }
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
      groupId = store.groupForNewAccount(nowSec(), config.groupFill);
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
    const crackdown = currentCrackdown(store, nowSec());
    return c.json({
      // More often while censors are stricter than usual
      refresh_after: crackdown ? CRACKDOWN_REFRESH_SECONDS : REFRESH_SECONDS,
      servers: servers.map((s) => ({ id: s.id, name: s.name, premium: s.premium, links: shareLinks(s, me.device) })),
      crackdown,
      // For the backup lists: this group's key, and the credentials to fill into their links
      backup: backupList ? { key: store.groupBackupKey(groupId) } : null,
      device: { uuid: me.device.uuid, hy2_password: me.device.hy2Password },
    });
  });

  app.get("/v1/list", (c) => {
    if (!backupList) return c.json({ error: "not_available" }, 404);
    const list = backupList();
    c.header("Cache-Control", "public, max-age=300");
    return c.json(list);
  });

  // The app couldn't connect to this server but got through another one: from inside a
  // censored network that almost always means the server's address is blocked there.
  // The promise: this device's minutes per day when it wanted Umbra and nothing got through while
  // the network itself worked. {days: {"2026-11-13": 95, …}}, each a running total for that day.
  app.post("/v1/account/outage", async (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "unauthorized" }, 401);
    if (!outagesPerAccount.take(me.account.id)) return c.json({ error: "slow_down" }, 429);
    const days = (await readJson(c))?.days;
    if (!days || typeof days !== "object" || Array.isArray(days)) return c.json({ error: "bad_request" }, 400);
    const entries = Object.entries(days as Json);
    const today = Math.floor(now() / 86400_000) * 86400; // midnight UTC
    const valid = (day: string, minutes: unknown) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0 || minutes > DOWN_DAY_MINUTES) return false;
      const t = Date.parse(`${day}T00:00:00Z`) / 1000;
      return Number.isFinite(t) && new Date(t * 1000).toISOString().startsWith(day) && t >= today - 40 * 86400 && t <= today + 86400;
    };
    if (entries.length > 45 || !entries.every(([d, m]) => valid(d, m))) return c.json({ error: "bad_request" }, 400);
    // The app's own word, so it only counts as far as it can be true: the part of each day that
    // has passed and that the account had paid for (promise.ts). Anything beyond is dropped
    // quietly: the app's clock may simply be off, and it shouldn't keep resending.
    const counted = (day: string, minutes: number) => (config.demo ? minutes : Math.min(minutes, creditableMinutes(day, me.account, nowSec())));
    const months = [...new Set(entries.map(([d]) => d.slice(0, 7)))];
    const before = new Map(months.map((m) => [m, downDays(store, me.account.id, m, maxDownDays)]));
    store.tx(() => {
      for (const [day, minutes] of entries) {
        const m = counted(day, minutes as number);
        if (m > 0) store.recordOutage(me.account.id, day, m);
      }
    });
    // Tell the owners about each new down day (something is likely blocked for this customer),
    // and make up for it: the extra data counts from now on, the free days are given here
    const plan = planOf(me.account);
    for (const m of months) {
      const was = before.get(m)!;
      const days = downDays(store, me.account.id, m, maxDownDays);
      if (days > was) {
        const extra = plan?.downDayBytes ? `, +${((days - was) * plan.downDayBytes) / 1e9} GB` : "";
        await notify(
          `⚠️ Umbra hasn't worked for account ${me.account.id} for ${days} day${days === 1 ? "" : "s"} in ${m} (+${(days - was) * FREE_DAYS_PER_DOWN_DAY} free days${extra}): something may be blocked for them (GET /internal/promise?month=${m})`,
        ).catch(() => undefined);
      }
      // More than is made up for automatically: the owners decide (once per account and month)
      const reported = reportedDownDays(store, me.account.id, m);
      const cap = downDayCap(store, me.account.id, m, maxDownDays);
      if (reported > cap && !overCapTold.has(`${me.account.id}:${m}:${cap}`)) {
        overCapTold.add(`${me.account.id}:${m}:${cap}`);
        if (overCapTold.size > 10_000) overCapTold.clear();
        await notify(
          `🧾 Account ${me.account.id} reports ${reported} days without Umbra in ${m}; ${cap} are made up for automatically. Reports come from the app and can be made up: ` +
            `look into it, and to make up for more: PUT /internal/promise/${me.account.id} {"month": "${m}", "max_down_days": ${reported}}`,
        ).catch(() => undefined);
      }
    }
    await freeDays.grant(me.account.id, months);
    return c.json({ ok: true, month_minutes: store.outageMinutes(me.account.id, month()) });
  });

  app.post("/v1/servers/:id/unreachable", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    const plan = planOf(me.account);
    if (!plan) return c.json({ error: "payment_required" }, 402);
    if (!reportsPerAccount.take(me.account.id)) return c.json({ error: "slow_down" }, 429);
    const s = store.serverById(c.req.param("id"));
    if (!s || !s.active || s.retireAt !== null || s.groupId !== me.account.groupId || (s.premium && !plan.premium)) {
      return c.json({ error: "not_found" }, 404);
    }
    if (s.blockedAt === null) {
      const t = nowSec();
      const accounts = reports.add(s.id, me.account.id);
      if (accounts >= reportsNeeded(store.payingAccountsInGroup(s.groupId, t)) && store.markBlocked(s.id, t)) {
        reports.forget(s.id);
        const next =
          rotator?.canRotate(s) && config.rotateOnBlock
            ? "Replacing it with a fresh server."
            : "Give it a new IP at the provider, then run `sudo umbra address auto` on it (or replace it).";
        void notify(
          `🚫 Umbra server **${s.name}** (${s.id}, ${s.host}) looks blocked: ${accounts} account(s) couldn't reach it ` +
            `but got through another server in the last hour. ${next}`,
        );
      }
    }
    return c.json({ ok: true }, 202);
  });

  /* billing ----------------------------------------------------------------- */

  /**
   * The checkout page's address with what it needs. In the #fragment, which browsers keep to
   * themselves: the website's host never sees (or logs) which account is paying. The demo's
   * stand-in checkout is rendered by a server, so there it stays in the query.
   */
  const checkoutLink = (params: Record<string, string>): string => {
    const url = new URL(config.checkoutUrl);
    if (config.demo) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    else url.hash = new URLSearchParams(params).toString();
    return url.toString();
  };

  app.get("/v1/checkout", (c) => {
    const me = auth(c);
    if (!me) return c.json({ error: "signed_out" }, 401);
    // A trip pass: ?pass=7 (days). Not over a running subscription (that already covers trips).
    const pass = c.req.query("pass");
    if (pass !== undefined) {
      if (isActive(me.account) && me.account.billing !== "pass") return c.json({ error: "subscribed" }, 409);
      const found = [...config.passes].find(([, days]) => String(days) === pass);
      if (!found) return c.json({ error: "unknown_pass" }, 404);
      const url = checkoutLink({ price: found[0], account: me.account.id, plan: "trip", billing: "pass", days: String(found[1]) });
      return c.json({ price_id: found[0], custom_data: { account_id: me.account.id }, url });
    }
    const plan = c.req.query("plan");
    const billing = c.req.query("billing") ?? "month";
    for (const [priceId, p] of config.prices) {
      if (p.plan === plan && p.billing === billing) {
        // The website's checkout page opens Paddle with these; the app just opens the url
        const url = checkoutLink({ price: priceId, account: me.account.id, plan: p.plan, billing: p.billing });
        return c.json({ price_id: priceId, custom_data: { account_id: me.account.id }, url });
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

    const alerts: string[] = [];
    store.tx(() => {
      if (!store.markPaddleEvent(event.eventId, day())) return; // a retry of one we've handled
      const t = nowSec();
      const running = (a: Account) => a.accessUntil !== null && a.accessUntil > t;
      // Someone else's payment for an account that's already paid for. The account id comes from
      // the buyer's checkout, so it could be anyone's: letting it through would hand the account
      // (its recovery, and the power to cancel it) to whoever paid last.
      const stranger = (a: Account, customerId: string | null) => running(a) && a.paddleCustomerId !== null && customerId !== a.paddleCustomerId;

      // Money went back: a trip pass loses its days again; a charged-back subscription ends now
      const back = moneyBack(event);
      if (back) {
        const what = `${back.full ? "" : "partial "}${back.action} ${back.adjustmentId} (${back.transactionId})`;
        const pass = back.full ? store.refundPass(back.transactionId, t) : null;
        const subscriber = back.subscriptionId ? store.accountBySubscription(back.subscriptionId) : null;
        if (pass) {
          alerts.push(`↩️ Paddle ${what}: took the trip pass's ${pass.days} days back from account ${pass.accountId}`);
        } else if (subscriber && back.full && back.action === "chargeback") {
          store.endAccess(subscriber.id, t, event.occurredAt);
          alerts.push(`↩️ Paddle ${what}: account ${subscriber.id}'s access ended now. Cancel ${back.subscriptionId} in Paddle too, or it comes back with the next payment.`);
        } else {
          alerts.push(
            `↩️ Paddle ${what}${subscriber ? ` for account ${subscriber.id}` : ""}: nothing changed here. ` +
              (subscriber ? `If they're leaving, cancel ${back.subscriptionId} in Paddle right away: access ends when Paddle confirms.` : "Not a payment known here (a pass older than half a year, or already taken back)."),
          );
        }
        return;
      }

      // A trip pass (a one-off transaction)
      const pass = passPurchase(event, config.passes);
      if (pass) {
        const account = pass.accountId ? store.accountById(pass.accountId) : null;
        if (!account) {
          console.warn(`Paddle ${event.eventType}: a trip pass for no account (${pass.transactionId})`);
          return;
        }
        if (stranger(account, pass.customerId)) {
          alerts.push(`💳 A ${pass.days}-day trip pass (${pass.transactionId}) was bought for account ${account.id} by a different Paddle customer than the one paying for it: not added. Refund it, or sort it out with them.`);
          return;
        }
        const r = store.applyPass(account.id, { ...pass, nowSec: t });
        if (r === "subscribed") alerts.push(`💳 Account ${pass.accountId} bought a ${pass.days}-day trip pass while subscribed: refund it in Paddle (${pass.transactionId})`);
        return;
      }

      const change = subscriptionChange(event, config.prices);
      if (!change) return;
      const known = store.accountBySubscription(change.subscriptionId);
      const account = known ?? (change.accountId ? store.accountById(change.accountId) : null);
      if (!account) {
        console.warn(`Paddle ${event.eventType}: no account for this subscription`);
        return;
      }
      // A subscription this account doesn't have on record, while it has access from something else
      if (!known && running(account)) {
        const paying = change.accessUntil > change.eventAt;
        if (stranger(account, change.customerId)) {
          if (paying && event.eventType === "subscription.created") {
            alerts.push(`💳 Subscription ${change.subscriptionId} was started for account ${account.id} by a different Paddle customer than the one paying for it: not attached. Cancel and refund it, or sort it out with them.`);
          }
          return;
        }
        if (account.billing !== "pass" && account.paddleSubscriptionId !== null) {
          // Its own second subscription. A new one takes over (they may have canceled the old one
          // for the end of its period); anything else is an older subscription's news and must
          // not touch the one that counts now.
          if (event.eventType !== "subscription.created" || !paying) return;
          alerts.push(`💳 Account ${account.id} started a second subscription (${change.subscriptionId}) while ${account.paddleSubscriptionId} is still running: the new one counts from now. Cancel the old one in Paddle unless it's ending anyway.`);
        }
      }
      store.applySubscription(account.id, change);
    });
    for (const alert of alerts) await notify(alert).catch(() => undefined);
    return c.json({ ok: true });
  });

  /* servers (agents) ------------------------------------------------------- */

  app.get("/agent/users", (c) => {
    const server = agentServer(c);
    if (!server) return c.json({ error: "forbidden" }, 403);
    store.touchServer(server.id, nowSec());
    // A retired server drops everyone (a draining one keeps them until its time is up); a
    // premium one only takes plans with premium routes
    if (!server.active || (server.retireAt !== null && server.retireAt <= nowSec())) return c.json({ users: [] });
    const used = new Map<string, number>();
    const users = store
      .groupDevices(server.groupId)
      .filter(({ device, plan, accessUntil }) => {
        if (!plan || accessUntil === null || accessUntil <= nowSec()) return false;
        if (server.premium && !PLANS[plan].premium) return false;
        if (!used.has(device.accountId)) used.set(device.accountId, store.usage(device.accountId, month()));
        const limit = dataLimit(device.accountId, PLANS[plan], month());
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
      // More than a server could have carried since its last report isn't a number to add up
      if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_REPORT_BYTES) return c.json({ error: "bad_request" }, 400);
      if (bytes > 0) byDevice.set(id, bytes);
    }
    // This month, or last month's leftovers from a report that waited while the API was away
    const m = body?.month === previousMonth(month()) ? previousMonth(month()) : month();
    const applied = store.tx(() => store.addUsage(m, byDevice, server.groupId));
    return c.json({ applied });
  });

  // The server's address changed in place (a new IP from the provider's panel): apps get the
  // new one at their next refresh. A blocked mark goes, since it was about the old address.
  app.post("/agent/address", async (c) => {
    const server = agentServer(c);
    if (!server) return c.json({ error: "forbidden" }, 403);
    const b = await readJson(c);
    const host = typeof b?.host === "string" ? b.host.trim() : "";
    if (!host || host.length > 255 || !validHost(host)) return c.json({ error: "bad_request" }, 400);
    if (host !== server.host) {
      store.setHost(server.id, host);
      store.clearBlocked(server.id);
      onServersChanged();
    }
    // Still accepted, but worth knowing: this /24 had one of ours blocked lately
    return c.json({ ok: true, blocked_range: store.inBlockedRange(host, nowSec() - ROTATION.blockedRangeSeconds) });
  });

  // A new server registers itself with a single-use enrollment token (from the admin, or made
  // by rotation for a server it ordered): it sends its keys and address, and gets its agent token.
  app.post("/agent/enroll", async (c) => {
    const token = bearer(c);
    if (!token.startsWith("umbe_") || token.length > 100) return c.json({ error: "forbidden" }, 403);
    const info = parseServerInfo(await readJson(c));
    if ("missing" in info) return c.json({ error: "bad_request", missing: info.missing }, 400);
    const t = nowSec();
    const e = store.takeEnrollment(hashToken(token), t);
    if (!e) return c.json({ error: "forbidden" }, 403);
    // A fresh address next to one that was just blocked is likely blocked too: get another one
    if (store.inBlockedRange(info.host, t - ROTATION.blockedRangeSeconds)) return c.json({ error: "blocked_range" }, 409);
    const agentToken = newAgentToken();
    store.tx(() => {
      store.upsertServer({ ...info, id: e.serverId, groupId: e.groupId, premium: e.premium, active: true }, e.groupLabel, t);
      store.setAgentToken(e.serverId, hashToken(agentToken));
    });
    onServersChanged();
    return c.json({ server_id: e.serverId, agent_token: agentToken }, 201);
  });

  /* admin ------------------------------------------------------------------- */

  // Three things must hold: the caller's address is one the owners work from (this machine,
  // unless UMBRA_ADMIN_ALLOW says otherwise), it carries an admin token, and that token may do
  // this (the read-only one only reads). Changes are written down (GET /internal/audit).
  let wrongTokenToldAt = 0;
  app.use("/internal/*", async (c, next) => {
    const source = adminIpOf(c);
    if (!adminAllowed(source)) {
      return c.json({ error: "forbidden", hint: "/internal only answers the addresses in UMBRA_ADMIN_ALLOW (this machine, unless set)" }, 403);
    }
    if (!adminFailPerIp.available(limitKey(source))) return c.json({ error: "slow_down" }, 429);
    const who = adminToken(c);
    if (!who) {
      // A wrong token from an allowed address is worth a word (no token at all is just a stray request)
      if (bearer(c)) {
        adminFailPerIp.take(limitKey(source));
        if (now() - wrongTokenToldAt >= 3600_000) {
          wrongTokenToldAt = now();
          void notify(`🔑 A wrong admin token was tried on ${c.req.method} ${c.req.path.slice(0, 80)} from ${source}`).catch(() => undefined);
        }
      }
      return c.json({ error: "forbidden" }, 403);
    }
    const reading = c.req.method === "GET" || c.req.method === "HEAD";
    if (who === "read" && !reading) return c.json({ error: "forbidden", hint: "this token can only read" }, 403);
    await next();
    if (!reading) {
      store.logAdmin({ at: nowSec(), method: c.req.method, path: c.req.path, status: c.res.status, source, token: who });
      console.log(`admin: ${c.req.method} ${c.req.path.slice(0, 200)} → ${c.res.status} from ${source}`);
    }
  });

  // What was changed through /internal lately (kept for half a year)
  app.get("/internal/audit", (c) =>
    c.json({ entries: store.adminLog(200).map((e) => ({ at: new Date(e.at * 1000).toISOString(), method: e.method, path: e.path, status: e.status, source: e.source, token: e.token })) }),
  );

  const groupOf = (b: Json | null) =>
    typeof b?.group_id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.group_id) ? b.group_id : null;
  const labelOf = (b: Json | null, fallback: string) =>
    typeof b?.group_label === "string" && b.group_label && b.group_label.length <= 60 ? b.group_label : fallback;

  app.put("/internal/servers/:id", async (c) => {
    const b = await readJson(c);
    const info = parseServerInfo(b);
    const groupId = groupOf(b);
    const missing = [...("missing" in info ? info.missing : []), ...(groupId ? [] : ["group_id"])];
    if ("missing" in info || !groupId || !SERVER_ID.test(c.req.param("id"))) {
      return c.json({ error: "bad_request", missing: missing.length ? missing : ["id"] }, 400);
    }
    store.upsertServer(
      { ...info, id: c.req.param("id"), groupId, premium: b?.premium === true, active: b?.active !== false },
      labelOf(b, groupId),
      nowSec(),
    );
    onServersChanged();
    // The server's own token, shown once: for a new server, or when asked to replace it
    if (b?.new_agent_token === true || !store.hasAgentToken(c.req.param("id"))) {
      const token = newAgentToken();
      store.setAgentToken(c.req.param("id"), hashToken(token));
      return c.json({ ok: true, agent_token: token });
    }
    return c.json({ ok: true });
  });

  app.delete("/internal/servers/:id", (c) => {
    if (!store.retireServer(c.req.param("id"))) return c.json({ error: "not_found" }, 404);
    onServersChanged();
    return c.body(null, 204);
  });

  // Where a server runs (so rotation can replace it), and clearing a "blocked" mark by hand
  app.patch("/internal/servers/:id", async (c) => {
    const b = await readJson(c);
    const id = c.req.param("id");
    if (!store.serverById(id)) return c.json({ error: "not_found" }, 404);
    if (b?.placement === null) {
      store.setPlacement(id, null);
    } else if (b?.placement !== undefined) {
      const p = b.placement as Json;
      const ok = (k: string) => typeof p?.[k] === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(p[k] as string);
      if (!p || typeof p !== "object" || !(PROVIDER_NAMES as readonly string[]).includes(p.provider as string) || !ok("provider_id") || !ok("region") || !ok("size")) {
        return c.json({ error: "bad_request", expected: { placement: { provider: PROVIDER_NAMES, provider_id: "…", region: "…", size: "…" } } }, 400);
      }
      store.setPlacement(id, { provider: p.provider as string, providerId: p.provider_id as string, region: p.region as string, size: p.size as string });
    }
    if (b?.blocked === false) store.clearBlocked(id);
    return c.json({ ok: true });
  });

  // Out of the lists now; connected apps keep working until `minutes` are up (0 = right away)
  app.post("/internal/servers/:id/drain", async (c) => {
    const b = await readJson(c);
    const minutes = b?.minutes ?? 45;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0 || minutes > 24 * 60) {
      return c.json({ error: "bad_request" }, 400);
    }
    const retireAt = nowSec() + minutes * 60;
    if (!store.drainServer(c.req.param("id"), retireAt)) return c.json({ error: "not_found" }, 404);
    if (minutes === 0) store.retireDrained(nowSec());
    return c.json({ ok: true, retire_at: new Date(retireAt * 1000).toISOString() });
  });

  app.post("/internal/servers/:id/rotate", (c) => {
    if (!rotator) return c.json({ error: "rotation_off", hint: "set a provider token and UMBRA_PUBLIC_URL" }, 503);
    const r = rotator.start(c.req.param("id"), "manual");
    if ("error" in r) return c.json(r, r.error === "not_found" ? 404 : 409);
    void rotator.tick().catch((e) => console.error("rotation failed:", e instanceof Error ? e.message : e));
    return c.json(rotationJson(r), 202);
  });

  app.get("/internal/rotations", (c) => c.json({ rotations: store.recentRotations(50).map(rotationJson) }));

  // The promise: whom Umbra didn't work for for a day or more that month, and the extra data
  // they got (worth a look: something is likely blocked for them)
  app.get("/internal/promise", (c) => {
    const m = c.req.query("month") ?? month();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) return c.json({ error: "bad_request", expected: "month=YYYY-MM" }, 400);
    return c.json({
      month: m,
      down_day_minutes: DOWN_DAY_MINUTES,
      max_down_days: maxDownDays,
      accounts: store.outagesOver(m, DOWN_DAY_MINUTES).map(({ account, minutes, days }) => {
        const p = account.plan ? PLANS[account.plan] : null;
        const counted = downDays(store, account.id, m, maxDownDays);
        return {
          account_id: account.id,
          minutes,
          days_reported: days,
          // What the app reported, what counts (up to the cap), and the cap if the owners set one
          down_days_reported: Math.floor(minutes / DOWN_DAY_MINUTES),
          down_days: counted,
          max_down_days: downDayCap(store, account.id, m, maxDownDays),
          extra_bytes: p?.downDayBytes ? counted * p.downDayBytes : 0,
          free_days_given: store.creditedDownDays(account.id, m) * FREE_DAYS_PER_DOWN_DAY,
          plan: account.plan,
          group_id: account.groupId,
        };
      }),
    });
  });

  // The owners' OK for more down days than are made up for automatically (or fewer: 0 gives an
  // account that made its reports up nothing more). null goes back to the automatic cap. Free
  // days already given stay given.
  app.put("/internal/promise/:account", async (c) => {
    const b = await readJson(c);
    const m = b?.month;
    const max = b?.max_down_days;
    if (typeof m !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m) || !(max === null || (typeof max === "number" && Number.isInteger(max) && max >= 0 && max <= 31))) {
      return c.json({ error: "bad_request", expected: "{month: YYYY-MM, max_down_days: 0–31 or null}" }, 400);
    }
    const account = store.accountById(c.req.param("account"));
    if (!account) return c.json({ error: "not_found" }, 404);
    store.setPromiseCap(account.id, m, max);
    const given = await freeDays.grant(account.id, [m]);
    return c.json({
      ok: true,
      account_id: account.id,
      month: m,
      down_days_reported: reportedDownDays(store, account.id, m),
      down_days: downDays(store, account.id, m, maxDownDays),
      max_down_days: downDayCap(store, account.id, m, maxDownDays),
      free_days_given_now: given,
      free_days_given: store.creditedDownDays(account.id, m) * FREE_DAYS_PER_DOWN_DAY,
    });
  });

  // Crackdown mode: what it is now, and the owners' switch (on, or off, for some hours)
  app.get("/internal/crackdown", (c) => c.json({ current: currentCrackdown(store, nowSec()), manual: manualCrackdown(store) }));
  app.put("/internal/crackdown", async (c) => {
    const b = await readJson(c);
    const hours = b?.hours;
    if (typeof b?.on !== "boolean" || typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 24 * 60) {
      return c.json({ error: "bad_request", expected: "{on: true|false, hours: 1–1440, note?}" }, 400);
    }
    const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 80) : null;
    store.setSetting("crackdown", JSON.stringify({ on: b.on, until: nowSec() + hours * 3600, note }));
    return c.json({ current: currentCrackdown(store, nowSec()), manual: manualCrackdown(store) });
  });
  app.delete("/internal/crackdown", (c) => {
    store.setSetting("crackdown", null);
    return c.json({ current: currentCrackdown(store, nowSec()), manual: null });
  });

  // A single-use token a new server trades for its agent token: `sudo umbra fleet enroll <api> <token>`
  app.post("/internal/enrollments", async (c) => {
    const b = await readJson(c);
    const serverId = typeof b?.server_id === "string" && SERVER_ID.test(b.server_id) ? b.server_id : null;
    const groupId = groupOf(b);
    if (!serverId || !groupId) return c.json({ error: "bad_request", missing: [...(serverId ? [] : ["server_id"]), ...(groupId ? [] : ["group_id"])] }, 400);
    const token = newEnrollToken();
    const expiresAt = nowSec() + ROTATION.enrollSeconds;
    store.deleteEnrollments(serverId);
    store.createEnrollment({ tokenHash: hashToken(token), serverId, groupId, groupLabel: labelOf(b, groupId), premium: b?.premium === true, expiresAt });
    return c.json(
      {
        enroll_token: token,
        expires_at: new Date(expiresAt * 1000).toISOString(),
        command: `sudo umbra fleet enroll ${config.publicUrl ?? "https://<this api>"} ${token}`,
      },
      201,
    );
  });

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
    const iso = (sec: number | null) => (sec === null ? null : new Date(sec * 1000).toISOString());
    return c.json({
      servers: store.allServers().map((s) => ({
        id: s.id,
        group_id: s.groupId,
        name: s.name,
        host: s.host,
        premium: s.premium,
        active: s.active,
        joined: s.joined,
        last_seen_seconds_ago: s.lastSeen === null ? null : t - s.lastSeen,
        quiet: s.active && s.joined && (s.lastSeen === null || t - s.lastSeen > QUIET_SECONDS),
        retire_at: iso(s.retireAt),
        blocked_since: iso(s.blockedAt),
        born_at: iso(s.bornAt),
        placement: s.placement && { provider: s.placement.provider, provider_id: s.placement.providerId, region: s.placement.region, size: s.placement.size },
        rotatable: rotator?.canRotate(s) ?? false,
        // The CDN relay: its name once the API made one (null: no relay, or not named yet)
        relay: s.cdnPort ? { port: s.cdnPort, name: s.cdn?.host ?? null, points_at: s.cdn?.ip ?? null } : null,
      })),
    });
  });

  return app;
}
