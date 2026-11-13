/**
 * Settings, all from the environment. Secrets never have defaults: the API refuses
 * to start without them rather than run with a guessable one.
 */
import { AddressListError, parseAddressList } from "./addresses.ts";
import { checkListCert, signingKeyFromSeed, type ListCert } from "./backuplist.ts";
import { PASS_DAYS, type PlanId } from "./plans.ts";
import { DEFAULT_MAX_DOWN_DAYS } from "./promise.ts";
import type { ListTarget } from "./publish.ts";

export type Billing = "month" | "year";

export interface Config {
  /** Where to listen. Keep it on localhost behind a reverse proxy that terminates TLS. */
  host: string;
  port: number;
  /** SQLite database file */
  dbPath: string;
  /** Secret mixed into every account number's hash, kept out of the database */
  pepper: string;
  /** Bearer token for managing the fleet (adding servers). Never put it on a server: each server
   *  gets its own agent token instead, which only covers that server's group. */
  adminToken: string;
  /**
   * Addresses /internal answers to (UMBRA_ADMIN_ALLOW), as addresses.ts reads them: "loopback"
   * (this machine only, the default), single addresses, ranges, or "any". The token alone isn't
   * enough from anywhere else.
   */
  adminAllow: string[];
  /** Optional second token that can only read /internal (GET): for dashboards and checks */
  adminReadToken: string | null;
  /** Paddle notification destination's secret key, for the webhook signature */
  paddleWebhookSecret: string;
  /** Paddle price id for each plan and billing period, and the reverse */
  prices: Map<string, { plan: PlanId; billing: Billing }>;
  /** Paddle price id → trip pass length in days (one-off prices, "pass:7" in UMBRA_PADDLE_PRICES) */
  passes: Map<string, number>;
  /**
   * Use X-Forwarded-For for rate limiting. Only with a reverse proxy in front that sets it;
   * otherwise anyone could pick their own "address".
   */
  trustProxy: boolean;
  /** Paddle API key (read-only access to transactions and customers is enough), for account
   *  recovery. Without it, recovery is switched off. */
  paddleApiKey: string | null;
  /** Use Paddle's sandbox */
  paddleSandbox: boolean;
  /** Another address for Paddle's API: only for the local demo's stand-in (`pnpm demo`) */
  paddleApiBase: string | null;
  /** The website's checkout page (apps/web/checkout), which opens Paddle's checkout */
  checkoutUrl: string;
  /** The website's page for adding a device with a code (its QR code leads there) */
  linkUrl: string | null;
  /** Optional Discord incoming webhook for fleet alerts (a server that stopped checking in) */
  discordWebhookUrl: string | null;
  /** This API's public https address; new servers enroll with it (needed for rotation) */
  publicUrl: string | null;
  /** Where new servers download the server installer from */
  installerUrl: string;
  /** SHA-256 of that installer (64 hex): new servers refuse to run anything else. Null = unchecked. */
  installerSha256: string | null;
  /** Optional SSH public key put on servers that rotation creates */
  sshPublicKey: string | null;
  /** Replace each server with a fresh one after this many hours; 0 = only when blocked or asked */
  rotateHours: number;
  /** Replace servers that apps report as blocked (when their provider has a token set) */
  rotateOnBlock: boolean;
  /** How long a replaced server keeps its customers after it leaves the lists */
  drainMinutes: number;
  /**
   * Web origins allowed to call /v1 from a browser (the app's browser preview in the local demo).
   * The apps themselves don't need this: they send requests natively. Empty in production.
   */
  corsOrigins: string[];
  /** Ed25519 seed (64 hex) that signs the backup server lists; null = no lists */
  listSigningKey: string | null;
  /**
   * A root key's certificate for the signing key (UMBRA_LIST_CERT; backuplist.ts, "Two keys"):
   * apps built with the root key accept lists from this signing key until it runs out
   */
  listCert: ListCert | null;
  /** Every address the backup list is published at, put into the list so apps learn new ones */
  listMirrors: string[];
  /** Where the publisher uploads the list (S3-compatible buckets; see publish.ts) */
  listTargets: ListTarget[];
  /** CDN relays (cdn.ts): Cloudflare's DNS for the names; null = relays get no names, no links */
  cdn: { token: string; zoneId: string; domain: string; baseUrl: string | null } | null;
  /**
   * How new accounts are put into server groups (UMBRA_GROUP_FILL): 0 spreads them evenly; N fills
   * one group to N paying accounts before the next, which keeps new sign-ups (and a censor's
   * accounts among them) together instead of showing each one a different group.
   */
  groupFill: number;
  /**
   * The promise: down days per account and month that are made up for without anyone looking
   * (UMBRA_PROMISE_MAX_DOWN_DAYS). Apps report their own outages, so this is what a made-up
   * report can get at most; more than this needs the owners' OK (PUT /internal/promise/:account).
   */
  promiseMaxDownDays: number;
  /**
   * The local demo and the test scripts (UMBRA_DEMO=1): the only way the stand-in settings
   * (PADDLE_API_BASE_URL, CLOUDFLARE_API_BASE_URL, UMBRA_CORS_ORIGINS) are accepted, and outage
   * reports aren't checked against the clock (the demo runs a day in seconds). Never in production.
   */
  demo: boolean;
}

