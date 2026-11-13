import { describe, expect, it } from "vitest";
import { DOWN_DAY_MINUTES } from "../src/app.ts";
import { ADMIN, harness } from "./harness.ts";

const GB = 1_000_000_000;

describe("the promise (extra data for every day Umbra doesn't work)", () => {
  async function setup(price = "pri_umbra_m") {
    const t = harness();
    await t.server("s1");
    const c = await t.customer(price);
    await t.listed(c.token); // joins its server group
    const report = (days: Record<string, unknown>, token = c.token) => t.call("POST", "/v1/account/outage", { token, body: { days } });
    const account = async () => (await t.call("GET", "/v1/account", { token: c.token })).json;
    return { t, c, report, account };
  }

  it("keeps each day's minutes (the most any device saw) and shows the month on the account", async () => {
    const { t, c, report, account } = await setup();
    expect((await account()).outage).toEqual({ month_minutes: 0, down_days: 0, extra_bytes_per_day: 20 * GB });
    expect((await report({ "2026-11-12": 90, "2026-11-13": 30 })).json).toEqual({ ok: true, month_minutes: 120 });
    // Another device of the same account saw less of the 12th, more of the 13th
    const l = await t.call("POST", "/v1/login", { body: { account_number: c.number, device_name: "Laptop", platform: "macos" } });
    expect(l.json.device_token).toMatch(/^umb_/);
    expect((await report({ "2026-11-12": 60, "2026-11-13": 45 }, l.json.device_token)).json.month_minutes).toBe(135);
    // Last month counts for last month
    await report({ "2026-10-31": 200 });
    expect((await account()).outage.month_minutes).toBe(135);
  });

  it("adds a tenth of the month's data for every full day down, to this month", async () => {
    const { report, account } = await setup();
    await report({ "2026-11-10": 900 });
    expect((await account()).data).toMatchObject({ limit_bytes: 200 * GB, extra_bytes: 0 }); // 15 h: not a day yet
    await report({ "2026-11-11": 600 });
    expect((await account()).data).toMatchObject({ limit_bytes: 220 * GB, extra_bytes: 20 * GB });
    expect((await account()).outage).toMatchObject({ month_minutes: 1500, down_days: 1 });
    await report({ "2026-11-12": 1440, "2026-11-13": 1440 });
    expect((await account()).data).toMatchObject({ limit_bytes: 260 * GB, extra_bytes: 60 * GB });
  });

  it("lets servers carry on past the plan's data while the extra lasts", async () => {
    const { t, c, report } = await setup("pri_penumbra_m"); // 30 GB, +3 GB a down day
    t.store.addUsage("2026-11", new Map([[(await t.call("GET", "/v1/account", { token: c.token })).json.devices[0].id, 31 * GB]]), "g1");
    expect((await t.call("GET", "/v1/servers", { token: c.token })).json.error).toBe("data_limit_reached");
    expect(await t.users("s1")).toEqual([]);
    await report({ "2026-11-12": 1440 });
    expect((await t.call("GET", "/v1/servers", { token: c.token })).status).toBe(200);
    expect(await t.users("s1")).toHaveLength(1);
  });

  it("gives no extra data where there's no limit (Totality)", async () => {
    const { report, account } = await setup("pri_totality_y");
    await report({ "2026-11-12": 1440 });
    expect((await account()).data).toMatchObject({ limit_bytes: null, extra_bytes: 0 });
    expect((await account()).outage).toMatchObject({ down_days: 1, extra_bytes_per_day: null });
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
      `⚠️ Umbra hasn't worked for account ${c.accountId} for 1 day in 2026-11 (+20 GB extra data given): something may be blocked for them (GET /internal/promise?month=2026-11)`,
    ]);

    const other = await t.customer();
    await report({ "2026-11-12": 100 }, other.token);
    const r = await t.call("GET", "/internal/promise?month=2026-11", { token: ADMIN });
    expect(r.json).toEqual({
      month: "2026-11",
      down_day_minutes: DOWN_DAY_MINUTES,
      accounts: [{ account_id: c.accountId, minutes: 1560, days_reported: 3, down_days: 1, extra_bytes: 20 * GB, plan: "umbra", group_id: "g1" }],
    });
    expect((await t.call("GET", "/internal/promise?month=2026-13", { token: ADMIN })).status).toBe(400);
  });

  it("forgets old months with the data use", async () => {
    const { t, c, report } = await setup();
    await report({ "2026-10-20": 50 });
    t.store.prune({ eventsBefore: "2026-01-01", exposuresBefore: "2026-01", usageBefore: "2026-11", nowSec: t.nowSec() });
    expect(t.store.outageMinutes(c.accountId, "2026-10")).toBe(0);
  });
});
