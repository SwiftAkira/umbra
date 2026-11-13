import { describe, expect, it } from "vitest";
import { PROMISE_MINUTES } from "../src/app.ts";
import { ADMIN, harness } from "./harness.ts";

describe("the promise (a day down = that month free)", () => {
  async function setup() {
    const t = harness();
    await t.server("s1");
    const c = await t.customer();
    const report = (days: Record<string, unknown>, token = c.token) => t.call("POST", "/v1/account/outage", { token, body: { days } });
    return { t, c, report };
  }

  it("keeps each day's minutes (the most any device saw) and shows the month on the account", async () => {
    const { t, c, report } = await setup();
    expect((await t.call("GET", "/v1/account", { token: c.token })).json.outage).toEqual({ month_minutes: 0, promise_minutes: PROMISE_MINUTES, qualifies: false });
    expect((await report({ "2026-11-12": 90, "2026-11-13": 30 })).json).toEqual({ ok: true, month_minutes: 120 });
    // Another device of the same account saw less of the 12th, more of the 13th
    const l = await t.call("POST", "/v1/login", { body: { account_number: c.number, device_name: "Laptop", platform: "macos" } });
    expect(l.json.device_token).toMatch(/^umb_/);
    expect((await report({ "2026-11-12": 60, "2026-11-13": 45 }, l.json.device_token)).json.month_minutes).toBe(135);
    // Last month counts for last month
    await report({ "2026-10-31": 200 });
    expect((await t.call("GET", "/v1/account", { token: c.token })).json.outage.month_minutes).toBe(135);
  });

  it("refuses nonsense", async () => {
    const { report, t } = await setup();
    for (const days of [{ "2026-11-13": -1 }, { "2026-11-13": 1441 }, { "2026-11-13": 2.5 }, { "2026-02-30": 5 }, { "13-11-2026": 5 }, { "2026-09-01": 5 }, { "2026-11-15": 5 }]) {
      expect((await report(days)).status).toBe(400);
    }
    expect((await t.call("POST", "/v1/account/outage", { body: { days: {} } })).status).toBe(401);
    expect((await t.call("GET", "/v1/account", { token: (await t.customer()).token })).json.outage.month_minutes).toBe(0);
  });

  it("tells the owners once when an account passes a day, and lists who qualifies", async () => {
    const { t, c, report } = await setup();
    await report({ "2026-11-10": 900 });
    expect(t.sent.filter((m) => m.startsWith("🤝"))).toEqual([]);
    await report({ "2026-11-11": 600 });
    await report({ "2026-11-12": 60 });
    expect(t.sent.filter((m) => m.startsWith("🤝"))).toEqual([
      `🤝 Account ${c.accountId} has had Umbra down for 25 h in 2026-11: the promise says that month is free (GET /internal/promise?month=2026-11)`,
    ]);
    expect((await t.call("GET", "/v1/account", { token: c.token })).json.outage).toMatchObject({ month_minutes: 1560, qualifies: true });

    const other = await t.customer();
    await report({ "2026-11-12": 100 }, other.token);
    const r = await t.call("GET", "/internal/promise?month=2026-11", { token: ADMIN });
    expect(r.json).toEqual({
      month: "2026-11",
      promise_minutes: PROMISE_MINUTES,
      accounts: [{ account_id: c.accountId, minutes: 1560, days: 3, plan: "umbra", billing: "month", paddle_subscription_id: expect.stringMatching(/^sub_/), paddle_customer_id: expect.any(String) }],
    });
    expect((await t.call("GET", "/internal/promise?month=2026-13", { token: ADMIN })).status).toBe(400);
    expect((await t.call("GET", "/internal/promise", { token: ADMIN })).json.month).toBe("2026-11");
  });

  it("forgets old months with the data use", async () => {
    const { t, c, report } = await setup();
    await report({ "2026-10-20": 50 });
    t.store.prune({ eventsBefore: "2026-01-01", exposuresBefore: "2026-01", usageBefore: "2026-11", nowSec: t.nowSec() });
    expect(t.store.outageMinutes(c.accountId, "2026-10")).toBe(0);
  });
});
