/**
 * The account API (apps/api), as the app uses it. Requests go through the engine, so they
 * travel through the tunnel while connected (the only way to reach it from where it's blocked)
 * and directly otherwise.
 */
import type { HttpRequest, HttpResult } from "../engine";

export type PlanId = "penumbra" | "umbra" | "totality";
/** A trip pass shows up as this plan (one-off, no subscription) */
export type AccountPlanId = PlanId | "trip";
export type Billing = "month" | "year";

export interface DeviceInfo {
  id: string;
  name: string;
  platform: string;
  created_day: string;
  this_device?: boolean;
  /** Added with a code from another device (family, a friend), not with the account number */
  linked?: boolean;
}

export interface AccountSummary {
  account_id: string;
  plan: { id: AccountPlanId; name: string } | null;
  /** How the plan is billed, while it's active ("pass": a trip pass, which simply ends) */
  billing?: Billing | "pass" | null;
  /** True when the subscription can be managed in Paddle's portal */
  manage?: boolean;
  /**
   * False on a device that was added with a code: it uses the plan, but the account number,
   * billing, and adding or signing out other devices stay with the devices that signed in with
   * the number (the API refuses them here: "owner_only"). Older APIs don't say: then it's true.
   */
  owner?: boolean;
  active: boolean;
  access_until: string | null;
  device_limit: number;
  devices: DeviceInfo[];
  /** limit_bytes includes extra_bytes: the promise's extra data (this month's, and carried_bytes from last month's) */
  data: {
    month: string;
    used_bytes: number;
    limit_bytes: number | null;
    extra_bytes?: number;
    carried_bytes?: number;
    limit_reached: boolean;
    resets_on: string;
  };
  /**
   * The promise: how long Umbra didn't work for this account this month (minutes), the full days
   * of it, and what each such day brings: extra data (null: no data limit to raise) and free days
   */
  outage?: {
    month_minutes: number;
    down_days: number;
    /** The most down days a month that are made up for automatically (more needs Umbra's OK) */
    max_down_days?: number;
    extra_bytes_per_day: number | null;
    free_days_per_day: number;
    free_days_given: number;
  };
}

export interface CloudServer {
  id: string;
  name: string;
  premium: boolean;
  links: string[];
}

/** The API answered, with an error */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: Record<string, unknown> | null;

  constructor(status: number, code: string, data: Record<string, unknown> | null) {
    super(code);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** The API couldn't be reached at all (blocked, offline, wrong address) */
export class NetworkError extends Error {}

export type Transport = (req: HttpRequest) => Promise<HttpResult>;

export function accountApi(baseUrl: string, transport: Transport, token: () => string | null = () => null) {
  const base = baseUrl.replace(/\/+$/, "");

  async function call<T>(method: NonNullable<HttpRequest["method"]>, path: string, body?: unknown, auth = true): Promise<T> {
    if (!base) throw new NetworkError("No Umbra Cloud address is set");
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const t = auth ? token() : null;
    if (t) headers.authorization = `Bearer ${t}`;
    let res: HttpResult;
    try {
      res = await transport({ url: base + path, method, headers, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs: 15_000 });
    } catch (e) {
      throw new NetworkError(e instanceof Error ? e.message : String(e));
    }
    let data: Record<string, unknown> | null = null;
    try {
      data = res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `http_${res.status}`, data);
    }
    return data as T;
  }

  return {
    createAccount: () => call<{ account_number: string }>("POST", "/v1/accounts", undefined, false),
    login: (accountNumber: string, deviceName: string, platform: string, replaceDeviceId?: string) =>
      call<{ device_token: string; device: DeviceInfo; account: AccountSummary }>(
        "POST",
        "/v1/login",
        { account_number: accountNumber, device_name: deviceName, platform, ...(replaceDeviceId ? { replace_device_id: replaceDeviceId } : {}) },
        false,
      ),
    account: () => call<AccountSummary>("GET", "/v1/account"),
    servers: () =>
      call<{
        refresh_after: number;
        servers: CloudServer[];
        backup?: { key: string | null } | null;
        crackdown?: unknown;
        device?: { uuid: string; hy2_password: string };
      }>("GET", "/v1/servers"),
    removeDevice: (id: string) => call<null>("DELETE", `/v1/devices/${encodeURIComponent(id)}`),
    // PUT, not PATCH: Android's built-in HTTP client (used while not connected) can't send PATCH
    renameDevice: (id: string, name: string) => call<{ ok: boolean }>("PUT", `/v1/devices/${encodeURIComponent(id)}`, { name }),
    /** A short code another device can be added with (family, a new phone) */
    linkCode: () => call<{ code: string; expires_at: string; url: string | null }>("POST", "/v1/account/link"),
    /** Adds this device with such a code, instead of the account number */
    link: (code: string, deviceName: string, platform: string, replaceDeviceId?: string) =>
      call<{ device_token: string; device: DeviceInfo; account: AccountSummary }>(
        "POST",
        "/v1/link",
        { code, device_name: deviceName, platform, ...(replaceDeviceId ? { replace_device_id: replaceDeviceId } : {}) },
        false,
      ),
    newNumber: () => call<{ account_number: string }>("POST", "/v1/account/number"),
    checkout: (plan: PlanId, billing: Billing) =>
      call<{ price_id: string; url: string }>("GET", `/v1/checkout?plan=${encodeURIComponent(plan)}&billing=${encodeURIComponent(billing)}`),
    recover: (email: string, invoiceNumber: string) =>
      call<{ account_number: string }>("POST", "/v1/recover", { email, invoice_number: invoiceNumber }, false),
    portal: () => call<{ url: string }>("POST", "/v1/account/portal"),
    /** A trip pass (days: 7, 14 or 30): one payment, no subscription */
    checkoutPass: (days: number) => call<{ price_id: string; url: string }>("GET", `/v1/checkout?pass=${days}`),
    changePlan: (plan: PlanId, billing: Billing) => call<{ ok: boolean }>("POST", "/v1/account/plan", { plan, billing }),
    reportUnreachable: (serverId: string) => call<{ ok: boolean }>("POST", `/v1/servers/${encodeURIComponent(serverId)}/unreachable`),
    reportOutage: (days: Record<string, number>) => call<{ ok: boolean; month_minutes: number }>("POST", "/v1/account/outage", { days }),
  };
}

