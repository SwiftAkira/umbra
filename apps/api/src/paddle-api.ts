/**
 * The few calls to Paddle's API the service needs. We never store a customer's email, but Paddle
 * has it, so "the invoice number from your receipt + the email you paid with" can be checked
 * against Paddle's own records; and customers manage their subscription in Paddle's portal.
 *
 *   GET   /transactions?invoice_number=…        which subscription, customer and account a receipt belongs to
 *   GET   /customers/{id}                       that customer's email
 *   POST  /customers/{id}/portal-sessions       a signed-in link to Paddle's customer portal
 *   PATCH /subscriptions/{id}                   another plan (prorated now)
 *
 * The API key needs: transaction.read, customer.read, customer_portal_session.write and
 * subscription.write.
 */
export interface ReceiptMatch {
  customerId: string | null;
  subscriptionId: string | null;
  /** custom_data.account_id, as set at checkout */
  accountId: string | null;
}

export interface PaddleApi {
  transactionByInvoice(invoiceNumber: string): Promise<ReceiptMatch | null>;
  customerEmail(customerId: string): Promise<string | null>;
  /** A link that signs the customer in to Paddle's portal (cancel, payment method, invoices) */
  portalUrl(customerId: string, subscriptionId: string | null): Promise<string | null>;
  /** Moves the subscription to another price, prorated immediately; Paddle then sends subscription.updated */
  changePrice(subscriptionId: string, priceId: string): Promise<void>;
}

/** Paddle refused (its error code, e.g. subscription_locked_pending_changes) */
export class PaddleApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`Paddle API: HTTP ${status} ${code}`);
    this.status = status;
    this.code = code;
  }
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

const ID = /^[a-z]{3,4}_[a-z0-9]{8,64}$/;

/** `baseUrl` replaces Paddle's address (only for the local demo's stand-in) */
export function paddleApi(apiKey: string, sandbox: boolean, fetchImpl: typeof fetch = fetch, baseUrl: string | null = null): PaddleApi {
  const base = baseUrl ?? (sandbox ? "https://sandbox-api.paddle.com" : "https://api.paddle.com");
  async function call(method: string, path: string, body?: unknown): Promise<Record<string, unknown> | null> {
    const res = await fetchImpl(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404 && method === "GET") return null;
    if (!res.ok) {
      const err = obj(obj(await res.json().catch(() => null))?.error);
      throw new PaddleApiError(res.status, strOrNull(err?.code) ?? "unknown");
    }
    return obj(await res.json().catch(() => null));
  }
  const get = (path: string) => call("GET", path);
  return {
    async transactionByInvoice(invoiceNumber) {
      const doc = await get(`/transactions?invoice_number=${encodeURIComponent(invoiceNumber)}&per_page=1`);
      const list = Array.isArray(doc?.data) ? doc.data : [];
      const t = obj(list[0]);
      if (!t || t.invoice_number !== invoiceNumber) return null;
      return {
        customerId: strOrNull(t.customer_id),
        subscriptionId: strOrNull(t.subscription_id),
        accountId: strOrNull(obj(t.custom_data)?.account_id),
      };
    },
    async customerEmail(customerId) {
      if (!/^ctm_[a-z0-9]{8,64}$/.test(customerId)) return null;
      const doc = await get(`/customers/${customerId}`);
      return strOrNull(obj(doc?.data)?.email);
    },
    async portalUrl(customerId, subscriptionId) {
      if (!ID.test(customerId) || (subscriptionId !== null && !ID.test(subscriptionId))) return null;
      const doc = await call("POST", `/customers/${customerId}/portal-sessions`, { subscription_ids: subscriptionId ? [subscriptionId] : [] });
      const urls = obj(obj(doc?.data)?.urls);
      const sub = obj((Array.isArray(urls?.subscriptions) ? urls.subscriptions : [])[0]);
      return strOrNull(sub?.view_subscription) ?? strOrNull(obj(urls?.general)?.overview);
    },
    async changePrice(subscriptionId, priceId) {
      if (!ID.test(subscriptionId) || !ID.test(priceId)) throw new PaddleApiError(400, "invalid_id");
      await call("PATCH", `/subscriptions/${subscriptionId}`, {
        items: [{ price_id: priceId, quantity: 1 }],
        proration_billing_mode: "prorated_immediately",
      });
    },
  };
}