export class ConfigError extends Error {}

const PLAN_IDS = new Set(["penumbra", "umbra", "totality"]);

/** UMBRA_PADDLE_PRICES: {"pri_01abc": "umbra:month", "pri_01def": "umbra:year", …} */
export function parsePrices(json: string | undefined): Config["prices"] {
  const prices: Config["prices"] = new Map();
  if (!json) return prices;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError("UMBRA_PADDLE_PRICES isn't valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError("UMBRA_PADDLE_PRICES must be a JSON object");
  for (const [priceId, value] of Object.entries(raw)) {
    if (String(value).startsWith("pass:")) continue; // trip passes: parsePasses
    const [plan, billing] = String(value).split(":");
    if (!plan || !PLAN_IDS.has(plan) || (billing !== "month" && billing !== "year")) {
      throw new ConfigError(`UMBRA_PADDLE_PRICES: "${priceId}" should map to "<plan>:month" or "<plan>:year"`);
    }
    prices.set(priceId, { plan: plan as PlanId, billing });
  }
  return prices;
}

/** The trip passes in UMBRA_PADDLE_PRICES: {"pri_01xyz": "pass:7", …} (one-off prices in Paddle) */
export function parsePasses(json: string | undefined): Config["passes"] {
  const passes: Config["passes"] = new Map();
  if (!json) return passes;
  const raw = JSON.parse(json) as Record<string, unknown>; // parsePrices has checked it
  for (const [priceId, value] of Object.entries(raw)) {
    const m = /^pass:(\d+)$/.exec(String(value));
    if (!m) continue;
    const days = Number(m[1]);
    if (!(PASS_DAYS as readonly number[]).includes(days)) throw new ConfigError(`UMBRA_PADDLE_PRICES: "${priceId}": a trip pass is ${PASS_DAYS.map((d) => `"pass:${d}"`).join(", ")}`);
    passes.set(priceId, days);
  }
  return passes;
}

function secret(env: NodeJS.ProcessEnv, name: string, min = 32): string {
  const v = env[name] ?? "";
  if (v.length < min) throw new ConfigError(`${name} must be set to a random secret of at least ${min} characters`);
  return v;
}

function discordWebhook(url: string | undefined): string | null {
  if (!url) return null;
  if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(url)) {
    throw new ConfigError("DISCORD_WEBHOOK_URL should be a Discord webhook URL (https://discord.com/api/webhooks/…)");
  }
  return url;
}

const PROVIDER_TOKENS = ["HCLOUD_TOKEN", "VULTR_API_KEY", "DIGITALOCEAN_TOKEN", "LINODE_TOKEN"];

function wholeNumber(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function publicUrl(env: NodeJS.ProcessEnv): string | null {
  const url = env.UMBRA_PUBLIC_URL?.replace(/\/+$/, "");
  if (!url) {
    if (PROVIDER_TOKENS.some((k) => env[k])) {
      throw new ConfigError("UMBRA_PUBLIC_URL (this API's https address) is needed when a provider token is set: new servers enroll with it");
    }
    return null;
  }
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/.test(url)) throw new ConfigError("UMBRA_PUBLIC_URL should look like https://api.example.com");
  return url;
}

function sshKey(key: string | undefined): string | null {
  if (!key) return null;
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)) [A-Za-z0-9+/]+={0,2}( [^\n\r]{0,100})?$/.test(key.trim())) {
    throw new ConfigError("UMBRA_SSH_PUBLIC_KEY should be one OpenSSH public key line (ssh-ed25519 AAAA… comment)");
  }
  return key.trim();
}

function paddleBase(url: string | undefined): string | null {
  if (!url) return null;
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(url)) throw new ConfigError("PADDLE_API_BASE_URL should look like http://127.0.0.1:8789");
  return url;
}