export type AccountApi = ReturnType<typeof accountApi>;

/** "1234567890123456" or partial input → "1234 5678 9012 3456" (digits only, at most 16) */
export function formatAccountNumber(input: string): string {
  return input
    .replace(/\D/g, "")
    .slice(0, 16)
    .replace(/(\d{4})(?=\d)/g, "$1 ");
}

export const isCompleteNumber = (input: string) => input.replace(/\D/g, "").length === 16;

/** "1234 5678 9012 3456" → "•••• •••• •••• 3456" */
export const maskAccountNumber = (n: string) => `•••• •••• •••• ${n.replace(/\D/g, "").slice(-4)}`;

/** What to tell people when something went wrong, in plain words */
export function describeError(e: unknown): string {
  if (e instanceof NetworkError) {
    return "Couldn't reach Umbra Cloud. If you're somewhere that blocks VPNs, connect to a server first, or try again in a moment.";
  }
  if (e instanceof ApiError) {
    switch (e.code) {
      case "wrong_account_number":
        return "There's no account with that number. Check the digits and try again.";
      case "subscribed":
        return "You already have a subscription: it covers your trips too.";
      case "wrong_code":
        return "That code doesn't work. Codes last 10 minutes and work once: get a new one on the other device.";
      case "invalid_code":
        return "A code is 8 letters and digits, like K7PQ-4XMZ.";
      case "invalid_account_number":
        return "An account number has 16 digits.";
      case "slow_down":
        return "Too many tries in a row. Wait a few minutes, then try again.";
      case "signed_out":
        return "This device was signed out. Sign in again with your account number.";
      case "owner_only":
        return "Only a device that signed in with the account number can do this. Ask whoever added this device.";
      case "payment_required":
        return "There's no active plan on this account.";
      case "data_limit_reached":
        return `You've used this month's data${typeof e.data?.resets_on === "string" ? `; it resets on ${e.data.resets_on}` : ""}.`;
      case "no_servers":
        return "No servers are free right now. Try again in a few minutes.";
      case "no_match":
        return "That invoice number and email don't match a payment.";
      case "not_available":
        return "This isn't available right now.";
      case "same_plan":
        return "That's already your plan.";
      case "no_subscription":
        return "There's no subscription on this account to change.";
      case "paddle_error":
        return "The payment provider didn't accept that right now. Try again in a few minutes, or use Manage subscription.";
      case "bad_request":
        return "Check what you entered and try again.";
      default:
        return `Something went wrong (${e.status}). Try again in a moment.`;
    }
  }
  return e instanceof Error ? e.message : String(e);
}
