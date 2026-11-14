import { describe, expect, it } from "vitest";
import { ConfigError, parsePasses } from "../src/config.ts";
import type { PaddleApi } from "../src/paddle-api.ts";
import { harness } from "./harness.ts";

const DAY = 86400;

describe("trip passes (one-off, no subscription)", () => {
  // Enough of Paddle's API for "manage" (the portal) to be offered at all
  const paddle: PaddleApi = {
    transactionByInvoice: async () => null,
    customerEmail: async () => null,
    portalUrl: async () => "https://customer-portal.paddle.com/x",
    changePrice: async () => undefined,
    nextBilledAt: async () => null,
    postponeBilling: async () => undefined,
  };

  async function setup() {
    const t = harness({ paddle });
    await t.server("s1");
    await t.server("p1", { premium: true, host: "203.0.113.9" });
    const number = (await t.call("POST", "/v1/accounts")).json.account_number;
    const l = await t.call("POST", "/v1/login", { body: { account_number: number, device_name: "Phone", platform: "ios" } });
    return { t, token: l.json.device_token as string, accountId: l.json.account.account_id as string };
  }

  it("give a week of access, premium routes included, and nothing to renew or manage", async () => {
    const { t, token, accountId } = await setup();
    const checkout = await t.call("GET", "/v1/checkout?pass=7", { token });
    expect(checkout.json.price_id).toBe("pri_pass_7");
    expect(Object.fromEntries(new URLSearchParams(new URL(checkout.json.url).hash.slice(1)))).toEqual({ price: "pri_pass_7", account: accountId, plan: "trip", billing: "pass", days: "7" });
    expect((await t.call("GET", "/v1/checkout?pass=3", { token })).status).toBe(404);

    await t.buyPass(accountId);
    const a = (await t.call("GET", "/v1/account", { token })).json;
    expect(a).toMatchObject({ active: true, plan: { id: "trip", name: "Trip pass" }, billing: "pass", manage: false, device_limit: 5 });
    expect(Date.parse(a.access_until) / 1000).toBe(t.nowSec() + 7 * DAY);
    expect((await t.listed(token)).sort()).toEqual(["p1", "s1"]); // the fastest routes into China too
    // Nothing to switch: a pass isn't a subscription
    expect((await t.call("POST", "/v1/account/plan", { token, body: { plan: "umbra", billing: "month" } })).json.error).toBe("no_subscription");
  });

  it("add up: another pass starts when the running one ends", async () => {
    const { t, token, accountId } = await setup();
    await t.buyPass(accountId, "pri_pass_7");
    t.clock += 3 * DAY * 1000;
    await t.buyPass(accountId, "pri_pass_14");
    const until = Date.parse((await t.call("GET", "/v1/account", { token })).json.access_until) / 1000;
    expect(until).toBe(t.nowSec() - 3 * DAY + 7 * DAY + 14 * DAY);
  });

  it("just end: no grace, no servers after", async () => {
    const { t, token, accountId } = await setup();
    await t.buyPass(accountId);
    t.clock += (7 * DAY + 60) * 1000;
    expect((await t.call("GET", "/v1/servers", { token })).status).toBe(402);
    // A new one starts from now, not from when the old one ended
    await t.buyPass(accountId);
    expect(Date.parse((await t.call("GET", "/v1/account", { token })).json.access_until) / 1000).toBe(t.nowSec() + 7 * DAY);
  });

  it("aren't sold over a running subscription, and a stray one is flagged for a refund", async () => {
    const { t, token, accountId } = await setup();
    await t.pay(accountId, "sub_1");
    expect((await t.call("GET", "/v1/checkout?pass=7", { token })).json.error).toBe("subscribed");
    const before = (await t.call("GET", "/v1/account", { token })).json;
    await t.buyPass(accountId, "pri_pass_7", "txn_stray");
    expect((await t.call("GET", "/v1/account", { token })).json).toMatchObject({ plan: before.plan, billing: "month", access_until: before.access_until });
    expect(t.sent).toContain(`💳 Account ${accountId} bought a 7-day trip pass while subscribed: refund it in Paddle (txn_stray)`);
  });

  it("can be followed by a subscription", async () => {
    const { t, token, accountId } = await setup();
    await t.buyPass(accountId);
    await t.pay(accountId, "sub_9", "pri_umbra_y");
    expect((await t.call("GET", "/v1/account", { token })).json).toMatchObject({ plan: { id: "umbra" }, billing: "year", manage: true });
  });

  it("are set up as one-off Paddle prices: pass:7, pass:14 or pass:30", () => {
    expect([...parsePasses(JSON.stringify({ pri_a: "pass:7", pri_b: "umbra:month", pri_c: "pass:30" }))]).toEqual([
      ["pri_a", 7],
      ["pri_c", 30],
    ]);
    expect(() => parsePasses(JSON.stringify({ pri_a: "pass:10" }))).toThrow(ConfigError);
  });
});
