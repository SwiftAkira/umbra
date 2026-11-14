/**
 * Paddle Billing webhooks.
 *
 * Paddle signs every notification: Paddle-Signature: ts=<unix seconds>;h1=<hex HMAC-SHA256
 * of "<ts>:<raw body>" with the destination's secret key>. There can be several h1 values
 * while a secret is being rotated. Old timestamps are refused so a captured request can't
 * be replayed later.
 *
 * Checkout passes custom_data {account_id} so the first event can be tied to an account;
 * after that the subscription id is enough. That account id is whatever the buyer's browser
 * sent, so it only ever starts something on an account: the webhook handler (app.ts) doesn't let
 * a payment from someone else change an account that's already paid for.
 *
 * Money that goes back (adjustment.*: an approved refund, a chargeback) takes a trip pass's days
 * back and ends a charged-back subscription's access; see moneyBack.
 */
import { createHmac } from "node:crypto";
import type { Billing, Config } from "./config.ts";
import type { PlanId } from "./plans.ts";
import { safeEqual } from "./secrets.ts";

/** A renewal that's late (card declined, bank delay) keeps working this long */
export const GRACE_SECONDS = 3 * 24 * 3600;
const TOLERANCE_SECONDS = 5 * 60;

export function verifyPaddleSignature(secret: string, header: string | undefined, rawBody: string, nowSeconds: number): boolean {
  if (!header) return false;
  let ts = "";
  const sigs: string[] = [];
  for (const part of header.split(";")) {
    const [k, v] = part.split("=", 2).map((x) => x.trim());
    if (k === "ts" && v) ts = v;
    else if (k === "h1" && v) sigs.push(v.toLowerCase());
  }
  const t = Number(ts);
  if (!/^\d+$/.test(ts) || !sigs.length || Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;
  const want = createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest("hex");
  return sigs.some((s) => safeEqual(s, want));
}

export interface PaddleEvent {
  eventId: string;
  eventType: string;
  occurredAt: number;
  data: Record<string, unknown>;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const seconds = (iso: unknown): number | null => {
  if (typeof iso !== "string") return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

export function parsePaddleEvent(raw: string): PaddleEvent | null {
  let doc: Record<string, unknown> | null;
  try {
    doc = obj(JSON.parse(raw));
  } catch {
    return null;
  }
  const occurredAt = seconds(doc?.occurred_at);
  const data = obj(doc?.data);
  if (typeof doc?.event_id !== "string" || typeof doc.event_type !== "string" || occurredAt === null || !data) return null;
  return { eventId: doc.event_id, eventType: doc.event_type, occurredAt, data };
}

export interface SubscriptionChange {
  subscriptionId: string;
  customerId: string | null;
  /** From custom_data, set at checkout */
  accountId: string | null;
  plan: PlanId | null;
  billing: Billing | null;
  accessUntil: number;
  eventAt: number;
}

export interface PassPurchase {
  transactionId: string;
  customerId: string | null;
  accountId: string | null;
  days: number;
  eventAt: number;
}

/** A trip pass bought: a completed one-off transaction (no subscription) for a pass price */
export function passPurchase(e: PaddleEvent, passes: Map<string, number>): PassPurchase | null {
  if (e.eventType !== "transaction.completed") return null;
  const d = e.data;
  if (typeof d.id !== "string" || d.subscription_id) return null;
  const items = Array.isArray(d.items) ? d.items : [];
  const priceId = obj(obj(items[0])?.price)?.id ?? obj(items[0])?.price_id;
  const days = typeof priceId === "string" ? passes.get(priceId) : undefined;
  if (!days) return null;
  // Two of the same pass in one purchase: twice the days (they paid for them)
  const q = obj(items[0])?.quantity;
  const quantity = typeof q === "number" && Number.isInteger(q) && q >= 1 && q <= 12 ? q : 1;
  const accountId = obj(d.custom_data)?.account_id;
  return {
    transactionId: d.id,
    customerId: typeof d.customer_id === "string" ? d.customer_id : null,
    accountId: typeof accountId === "string" ? accountId : null,
    days: days * quantity,
    eventAt: e.occurredAt,
  };
}

export interface MoneyBack {
  adjustmentId: string;
  /** The payment the money went back for */
  transactionId: string;
  subscriptionId: string | null;
  customerId: string | null;
  action: "refund" | "chargeback";
  /** All of the payment, not part of it */
  full: boolean;
  eventAt: number;
}

/**
 * Money that went back to a customer: a refund once Paddle has approved it, or a chargeback
 * (the bank took it back). Null for anything else an adjustment can be: credits, refunds still
 * waiting for approval or rejected, chargeback warnings and reversals.
 */
export function moneyBack(e: PaddleEvent): MoneyBack | null {
  if (e.eventType !== "adjustment.created" && e.eventType !== "adjustment.updated") return null;
  const d = e.data;
  if (typeof d.id !== "string" || typeof d.transaction_id !== "string") return null;
  if ((d.action !== "refund" && d.action !== "chargeback") || d.status !== "approved") return null;
  const items = (Array.isArray(d.items) ? d.items : []).map(obj);
  return {
    adjustmentId: d.id,
    transactionId: d.transaction_id,
    subscriptionId: typeof d.subscription_id === "string" ? d.subscription_id : null,
    customerId: typeof d.customer_id === "string" ? d.customer_id : null,
    action: d.action,
    // Newer API versions say it on the adjustment; older ones only per item
    full: d.type === "full" || ((d.type === undefined || d.type === null) && items.length > 0 && items.every((i) => i?.type === "full")),
    eventAt: e.occurredAt,
  };
}

/** What a subscription.* event means for the account; null for anything else */
export function subscriptionChange(e: PaddleEvent, prices: Config["prices"]): SubscriptionChange | null {
  if (!e.eventType.startsWith("subscription.")) return null;
  const d = e.data;
  if (typeof d.id !== "string") return null;
  const items = Array.isArray(d.items) ? d.items : [];
  const priceId = obj(obj(items[0])?.price)?.id;
  const price = typeof priceId === "string" ? prices.get(priceId) : undefined;
  const periodEnd = seconds(obj(d.current_billing_period)?.ends_at);
  const accountId = obj(d.custom_data)?.account_id;
  // Paying (or a renewal being retried): until the period ends, plus grace. Paused or
  // canceled: access ends now. Paddle sends "canceled" when the subscription actually ends.
  const paying = d.status === "active" || d.status === "trialing" || d.status === "past_due";
  return {
    subscriptionId: d.id,
    customerId: typeof d.customer_id === "string" ? d.customer_id : null,
    accountId: typeof accountId === "string" ? accountId : null,
    plan: price?.plan ?? null,
    billing: price?.billing ?? null,
    accessUntil: paying ? (periodEnd ?? e.occurredAt) + GRACE_SECONDS : e.occurredAt,
    eventAt: e.occurredAt,
  };
}