function listKey(raw: string | undefined): string | null {
  if (!raw) return null;
  if (!/^[0-9a-f]{64}$/i.test(raw.trim())) throw new ConfigError("UMBRA_LIST_SIGNING_KEY should be 64 hex characters (node src/list-cli.ts keygen makes one)");
  return raw.trim();
}

function listCert(env: NodeJS.ProcessEnv): ListCert | null {
  const raw = env.UMBRA_LIST_CERT?.trim();
  if (!raw) return null;
  const seed = listKey(env.UMBRA_LIST_SIGNING_KEY);
  if (!seed) throw new ConfigError("UMBRA_LIST_CERT needs UMBRA_LIST_SIGNING_KEY: it's a certificate for that key");
  try {
    return checkListCert(JSON.parse(raw), signingKeyFromSeed(seed));
  } catch (e) {
    throw new ConfigError(`UMBRA_LIST_CERT: ${e instanceof SyntaxError ? "it isn't valid JSON" : e instanceof Error ? e.message : String(e)}`);
  }
}

function mirrors(raw: string | undefined): string[] {
  const list = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  for (const u of list) if (!/^https:\/\/\S+$/.test(u)) throw new ConfigError(`UMBRA_LIST_MIRRORS: "${u}" should be an https:// address`);
  return list;
}

/** UMBRA_LIST_TARGETS: [{"url", "region", "access_key_id", "secret_access_key"}, …] */
export function parseListTargets(json: string | undefined): ListTarget[] {
  if (!json?.trim()) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError("UMBRA_LIST_TARGETS isn't valid JSON");
  }
  if (!Array.isArray(raw)) throw new ConfigError("UMBRA_LIST_TARGETS must be a JSON array of buckets");
  return raw.map((t: Record<string, unknown>, i) => {
    const where = `UMBRA_LIST_TARGETS[${i}]`;
    const str = (k: string) => (typeof t?.[k] === "string" ? (t[k] as string).trim() : "");
    const url = str("url");
    if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[^\s?#]+$/.test(url)) throw new ConfigError(`${where}.url should be https://<endpoint>/<bucket>/<file>`);
    const region = str("region");
    if (!/^[a-z0-9-]{1,40}$/.test(region)) throw new ConfigError(`${where}.region should be the bucket's region, such as auto or us-east-1`);
    const accessKeyId = str("access_key_id");
    const secretAccessKey = str("secret_access_key");
    if (!accessKeyId || !secretAccessKey) throw new ConfigError(`${where} needs access_key_id and secret_access_key`);
    return { url, region, accessKeyId, secretAccessKey };
  });
}

function cdn(env: NodeJS.ProcessEnv): Config["cdn"] {
  const token = env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
  const zoneId = env.UMBRA_CDN_ZONE_ID?.trim() ?? "";
  const domain = env.UMBRA_CDN_DOMAIN?.trim().toLowerCase().replace(/\.$/, "") ?? "";
  if (!token && !zoneId && !domain) return null;
  if (!token || !zoneId || !domain) throw new ConfigError("CDN relays need all three: CLOUDFLARE_API_TOKEN, UMBRA_CDN_ZONE_ID and UMBRA_CDN_DOMAIN");
  if (!/^[0-9a-f]{32}$/.test(zoneId)) throw new ConfigError("UMBRA_CDN_ZONE_ID should be the zone's id (32 hex characters, on the zone's overview page)");
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) throw new ConfigError("UMBRA_CDN_DOMAIN should be a domain in that zone, like r.example.net");
  const baseUrl = env.CLOUDFLARE_API_BASE_URL?.trim() || null;
  if (baseUrl && !/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/.test(baseUrl)) throw new ConfigError("CLOUDFLARE_API_BASE_URL should look like http://127.0.0.1:8790");
  return { token, zoneId, domain, baseUrl };
}

function listTargets(env: NodeJS.ProcessEnv): ListTarget[] {
  const targets = parseListTargets(env.UMBRA_LIST_TARGETS);
  if (targets.length && !env.UMBRA_LIST_SIGNING_KEY) throw new ConfigError("UMBRA_LIST_TARGETS needs UMBRA_LIST_SIGNING_KEY: there's no list to publish without it");
  return targets;
}

function origins(raw: string | undefined): string[] {
  const list = (raw ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  for (const o of list) {
    if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(o)) throw new ConfigError(`UMBRA_CORS_ORIGINS: "${o}" isn't an origin like http://localhost:1420`);
  }
  return list;
}

/** Settings that point the API at stand-ins or open it to browsers: only with UMBRA_DEMO=1 */
const DEMO_ONLY = ["PADDLE_API_BASE_URL", "CLOUDFLARE_API_BASE_URL", "UMBRA_CORS_ORIGINS"];

