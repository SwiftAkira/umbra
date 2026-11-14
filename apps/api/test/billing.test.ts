import { describe, expect, it } from "vitest";
import { paddleApi, PaddleApiError, type PaddleApi } from "../src/paddle-api.ts";
import { harness } from "./harness.ts";

/** A stand-in for Paddle that records what it was asked */
function fakePaddle(fail?: string) {
  const asked: { portal: [string, string | null][]; changes: [string, string][] } = { portal: [], changes: [] };
  const api: PaddleApi = {
    transactionByInvoice: async () => null,
    customerEmail: async () => null,
    portalUrl: async (customer, subscription) => {
      asked.portal.push([customer, subscription]);
      return `https://customer-portal.paddle.com/cpl_x?action=view_subscription&subscription_id=${subscription}&token=pga_x`;
    },
    changePrice: async (subscription, price) => {
      if (fail) throw new PaddleApiError(400, fail);
      asked.changes.push([subscription, price]);
    },
    nextBilledAt: async () => null,
    postponeBilling: async () => undefined,
  };
  return { api, asked };
}

describe("managing the subscription", () => {
  it("opens Paddle's portal for the account's own subscription", async () => {
    const { api, asked } = fakePaddle();
    const t = harness({ paddle: api });
    const c = await t.customer();
    const r = await t.call("POST", "/v1/account/portal", { token: c.token });
    expect(r.status).toBe(200);
    expect(r.json.url).toContain("customer-portal.paddle.com");
    expect(asked.portal).toEqual([["ctm_1", "sub_1"]]);
    expect((await t.call("GET", "/v1/account", { token: c.token })).json).toMatchObject({ manage: true, billing: "month" });
  });

  it("says when there's nothing to manage", async () => {
    const t = harness({ paddle: fakePaddle().api });
    const number = (await t.call("POST", "/v1/accounts")).json.account_number;
    const unpaid = (await t.call("POST", "/v1/login", { body: { account_number: number } })).json.device_token;
    expect((await t.call("POST", "/v1/account/portal", { token: unpaid })).status).toBe(404);
    expect((await t.call("GET", "/v1/account", { token: unpaid })).json.manage).toBe(false);
    const off = harness();
    const c = await off.customer();
    expect((await off.call("POST", "/v1/account/portal", { token: c.token })).status).toBe(503);
    expect((await off.call("GET", "/v1/account", { token: c.token })).json.manage).toBe(false);
  });
});

describe("changing plans", () => {
  it("asks Paddle to switch the price; Paddle's notification then switches the plan", async () => {
    const { api, asked } = fakePaddle();
    const t = harness({ paddle: api });
    const c = await t.customer(); // umbra, monthly
    expect((await t.call("POST", "/v1/account/plan", { token: c.token, body: { plan: "umbra", billing: "month" } })).json.error).toBe("same_plan");
    const r = await t.call("POST", "/v1/account/plan", { token: c.token, body: { plan: "umbra", billing: "year" } });
    expect(r.status).toBe(202);
    expect(asked.changes).toEqual([["sub_1", "pri_umbra_y"]]);
    // nothing changes here until Paddle confirms
    expect((await t.call("GET", "/v1/account", { token: c.token })).json).toMatchObject({ plan: { id: "umbra" }, billing: "month" });
    t.clock += 1000;
    await t.pay(c.accountId, "sub_1", "pri_umbra_y", "subscription.updated");
    expect((await t.call("GET", "/v1/account", { token: c.token })).json).toMatchObject({ plan: { id: "umbra" }, billing: "year" });

    expect((await t.call("POST", "/v1/account/plan", { token: c.token, body: { plan: "penumbra", billing: "month" } })).status).toBe(202);
    t.clock += 1000;
    await t.pay(c.accountId, "sub_1", "pri_penumbra_m", "subscription.updated");
    expect((await t.call("GET", "/v1/account", { token: c.token })).json).toMatchObject({ plan: { id: "penumbra" }, billing: "month", device_limit: 2 });
  });

  it("refuses unknown plans, accounts without a subscription, and passes on Paddle's refusal", async () => {
    const failing = harness({ paddle: fakePaddle("subscription_locked_pending_changes").api });
    const c = await failing.customer();
    expect((await failing.call("POST", "/v1/account/plan", { token: c.token, body: { plan: "gold", billing: "month" } })).status).toBe(400);
    const r = await failing.call("POST", "/v1/account/plan", { token: c.token, body: { plan: "totality", billing: "year" } });
    expect(r).toMatchObject({ status: 502, json: { error: "paddle_error", code: "subscription_locked_pending_changes" } });
    const number = (await failing.call("POST", "/v1/accounts")).json.account_number;
    const unpaid = (await failing.call("POST", "/v1/login", { body: { account_number: number } })).json.device_token;
    expect((await failing.call("POST", "/v1/account/plan", { token: unpaid, body: { plan: "umbra", billing: "month" } })).status).toBe(404);
    expect((await failing.call("POST", "/v1/account/plan", { body: { plan: "umbra", billing: "month" } })).status).toBe(401);
  });

  it("limits how often billing can be touched", async () => {
    const t = harness({ paddle: fakePaddle().api });
    const c = await t.customer();
    for (let i = 0; i < 10; i++) await t.call("POST", "/v1/account/portal", { token: c.token });
    expect((await t.call("POST", "/v1/account/portal", { token: c.token })).status).toBe(429);
  });
});

