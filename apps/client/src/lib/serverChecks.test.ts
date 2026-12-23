import { expect, it, vi } from "vitest";
import { parseShareLink } from "@umbra/xray-config";
import { LINKS } from "../../../../packages/xray-config/test/fixtures";
import { checkMode, sessionChecks, tcpChecks, testEndpoints } from "./serverChecks";

const servers = [LINKS.reality, LINKS.reality, LINKS.hy2, LINKS.xhttpReality].map((link, index) => ({
  link, id: String(index), profile: parseShareLink(link), addedAt: 0,
}));
const session = [
  { tag: "proxy-0", serverId: "3", name: "Singapore" },
  { tag: "proxy-1", serverId: "2", name: "Home" },
];

it("never relies on a desktop TCP handshake while the TUN could capture it", () => {
  expect(checkMode("connected", false, "tun")).toBe("live");
  expect(checkMode("connected", false, null)).toBe("live");
  expect(checkMode("connecting", false, "tun")).toBe("pending");
  expect(checkMode("disconnecting", false, "tun")).toBe("pending");
  expect(checkMode("connected", false, "proxy")).toBe("tcp");
  expect(checkMode("disconnected", false, null)).toBe("tcp");
  expect(checkMode("connected", true, "tun")).toBe("tcp");
});

it("uses the current HTTPS measurement only for a single participating profile", () => {
  const one = session.slice(0, 1);
  expect([...sessionChecks(one, 1000, undefined)]).toEqual([["3", 1000]]);
  expect(sessionChecks(one, null, undefined).size).toBe(0);
  expect(sessionChecks(session, 1000, undefined).size).toBe(0);
});

it("matches automatic probes by tag, including UDP, without stale or unmeasured routes", () => {
  const results = sessionChecks(session, 999, {
    "proxy-1": { alive: true, delay: 184 },
    "proxy-0": { alive: false, delay: 0 },
    "proxy-2": { alive: true, delay: 22 },
  });
  expect([...results]).toEqual([["3", -1], ["2", 184]]);
  expect(sessionChecks(session, 999, { "proxy-0": { alive: true, delay: 0 } }).size).toBe(0);
});

it("discards saved timings from older builds even when fresh", () => {
  const old = servers.map(s => ({ ...s, latency: { ms: 1, at: Date.now() } }));
  expect(tcpChecks(old).size).toBe(0);
});

it("checks each address and TCP port once, skips UDP, and isolates failures", async () => {
  const tcpPing = vi.fn().mockResolvedValueOnce(201).mockRejectedValueOnce(new Error("timeout"));
  const results = await testEndpoints(servers, { tcpPing });
  expect(tcpPing).toHaveBeenCalledTimes(2);
  expect(results.get("0")).toBe(201);
  expect(results.get("1")).toBe(201);
  expect(results.has("2")).toBe(false);
  expect(results.get("3")).toBe(-1);
});