function demo(env: NodeJS.ProcessEnv): boolean {
  const on = env.UMBRA_DEMO === "1";
  if (!on) {
    const set = DEMO_ONLY.filter((k) => env[k]);
    if (set.length) throw new ConfigError(`${set.join(", ")}: only for the local demo and tests (with UMBRA_DEMO=1). Remove ${set.length > 1 ? "them" : "it"} in production.`);
    return false;
  }
  // A reverse proxy in front means real customers: the demo's shortcuts must never be on there
  if (env.TRUST_PROXY === "1") throw new ConfigError("UMBRA_DEMO=1 is for the local demo and tests: it can't be combined with TRUST_PROXY=1");
  return true;
}

function adminAllow(raw: string | undefined): string[] {
  try {
    const list = parseAddressList(raw?.trim() ? raw : "loopback");
    if (!list.length) throw new AddressListError("it's empty");
    return list;
  } catch (e) {
    if (e instanceof AddressListError) throw new ConfigError(`UMBRA_ADMIN_ALLOW: ${e.message}`);
    throw e;
  }
}

function adminReadToken(env: NodeJS.ProcessEnv): string | null {
  if (!env.UMBRA_ADMIN_READ_TOKEN) return null;
  const token = secret(env, "UMBRA_ADMIN_READ_TOKEN");
  if (token === env.UMBRA_ADMIN_TOKEN) throw new ConfigError("UMBRA_ADMIN_READ_TOKEN must differ from UMBRA_ADMIN_TOKEN (it's the one that can only look)");
  return token;
}

function sha256(env: NodeJS.ProcessEnv, name: string): string | null {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return null;
  if (!/^[0-9a-f]{64}$/.test(raw)) throw new ConfigError(`${name} should be a SHA-256 in hex (64 characters; sha256sum prints it)`);
  return raw;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError("PORT must be a port number");
  return {
    demo: demo(env),
    adminAllow: adminAllow(env.UMBRA_ADMIN_ALLOW),
    adminReadToken: adminReadToken(env),
    installerSha256: sha256(env, "UMBRA_INSTALLER_SHA256"),
    promiseMaxDownDays: wholeNumber(env, "UMBRA_PROMISE_MAX_DOWN_DAYS", DEFAULT_MAX_DOWN_DAYS, 0, 31),
    groupFill: wholeNumber(env, "UMBRA_GROUP_FILL", 0, 0, 100_000),
    host: env.HOST || "127.0.0.1",
    port,
    dbPath: env.UMBRA_DB || "umbra.db",
    pepper: secret(env, "UMBRA_PEPPER"),
    adminToken: secret(env, "UMBRA_ADMIN_TOKEN"),
    paddleWebhookSecret: secret(env, "PADDLE_WEBHOOK_SECRET", 16),
    prices: parsePrices(env.UMBRA_PADDLE_PRICES),
    passes: parsePasses(env.UMBRA_PADDLE_PRICES),
    trustProxy: env.TRUST_PROXY === "1",
    paddleApiKey: env.PADDLE_API_KEY || null,
    paddleSandbox: env.PADDLE_SANDBOX === "1",
    paddleApiBase: paddleBase(env.PADDLE_API_BASE_URL),
    checkoutUrl: env.UMBRA_CHECKOUT_URL || "https://swiftakira.github.io/umbra/checkout/",
    // Next to the checkout page on the website, unless set
    linkUrl: env.UMBRA_LINK_URL || (env.UMBRA_CHECKOUT_URL || "https://swiftakira.github.io/umbra/checkout/").replace(/checkout\/?(\?.*)?$/, "link/") || null,
    discordWebhookUrl: discordWebhook(env.DISCORD_WEBHOOK_URL),
    publicUrl: publicUrl(env),
    installerUrl: env.UMBRA_INSTALLER_URL || "https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh",
    sshPublicKey: sshKey(env.UMBRA_SSH_PUBLIC_KEY),
    rotateHours: wholeNumber(env, "UMBRA_ROTATE_HOURS", 0, 0, 24 * 30),
    rotateOnBlock: env.UMBRA_ROTATE_ON_BLOCK !== "0",
    drainMinutes: wholeNumber(env, "UMBRA_DRAIN_MINUTES", 45, 0, 24 * 60),
    corsOrigins: origins(env.UMBRA_CORS_ORIGINS),
    listSigningKey: listKey(env.UMBRA_LIST_SIGNING_KEY),
    listCert: listCert(env),
    listMirrors: mirrors(env.UMBRA_LIST_MIRRORS),
    listTargets: listTargets(env),
    cdn: cdn(env),
  };
}
