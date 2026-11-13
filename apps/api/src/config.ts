/**
 * Settings, all from the environment. Secrets never have defaults: the API refuses
 * to start without them rather than run with a guessable one.
 */
import type { PlanId } from "./plans.ts";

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
  /** Paddle notification destination's secret key, for the webhook signature */
  paddleWebhookSecret: string;
  /** Paddle price id for each plan and billing period, and the reverse */
  prices: Map<string, { plan: PlanId; billing: Billing }>;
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
  /** The website's checkout page (apps/web/checkout), which opens Paddle's checkout */
  checkoutUrl: string;
  /** Optional Discord incoming webhook for fleet alerts (a server that stopped checking in) */
  discordWebhookUrl: string | null;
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
    const [plan, billing] = String(value).split(":");
    if (!plan || !PLAN_IDS.has(plan) || (billing !== "month" && billing !== "year")) {
      throw new ConfigError(`UMBRA_PADDLE_PRICES: "${priceId}" should map to "<plan>:month" or "<plan>:year"`);
    }
    prices.set(priceId, { plan: plan as PlanId, billing });
  }
  return prices;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError("PORT must be a port number");
  return {
    host: env.HOST || "127.0.0.1",
    port,
    dbPath: env.UMBRA_DB || "umbra.db",
    pepper: secret(env, "UMBRA_PEPPER"),
    adminToken: secret(env, "UMBRA_ADMIN_TOKEN"),
    paddleWebhookSecret: secret(env, "PADDLE_WEBHOOK_SECRET", 16),
    prices: parsePrices(env.UMBRA_PADDLE_PRICES),
    trustProxy: env.TRUST_PROXY === "1",
    paddleApiKey: env.PADDLE_API_KEY || null,
    paddleSandbox: env.PADDLE_SANDBOX === "1",
    checkoutUrl: env.UMBRA_CHECKOUT_URL || "https://swiftakira.github.io/umbra/checkout/",
    discordWebhookUrl: discordWebhook(env.DISCORD_WEBHOOK_URL),
  };
}
