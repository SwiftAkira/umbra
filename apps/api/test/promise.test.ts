import { describe, expect, it } from "vitest";
import { DOWN_DAY_MINUTES } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { PaddleApiError, type PaddleApi } from "../src/paddle-api.ts";
import { creditableMinutes, FreeDays, previousMonth } from "../src/promise.ts";
import { ADMIN, harness } from "./harness.ts";

const GB = 1_000_000_000;
const DAY = 86400;

/** Paddle as far as free days go: when each subscription is next billed, and moving that */
function fakePaddle(nextBilled: () => number) {
  const moves: [string, number][] = [];
  let failWith: string | null = null;
  const next = new Map<string, number>();
  const api: PaddleApi = {
    transactionByInvoice: async () => null,
    customerEmail: async () => null,
    portalUrl: async () => null,
    changePrice: async () => undefined,
    nextBilledAt: async (sub) => next.get(sub) ?? nextBilled(),
    postponeBilling: async (sub, at) => {
      if (failWith) throw new PaddleApiError(400, failWith);
      moves.push([sub, at]);
      next.set(sub, at);
    },
  };
  return { api, moves, fail: (code: string | null) => (failWith = code) };
}

describe("the promise: 2 free days and extra data for every day Umbra doesn't work", () => {
  const NOW = Date.parse("2026-11-13T12:00:00Z");

  /** A customer who paid on 20 October (noon); it's 13 November, noon, and the plan runs until the 22nd */
  async function setup(price = "pri_umbra_m", config: Partial<Config> = {}) {
    let t!: ReturnType<typeof harness>;
    // The harness's subscriptions are billed again 30 days after paying
    const paddle = fakePaddle(() => t.nowSec() + 30 * DAY);
    t = harness({ paddle: paddle.api, config });
    t.clock = Date.parse("2026-10-20T12:00:00Z");
    await t.server("s1");
    const c = await t.customer(price);
    await t.listed(c.token); // joins its server group
    t.clock = NOW;
    const report = (days: Record<string, unknown>, token = c.token) => t.call("POST", "/v1/account/outage", { token, body: { days } });
    const account = async () => (await t.call("GET", "/v1/account", { token: c.token })).json;
    return { t, c, paddle, report, account };
  }

  it("keeps each day's minutes (the most any device saw) and shows the month on the account", async () => {
    const { t, c, report, account } = await setup();
    expect((await account()).outage).toEqual({ month_minutes: 0, down_days: 0, max_down_days: 5, extra_bytes_per_day: 13 * GB, free_days_per_day: 2, free_days_given: 0 });
    expect((await report({ "2026-11-12": 90, "2026-11-13": 30 })).json).toEqual({ ok: true, month_minutes: 120 });
    // Another device of the same account saw less of the 12th, more of the 13th
    const l = await t.call("POST", "/v1/login", { body: { account_number: c.number, device_name: "Laptop", platform: "macos" } });
    expect(l.json.device_token).toMatch(/^umb_/);
    expect((await report({ "2026-11-12": 60, "2026-11-13": 45 }, l.json.device_token)).json.month_minutes).toBe(135);
    // Last month counts for last month
    await report({ "2026-10-31": 200 });
    expect((await account()).outage.month_minutes).toBe(135);
  });

  it("adds two days' worth of data for every full day down", async () => {
    const { report, account } = await setup();
    await report({ "2026-11-10": 900 });
    expect((await account()).data).toMatchObject({ limit_bytes: 200 * GB, extra_bytes: 0 }); // 15 h: not a day yet
    await report({ "2026-11-11": 600 });
    expect((await account()).data).toMatchObject({ limit_bytes: 213 * GB, extra_bytes: 13 * GB, carried_bytes: 0 });
    expect((await account()).outage).toMatchObject({ month_minutes: 1500, down_days: 1 });
    await report({ "2026-11-08": 1440, "2026-11-09": 1440 });
    expect((await account()).data).toMatchObject({ limit_bytes: 239 * GB, extra_bytes: 39 * GB });
  });

  it("carries what's left of the extra data into the next month", async () => {
    const { t, c, report, account } = await setup();
    await report({ "2026-11-10": 1440, "2026-11-11": 1440 }); // +26 GB in November
    const device = (await account()).devices[0].id;
    t.store.addUsage("2026-11", new Map([[device, 210 * GB]]), "g1"); // 10 GB of the extra used
    t.clock = Date.parse("2026-12-02T12:00:00Z");
    await t.pay(c.accountId, "sub_1", "pri_umbra_m", "subscription.updated"); // renewed
    expect((await account()).data).toMatchObject({ limit_bytes: 216 * GB, extra_bytes: 16 * GB, carried_bytes: 16 * GB });
    // and no further: January doesn't get November's
    t.clock = Date.parse("2027-01-02T12:00:00Z");
    await t.pay(c.accountId, "sub_1", "pri_umbra_m", "subscription.updated");
    expect((await account()).data).toMatchObject({ limit_bytes: 200 * GB, extra_bytes: 0 });
    expect(previousMonth("2027-01")).toBe("2026-12");
  });

  it("lets servers carry on past the plan's data while the extra lasts", async () => {
    const { t, c, report } = await setup("pri_penumbra_m"); // 30 GB, +2 GB a down day
    t.store.addUsage("2026-11", new Map([[(await t.call("GET", "/v1/account", { token: c.token })).json.devices[0].id, 31 * GB]]), "g1");
    expect((await t.call("GET", "/v1/servers", { token: c.token })).json.error).toBe("data_limit_reached");
    expect(await t.users("s1")).toEqual([]);
    await report({ "2026-11-12": 1440 });
    expect((await t.call("GET", "/v1/servers", { token: c.token })).status).toBe(200);
    expect(await t.users("s1")).toHaveLength(1);
  });

  it("moves a subscription's next payment back 2 days per down day, without a charge, once", async () => {
    const { t, paddle, report, account } = await setup();
    const until = Date.parse((await account()).access_until) / 1000;
    await report({ "2026-11-12": 1440 });
    expect(paddle.moves).toEqual([["sub_1", t.nowSec() + 32 * DAY]]);
    expect(Date.parse((await account()).access_until) / 1000).toBe(until + 2 * DAY);
    expect((await account()).outage.free_days_given).toBe(2);
    // The same day again (another device's report): nothing more
    await report({ "2026-11-12": 1440 });
    expect(paddle.moves).toHaveLength(1);
    // Two more days down: 4 more free days
    await report({ "2026-11-10": 1440, "2026-11-11": 1440 });
    expect(paddle.moves.at(-1)).toEqual(["sub_1", t.nowSec() + 36 * DAY]);
    expect((await account()).outage.free_days_given).toBe(6);
  });

  it("tries again when Paddle refuses (past due, a renewal within 30 minutes), and says so once", async () => {
    const { t, c, paddle, report, account } = await setup();
    paddle.fail("subscription_update_when_past_due");
    await report({ "2026-11-12": 1440 });
    expect(paddle.moves).toEqual([]);
    expect((await account()).outage.free_days_given).toBe(0);
    expect(t.sent.filter((m) => m.startsWith("⚠️ Couldn't give"))).toEqual([
      `⚠️ Couldn't give account ${c.accountId} its 2 free days in Paddle yet (subscription_update_when_past_due): trying again every 10 minutes`,
    ]);
    paddle.fail(null);
    // The API's 10-minute sweep
    expect(await new FreeDays(t.store, paddle.api, { now: () => t.clock }).sweep("2026-11")).toBe(2);
    expect(paddle.moves).toHaveLength(1);
    expect(await new FreeDays(t.store, paddle.api, { now: () => t.clock }).sweep("2026-11")).toBe(0);
    expect((await account()).outage.free_days_given).toBe(2);
  });

  it("makes a trip pass last 2 days longer, and gives Totality its free days (no data limit to raise)", async () => {
    const pass = await setup();
    // A week's pass, bought three days ago
    pass.t.clock = NOW - 3 * DAY * 1000;
    const bought = pass.t.nowSec();
    const number = (await pass.t.call("POST", "/v1/accounts")).json.account_number;
    const l = await pass.t.call("POST", "/v1/login", { body: { account_number: number, device_name: "Phone", platform: "ios" } });
    await pass.t.buyPass(l.json.account.account_id);
    pass.t.clock = NOW;
    await pass.t.call("POST", "/v1/account/outage", { token: l.json.device_token, body: { days: { "2026-11-12": 1440 } } });
    const a = (await pass.t.call("GET", "/v1/account", { token: l.json.device_token })).json;
    expect(Date.parse(a.access_until) / 1000).toBe(bought + 9 * DAY);
    expect(pass.paddle.moves).toEqual([]); // nothing to move in Paddle

    const tot = await setup("pri_totality_y");
    await tot.report({ "2026-11-12": 1440 });
    expect((await tot.account()).data).toMatchObject({ limit_bytes: null, extra_bytes: 0 });
    expect((await tot.account()).outage).toMatchObject({ down_days: 1, extra_bytes_per_day: null, free_days_given: 2 });
    expect(tot.paddle.moves).toHaveLength(1);
  });

  it("refuses nonsense", async () => {
    const { report, t } = await setup();
    for (const days of [{ "2026-11-13": -1 }, { "2026-11-13": 1441 }, { "2026-11-13": 2.5 }, { "2026-02-30": 5 }, { "13-11-2026": 5 }, { "2026-09-01": 5 }, { "2026-11-15": 5 }]) {
      expect((await report(days)).status).toBe(400);
    }
    expect((await t.call("POST", "/v1/account/outage", { body: { days: {} } })).status).toBe(401);
    expect((await t.call("GET", "/v1/account", { token: (await t.customer()).token })).json.outage.month_minutes).toBe(0);
  });

  it("tells the owners about each new down day, and lists whom it happened to", async () => {
    const { t, c, report } = await setup();
    await report({ "2026-11-10": 900 });
    expect(t.sent.filter((m) => m.startsWith("⚠️ Umbra hasn't worked"))).toEqual([]);
    await report({ "2026-11-11": 600 });
    await report({ "2026-11-12": 60 });
    expect(t.sent.filter((m) => m.startsWith("⚠️ Umbra hasn't worked"))).toEqual([
      `⚠️ Umbra hasn't worked for account ${c.accountId} for 1 day in 2026-11 (+2 free days, +13 GB): something may be blocked for them (GET /internal/promise?month=2026-11)`,
    ]);

    const other = await t.customer();
    await report({ "2026-11-12": 100 }, other.token);
    const r = await t.call("GET", "/internal/promise?month=2026-11", { token: ADMIN });
    expect(r.json).toEqual({
      month: "2026-11",
      down_day_minutes: DOWN_DAY_MINUTES,
      max_down_days: 5,
      accounts: [
        { account_id: c.accountId, minutes: 1560, days_reported: 3, down_days_reported: 1, down_days: 1, max_down_days: 5, extra_bytes: 13 * GB, free_days_given: 2, plan: "umbra", group_id: "g1" },
      ],
    });
    expect((await t.call("GET", "/internal/promise?month=2026-13", { token: ADMIN })).status).toBe(400);
  });

  it("only counts time that has passed, and that the account had paid for", async () => {
    const { t, c, report, account } = await setup();
    // It's noon on the 13th: half of today at most, nothing for tomorrow
    expect((await report({ "2026-11-13": 1440, "2026-11-14": 1440 })).json).toEqual({ ok: true, month_minutes: 720 });
    expect((await account()).outage.down_days).toBe(0);
    // Paid on 20 October at noon: nothing before that, half of that day
    await report({ "2026-10-18": 1440, "2026-10-19": 1440, "2026-10-20": 1440 });
    expect(t.store.outageMinutes(c.accountId, "2026-10")).toBe(720);

    // Someone who pays now and claims the last 40 days gets nothing: not a subscriber…
    const fresh = await t.customer();
    const month = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, "0")}`, 1440]));
    expect((await report(month, fresh.token)).json).toEqual({ ok: true, month_minutes: 0 });
    // …not a trip pass (which used to get 2 more days per made-up day at once)…
    const number = (await t.call("POST", "/v1/accounts")).json.account_number;
    const pass = (await t.call("POST", "/v1/login", { body: { account_number: number } })).json;
    await t.buyPass(pass.account.account_id);
    await report(month, pass.device_token);
    expect(Date.parse((await t.call("GET", "/v1/account", { token: pass.device_token })).json.access_until) / 1000).toBe(t.nowSec() + 7 * DAY);
    // …and not an account that never paid
    const unpaid = (await t.call("POST", "/v1/login", { body: { account_number: (await t.call("POST", "/v1/accounts")).json.account_number } })).json;
    expect((await report(month, unpaid.device_token)).json).toEqual({ ok: true, month_minutes: 0 });
    expect(t.sent.filter((m) => m.startsWith("⚠️ Umbra hasn't worked"))).toEqual([]);

    // The rule itself: the overlap of the day, the paid time and the time so far
    const paid = { accessSince: Date.parse("2026-11-10T06:00:00Z") / 1000, accessUntil: Date.parse("2026-11-12T18:00:00Z") / 1000 };
    const at = Date.parse("2026-11-20T00:00:00Z") / 1000;
    expect(creditableMinutes("2026-11-09", paid, at)).toBe(0);
    expect(creditableMinutes("2026-11-10", paid, at)).toBe(18 * 60);
    expect(creditableMinutes("2026-11-11", paid, at)).toBe(1440);
    expect(creditableMinutes("2026-11-12", paid, at)).toBe(18 * 60); // it ran out at 18:00
    expect(creditableMinutes("2026-11-11", { accessSince: null, accessUntil: null }, at)).toBe(0);
  });

  it("makes up for at most 5 down days a month by itself, and asks the owners about more", async () => {
    const { t, c, paddle, report, account } = await setup();
    // An app changed to say "down all day, every day"
    const always = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, "0")}`, 1440]));
    await report(always);
    expect((await account()).outage).toMatchObject({ month_minutes: 12 * 1440, down_days: 5, max_down_days: 5, free_days_given: 10 });
    expect((await account()).data).toMatchObject({ limit_bytes: (200 + 5 * 13) * GB });
    expect(paddle.moves).toEqual([["sub_1", t.nowSec() + 40 * DAY]]); // 10 days later, not 24
    const flagged = () => t.sent.filter((m) => m.startsWith("🧾"));
    expect(flagged()).toEqual([
      `🧾 Account ${c.accountId} reports 12 days without Umbra in 2026-11; 5 are made up for automatically. Reports come from the app and can be made up: ` +
        `look into it, and to make up for more: PUT /internal/promise/${c.accountId} {"month": "2026-11", "max_down_days": 12}`,
    ]);
    await report(always);
    expect(flagged()).toHaveLength(1); // said once
    expect(paddle.moves).toHaveLength(1);
    // Last month is capped on its own
    await report(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`2026-10-${21 + i}`, 1440])));
    expect(t.store.creditedDownDays(c.accountId, "2026-10")).toBe(5);

    const listed = (await t.call("GET", "/internal/promise?month=2026-11", { token: ADMIN })).json.accounts[0];
    expect(listed).toMatchObject({ down_days_reported: 12, down_days: 5, max_down_days: 5, extra_bytes: 65 * GB, free_days_given: 10 });

    // The owners looked into it: it was real. The rest is made up for right away.
    const more = await t.call("PUT", `/internal/promise/${c.accountId}`, { token: ADMIN, body: { month: "2026-11", max_down_days: 12 } });
    expect(more.json).toMatchObject({ ok: true, down_days_reported: 12, down_days: 12, max_down_days: 12, free_days_given_now: 14, free_days_given: 24 });
    expect((await account()).outage).toMatchObject({ down_days: 12, max_down_days: 12, free_days_given: 24 });
    expect((await account()).data).toMatchObject({ limit_bytes: (200 + 12 * 13 + 5 * 13) * GB }); // and October's 5 carried in
    // Or it wasn't: nothing more for that month (what was given stays given)
    const none = await t.call("PUT", `/internal/promise/${c.accountId}`, { token: ADMIN, body: { month: "2026-11", max_down_days: 0 } });
    expect(none.json).toMatchObject({ down_days: 0, free_days_given_now: 0, free_days_given: 24 });
    expect((await account()).data).toMatchObject({ limit_bytes: (200 + 5 * 13) * GB });
    // Back to the automatic cap
    expect((await t.call("PUT", `/internal/promise/${c.accountId}`, { token: ADMIN, body: { month: "2026-11", max_down_days: null } })).json.down_days).toBe(5);

    expect((await t.call("PUT", `/internal/promise/${c.accountId}`, { token: ADMIN, body: { month: "2026-11", max_down_days: 40 } })).status).toBe(400);
    expect((await t.call("PUT", `/internal/promise/${c.accountId}`, { token: ADMIN, body: { month: "November", max_down_days: 3 } })).status).toBe(400);
    expect((await t.call("PUT", "/internal/promise/acc_nobody", { token: ADMIN, body: { month: "2026-11", max_down_days: 3 } })).status).toBe(404);
    expect((await t.call("PUT", `/internal/promise/${c.accountId}`, { token: c.token, body: { month: "2026-11", max_down_days: 31 } })).status).toBe(403);
  });

  it("takes the cap from UMBRA_PROMISE_MAX_DOWN_DAYS (0: nothing without the owners' OK)", async () => {
    const two = await setup("pri_umbra_m", { promiseMaxDownDays: 2 });
    await two.report({ "2026-11-10": 1440, "2026-11-11": 1440, "2026-11-12": 1440 });
    expect((await two.account()).outage).toMatchObject({ down_days: 2, max_down_days: 2, free_days_given: 4 });
    const none = await setup("pri_umbra_m", { promiseMaxDownDays: 0 });
    await none.report({ "2026-11-10": 1440, "2026-11-11": 1440 });
    expect((await none.account()).outage).toMatchObject({ month_minutes: 2880, down_days: 0, free_days_given: 0 });
    expect(none.paddle.moves).toEqual([]);
    expect(none.t.sent.filter((m) => m.startsWith("🧾"))).toHaveLength(1);
  });

  it("doesn't check reports against the clock in the local demo (it runs a day in seconds)", async () => {
    const { t, report } = await setup("pri_umbra_m", { demo: true });
    const fresh = await t.customer();
    expect((await report({ "2026-11-13": 1440 }, fresh.token)).json.month_minutes).toBe(1440);
  });

  it("forgets old months with the data use", async () => {
    const { t, c, report } = await setup();
    await report({ "2026-10-20": 50 });
    t.store.prune({ eventsBefore: "2026-01-01", exposuresBefore: "2026-01", usageBefore: "2026-11", nowSec: t.nowSec() });
    expect(t.store.outageMinutes(c.accountId, "2026-10")).toBe(0);
  });
});
