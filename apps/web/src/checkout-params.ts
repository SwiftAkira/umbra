/**
 * What the checkout page needs, from its link and its build settings. Kept free of the DOM so
 * it can be tested.
 *
 * The app opens /checkout/?price=<Paddle price id>&account=<account id>&plan=<plan>&billing=<period>,
 * with the price and account it got from the account API (GET /v1/checkout). The account id is
 * not the account number: it only says whose subscription this is, so nothing secret is in the link.
 */
export type PlanId = "penumbra" | "umbra" | "totality";
export type Billing = "month" | "year";

export interface CheckoutLink {
  priceId: string;
  accountId: string;
  plan: PlanId | null;
  billing: Billing | null;
}

export type CheckoutLinkResult = { ok: true; link: CheckoutLink } | { ok: false; reason: "missing" | "invalid" };

const PRICE = /^pri_[a-z0-9]{26}$/;
const ACCOUNT = /^acc_[0-9a-f]{24}$/;

export function readCheckoutLink(search: string): CheckoutLinkResult {
  const q = new URLSearchParams(search);
  const priceId = q.get("price") ?? "";
  const accountId = q.get("account") ?? "";
  if (!priceId && !accountId) return { ok: false, reason: "missing" };
  if (!PRICE.test(priceId) || !ACCOUNT.test(accountId)) return { ok: false, reason: "invalid" };
  const plan = q.get("plan");
  const billing = q.get("billing");
  return {
    ok: true,
    link: {
      priceId,
      accountId,
      plan: plan === "penumbra" || plan === "umbra" || plan === "totality" ? plan : null,
      billing: billing === "month" || billing === "year" ? billing : null,
    },
  };
}

/** Paddle client-side tokens say which environment they're for: test_… sandbox, live_… production */
export function paddleEnvironment(token: string | undefined): "sandbox" | "production" | null {
  if (!token) return null;
  if (/^test_[A-Za-z0-9]{10,}$/.test(token)) return "sandbox";
  if (/^live_[A-Za-z0-9]{10,}$/.test(token)) return "production";
  return null;
}

export interface PlanInfo {
  name: string;
  tagline: string;
  month: string;
  year: string;
  features: string[];
}

/** For showing what's being bought; the real price, in the buyer's currency, comes from Paddle */
export const PLANS: Record<PlanId, PlanInfo> = {
  penumbra: {
    name: "Penumbra",
    tagline: "Messaging, maps and browsing on a trip",
    month: "€4.99",
    year: "€39.99",
    features: ["30 GB a month", "Shared servers", "2 devices", "All three disguises, automatic failover"],
  },
  umbra: {
    name: "Umbra",
    tagline: "Everyday use: social media, video, work",
    month: "€9.99",
    year: "€69.99",
    features: ["200 GB a month", "Full-speed servers", "5 devices", "Turbo Hop (port hopping)"],
  },
  totality: {
    name: "Totality",
    tagline: "Video calls and streaming, fast in the Chinese evening",
    month: "€19.99",
    year: "€149.99",
    features: ["Unlimited (fair use)", "Premium routes into China", "10 devices", "Priority support"],
  },
};