describe("Paddle API client", () => {
  function recordingFetch(status: number, answer: unknown) {
    const seen: { url: string; method: string; body: unknown; auth: string | null }[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(answer), { status });
    }) as typeof fetch;
    return { f, seen };
  }
  const sub = "sub_01h04vsc0qhwtsbsxh3422wjs4";
  const ctm = "ctm_01gysfvfy7vqhpzkq8rjmrq7an";

  it("creates portal sessions and changes prices the way Paddle's API documents", async () => {
    const portal = recordingFetch(201, {
      data: { urls: { general: { overview: "https://customer-portal.paddle.com/o" }, subscriptions: [{ id: sub, view_subscription: "https://customer-portal.paddle.com/v" }] } },
    });
    expect(await paddleApi("pdl_key", true, portal.f).portalUrl(ctm, sub)).toBe("https://customer-portal.paddle.com/v");
    expect(portal.seen[0]).toEqual({
      url: `https://sandbox-api.paddle.com/customers/${ctm}/portal-sessions`,
      method: "POST",
      body: { subscription_ids: [sub] },
      auth: "Bearer pdl_key",
    });
    const change = recordingFetch(200, { data: { id: sub } });
    await paddleApi("pdl_key", false, change.f).changePrice(sub, "pri_01gsz8x8sawmvhz1pv30nge1ke");
    expect(change.seen[0]).toMatchObject({
      url: `https://api.paddle.com/subscriptions/${sub}`,
      method: "PATCH",
      body: { items: [{ price_id: "pri_01gsz8x8sawmvhz1pv30nge1ke", quantity: 1 }], proration_billing_mode: "prorated_immediately" },
    });
  });

  it("reads Paddle's error codes and refuses odd ids", async () => {
    const refused = recordingFetch(400, { error: { type: "request_error", code: "subscription_update_when_past_due", detail: "…" } });
    const err = await paddleApi("k", false, refused.f).changePrice(sub, "pri_01gsz8x8sawmvhz1pv30nge1ke").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaddleApiError);
    expect(err).toMatchObject({ status: 400, code: "subscription_update_when_past_due" });
    const nothing = recordingFetch(200, {});
    expect(await paddleApi("k", false, nothing.f).portalUrl("ctm_../../x", null)).toBeNull();
    expect(nothing.seen).toHaveLength(0);
    const local = recordingFetch(200, { data: { urls: { general: { overview: "http://127.0.0.1:8789/portal" } } } });
    expect(await paddleApi("k", false, local.f, "http://127.0.0.1:8789").portalUrl(ctm, null)).toBe("http://127.0.0.1:8789/portal");
    expect(local.seen[0]!.url).toBe(`http://127.0.0.1:8789/customers/${ctm}/portal-sessions`);
  });
});
