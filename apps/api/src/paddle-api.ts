/**
 * The few calls to Paddle's API the service needs, for account recovery only: we never store a
 * customer's email, but Paddle has it, so "the invoice number from your receipt + the email you
 * paid with" can be checked against Paddle's own records.
 *
 *   GET /transactions?invoice_number=…   which subscription, customer and account a receipt belongs to
 *   GET /customers/{id}                  that customer's email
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
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function paddleApi(apiKey: string, sandbox: boolean, fetchImpl: typeof fetch = fetch): PaddleApi {
  const base = sandbox ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  async function get(path: string): Promise<Record<string, unknown> | null> {
    const res = await fetchImpl(base + path, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Paddle API ${path.split("?")[0]}: HTTP ${res.status}`);
    return obj(await res.json());
  }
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
  };
}
