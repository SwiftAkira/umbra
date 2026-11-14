import { describe, expect, it } from "vitest";
import { ApiError, accountApi, describeError, formatAccountNumber, isCompleteNumber, maskAccountNumber, NetworkError } from "./api";
import { unreachableCloudServers } from "./blocked";
import { onboardingServers } from "./onboarding";
import { DEMO_LINKS } from "../engine/mock";
import { formatData, PASS_PERKS, PASSES, PLANS, yearlySaving } from "./plans";
import type { HttpRequest } from "../engine";
import { PLANS as API_PLANS } from "../../../../api/src/plans";

describe("account API client", () => {
  it("sends JSON with the device token, and reads errors", async () => {
    const seen: HttpRequest[] = [];
    let answer = { status: 200, body: JSON.stringify({ refresh_after: 1800, servers: [] }) };
    const api = accountApi("https://api.example.com/", async (r) => (seen.push(r), answer), () => "umb_tok");
    expect(await api.servers()).toEqual({ refresh_after: 1800, servers: [] });
    expect(seen[0]).toMatchObject({ url: "https://api.example.com/v1/servers", method: "GET", headers: { authorization: "Bearer umb_tok" } });

    answer = { status: 201, body: JSON.stringify({ device_token: "umb_new" }) };
    await api.login("1234567890123456", "Mac", "macos", "dev_old");
    expect(seen[1]!.headers).not.toHaveProperty("authorization");
    expect(JSON.parse(seen[1]!.body!)).toEqual({ account_number: "1234567890123456", device_name: "Mac", platform: "macos", replace_device_id: "dev_old" });

    answer = { status: 409, body: JSON.stringify({ error: "device_limit", limit: 2, devices: [] }) };
    const err = await api.login("1234567890123456", "Mac", "macos").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "device_limit", data: { limit: 2 } });

    const down = accountApi("https://api.example.com", async () => {
      throw new Error("connection refused");
    });
    await expect(down.createAccount()).rejects.toBeInstanceOf(NetworkError);
    await expect(accountApi("", async () => answer).account()).rejects.toBeInstanceOf(NetworkError);
  });

  it("formats account numbers as people type them", () => {
    expect(formatAccountNumber("12345678 9012-3456 77")).toBe("1234 5678 9012 3456");
    expect(formatAccountNumber("12345")).toBe("1234 5");
    expect(isCompleteNumber("1234 5678 9012 3456")).toBe(true);
    expect(isCompleteNumber("1234 5678")).toBe(false);
    expect(maskAccountNumber("1234 5678 9012 3456")).toBe("•••• •••• •••• 3456");
  });

  it("explains errors in plain words", () => {
    expect(describeError(new NetworkError("x"))).toContain("Couldn't reach Umbra Cloud");
    expect(describeError(new ApiError(401, "wrong_account_number", null))).toContain("no account with that number");
    expect(describeError(new ApiError(403, "data_limit_reached", { resets_on: "2026-12-01" }))).toContain("2026-12-01");
    expect(describeError(new ApiError(500, "internal", null))).toContain("500");
  });
});

describe("sign-up servers", () => {
  it("are read from the build's links, separated by any whitespace", () => {
    const list = onboardingServers(`  ${DEMO_LINKS[0]}\n\n ${DEMO_LINKS[1]}  `);
    expect(list.map((s) => s.id)).toEqual(["onboarding-0", "onboarding-1"]);
    expect(list[0]!.profile.protocol).toBe("vless");
    expect(list[1]!.profile.protocol).toBe("hysteria2");
    expect(onboardingServers("")).toEqual([]);
    expect(onboardingServers("not a link")).toEqual([]);
  });
});

describe("plans", () => {
  it("match the account API's devices and data limits", () => {
    expect(PLANS.map((p) => p.id)).toEqual(Object.keys(API_PLANS).filter((id) => id !== "trip"));
    // The trip pass: what the passes screen promises is what the API gives
    expect(PASS_PERKS).toEqual(["Premium routes into China", `${API_PLANS.trip.devices} devices`, `${formatData(API_PLANS.trip.monthlyBytes!)} a month`]);
    expect(API_PLANS.trip.premium).toBe(true);
    // Priced above the plans per day
    for (const pass of PASSES) expect(pass.price / pass.days).toBeGreaterThan(PLANS[1]!.price.month / 30);
    for (const p of PLANS) {
      expect({ name: p.name, devices: p.devices, monthlyBytes: p.monthlyBytes }).toEqual({
        name: API_PLANS[p.id].name,
        devices: API_PLANS[p.id].devices,
        monthlyBytes: API_PLANS[p.id].monthlyBytes,
      });
    }
    expect(yearlySaving(PLANS[1]!)).toBe(42);
    // the plan's 200 GB shows as 200 GB, not 186 GiB
    expect(formatData(200_000_000_000)).toBe("200 GB");
    expect(formatData(3_450_000_000)).toBe("3.5 GB");
    expect(formatData(42_000_000)).toBe("42 MB");
  });
});

describe("spotting a blocked cloud server", () => {
  const session = [
    { tag: "proxy-0", serverId: "a1" },
    { tag: "proxy-1", serverId: "a2" },
    { tag: "proxy-2", serverId: "b1" },
    { tag: "proxy-3", serverId: "home" },
  ];
  const servers = [
    { id: "a1", cloudServerId: "tokyo-1" },
    { id: "a2", cloudServerId: "tokyo-1" },
    { id: "b1", cloudServerId: "tokyo-2" },
    { id: "home" },
  ];
  const obs = (alive: boolean[]) => Object.fromEntries(alive.map((a, i) => [`proxy-${i}`, { alive: a, delay: a ? 80 : 99999 }]));

  it("reports a server when every way into it fails while another works", () => {
    expect(unreachableCloudServers(obs([false, false, true, true]), session, servers)).toEqual(["tokyo-1"]);
    expect(unreachableCloudServers(obs([false, true, true, true]), session, servers)).toEqual([]); // one protocol still works
    expect(unreachableCloudServers(obs([false, false, false, true]), session, servers)).toEqual(["tokyo-1", "tokyo-2"]);
  });

  it("doesn't blame the servers when nothing works at all", () => {
    expect(unreachableCloudServers(obs([false, false, false, false]), session, servers)).toEqual([]);
    expect(unreachableCloudServers(undefined, session, servers)).toEqual([]);
  });
});
