import { describe, expect, it } from "vitest";
import { crackdownOn, crackdownSentence, noneAlive, parseCrackdown, stealthiest } from "./crackdown";

const entry = (id: string, protocol: string, security: string, network = "raw") => ({ id, profile: { protocol, security: { type: security }, transport: { network } } });
const tokyo = [
  entry("t-stealth", "vless", "reality"),
  entry("t-stealth+", "vless", "reality", "xhttp"),
  entry("t-turbo", "hysteria2", "tls", "hysteria"),
  entry("t-hop", "hysteria2", "tls", "hysteria"),
  entry("t-relay", "vless", "tls", "xhttp"),
];

describe("crackdown mode in the app", () => {
  it("is on until its time is up, and only takes what the API sends", () => {
    const c = parseCrackdown({ reason: "dates", until: 2_000_000_000, note: " the June 4 anniversary " });
    expect(c).toEqual({ reason: "dates", until: 2_000_000_000, note: "the June 4 anniversary" });
    expect(crackdownOn(c, 1_999_999_999_000)).toBe(true);
    expect(crackdownOn(c, 2_000_000_000_000)).toBe(false);
    expect(crackdownOn(null)).toBe(false);
    expect(parseCrackdown(null)).toBeNull();
    expect(parseCrackdown({ reason: "panic", until: 1 })).toBeNull();
    expect(parseCrackdown({ reason: "blocks", until: "soon" })).toBeNull();
  });

  it("keeps only the stealthy ways in, if that leaves something to fail over to", () => {
    expect(stealthiest(tokyo).map((e) => e.id)).toEqual(["t-stealth", "t-stealth+", "t-relay"]); // the CDN relay counts
    expect(stealthiest([entry("plain", "vless", "tls"), entry("s", "vless", "reality"), entry("s2", "vless", "reality")]).map((e) => e.id)).toEqual(["s", "s2"]);
    expect(stealthiest([tokyo[0]!, tokyo[2]!])).toHaveLength(2); // one stealthy way alone: keep both
    expect(stealthiest([tokyo[2]!])).toHaveLength(1); // the user picked Turbo themselves
    expect(stealthiest(tokyo.slice(0, 2))).toHaveLength(2);
    expect(stealthiest([tokyo[2]!, tokyo[4]!])).toHaveLength(2); // Turbo + one relay: keep both
  });

  it("notices when none of them works", () => {
    const session = [{ tag: "proxy-0" }, { tag: "proxy-1" }];
    const dead = { alive: false, delay: 0, outbound_tag: "" };
    const alive = { alive: true, delay: 80, outbound_tag: "" };
    expect(noneAlive({ "proxy-0": dead, "proxy-1": dead }, session)).toBe(true);
    expect(noneAlive({ "proxy-0": dead, "proxy-1": alive }, session)).toBe(false);
    expect(noneAlive({ "proxy-0": dead }, session)).toBe(false); // not probed yet
    expect(noneAlive(undefined, session)).toBe(false);
  });

  it("says it in one plain sentence", () => {
    expect(crackdownSentence({ reason: "dates", until: 0, note: "the June 4 anniversary" })).toBe(
      "Censors are usually stricter around the June 4 anniversary, so Umbra is staying extra hidden and keeping spare servers ready.",
    );
    expect(crackdownSentence({ reason: "blocks", until: 0, note: null })).toMatch(/^Censors are blocking more than usual right now, so/);
    expect(crackdownSentence({ reason: "manual", until: 0, note: "Party congress" })).toMatch(/^Censors are stricter than usual right now \(Party congress\), so/);
  });
});
