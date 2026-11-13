import { describe, expect, it } from "vitest";
import { addMinute, AFTER_FAILED_CONNECT_MS, countsAsDown, dayOf, formatOutage, unsent } from "./outage";

const now = Date.parse("2026-11-13T10:00:00Z");

describe("the promise's clock", () => {
  it("counts only when Umbra Cloud should work and doesn't", () => {
    const base = { state: "connected", reachable: false, attemptAt: now - 60_000, cloud: true, now };
    expect(countsAsDown(base)).toBe(true);
    expect(countsAsDown({ ...base, reachable: true })).toBe(false); // works
    expect(countsAsDown({ ...base, reachable: null })).toBe(false); // still checking
    expect(countsAsDown({ ...base, cloud: false })).toBe(false); // a server of your own
    expect(countsAsDown({ ...base, state: "disconnected" })).toBe(false); // you turned it off
    // A failed connect counts for an hour after the try
    expect(countsAsDown({ ...base, state: "error" })).toBe(true);
    expect(countsAsDown({ ...base, state: "error", attemptAt: now - AFTER_FAILED_CONNECT_MS })).toBe(false);
    expect(countsAsDown({ ...base, state: "error", attemptAt: null })).toBe(false);
  });

  it("adds minutes per day, at most a day's worth, and forgets old days", () => {
    let days: Record<string, number> = { "2026-09-01": 30, "2026-11-12": 5 };
    days = addMinute(days, dayOf(now));
    days = addMinute(days, dayOf(now));
    expect(days).toEqual({ "2026-11-12": 5, "2026-11-13": 2 });
    expect(addMinute({ "2026-11-13": 1440 }, "2026-11-13")["2026-11-13"]).toBe(1440);
  });

  it("reports only what the API hasn't heard", () => {
    expect(unsent({ "2026-11-12": 5, "2026-11-13": 9 }, { "2026-11-12": 5, "2026-11-13": 4 })).toEqual({ "2026-11-13": 9 });
    expect(unsent({ "2026-11-12": 5 }, { "2026-11-12": 5 })).toEqual({});
  });

  it("says how long in plain words", () => {
    expect(formatOutage(45)).toBe("45 min");
    expect(formatOutage(185)).toBe("3 h");
    expect(formatOutage(1440)).toBe("1 day");
    expect(formatOutage(1560)).toBe("1 day 2 h");
    expect(formatOutage(3000)).toBe("2 days 2 h");
  });
});
