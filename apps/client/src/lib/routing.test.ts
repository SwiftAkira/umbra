import { describe, expect, it } from "vitest";
import { addSites, appsSummary, OWN_CHECKS, removeSite, sitesSummary } from "./routing";

const empty = { proxySites: [] as string[], directSites: [] as string[] };

describe("the user's own websites", () => {
  it("adds a cleaned-up name to a list", () => {
    expect(addSites(empty, "directSites", " https://www.Example.org/page ")).toEqual({
      lists: { proxySites: [], directSites: ["example.org"] },
      added: ["example.org"],
      moved: [],
      already: [],
      errors: [],
      rejected: [],
    });
  });

  it("takes several at once, and says which ones it couldn't", () => {
    const r = addSites(empty, "proxySites", "youtube.com, googlevideo.com\nnot!valid  youtube.com");
    expect(r.lists.proxySites).toEqual(["youtube.com", "googlevideo.com"]);
    expect(r.errors).toEqual(['"not!valid" isn\'t a website name. Try something like bilibili.com']);
    // only what couldn't be added goes back in the field, so fixing it doesn't repeat the rest
    expect(r.rejected).toEqual(["not!valid"]);
    expect(r.already).toEqual([]);
    const retry = addSites(r.lists, "proxySites", r.rejected.join(" ").replace("!", "."));
    expect(retry.added).toEqual(["not.valid"]);
    expect(retry.errors).toEqual([]);
  });

  it("moves a site from the other list rather than having it in both", () => {
    const r = addSites({ proxySites: ["bilibili.com"], directSites: ["example.org"] }, "directSites", "bilibili.com");
    expect(r.lists).toEqual({ proxySites: [], directSites: ["example.org", "bilibili.com"] });
    expect(r.moved).toEqual(["bilibili.com"]);
  });

  it("says why it didn't add something", () => {
    expect(addSites(empty, "proxySites", "not a website").errors).toHaveLength(3);
    const dup = addSites({ ...empty, proxySites: ["youtube.com"] }, "proxySites", "www.youtube.com youtube.com");
    expect(dup.already).toEqual(["youtube.com"]);
    expect(dup.errors).toEqual([]);
    expect(dup.rejected).toEqual([]);
  });

  it("keeps the sites Umbra's own checks use with the VPN", () => {
    for (const site of ["google.com", "www.google.com", "ipwho.is", "ip.sb", "api.ip.sb", "https://www.www.ipwho.is/"]) {
      const r = addSites(empty, "directSites", site);
      expect(r.added, site).toEqual([]);
      expect(r.errors[0], site).toMatch(/has to stay with the VPN/);
      expect(r.rejected, site).toEqual([site]);
    }
    expect(addSites(empty, "proxySites", "google.com").added).toEqual(["google.com"]);
    expect(addSites(empty, "directSites", "dl.google.com").added).toEqual(["dl.google.com"]);
  });

  it("checks the hosts Umbra's checks really use", async () => {
    const { readFileSync } = await import("node:fs");
    const here = new URL(".", import.meta.url);
    const connection = readFileSync(new URL("../store/connection.ts", here), "utf8");
    const exitInfo = readFileSync(new URL("./exitInfo.ts", here), "utf8");
    const probe = /const PROBE_URL = "https:\/\/([^/"]+)\//.exec(connection)?.[1];
    expect(probe).toBeTruthy();
    const lookups = [...exitInfo.matchAll(/url: "https:\/\/([^/"]+)\//g)].map((m) => m[1]);
    expect(lookups.length).toBeGreaterThan(0);
    expect(OWN_CHECKS.slice().sort()).toEqual([probe, ...lookups].sort());
  });

  it("removes one", () => {
    expect(removeSite({ proxySites: ["a.com", "b.com"], directSites: ["c.com"] }, "proxySites", "a.com")).toEqual({
      proxySites: ["b.com"],
      directSites: ["c.com"],
    });
  });

  it("sums them up for the settings row", () => {
    expect(sitesSummary(empty)).toMatch(/Smart routing decides/);
    expect(sitesSummary(empty, "global")).toBe("None yet");
    expect(sitesSummary({ proxySites: ["a.com"], directSites: ["b.com", "c.com"] })).toBe("2 always direct · 1 always through the VPN");
  });
});

describe("apps that skip the VPN", () => {
  it("names them when it can", () => {
    expect(appsSummary([], {})).toMatch(/every app uses the VPN/);
    expect(appsSummary(["com.tencent.mm"], {})).toBe("WeChat");
    expect(appsSummary(["com.tencent.mm", "com.eg.android.AlipayGphone"], {})).toBe("WeChat and Alipay");
    expect(appsSummary(["com.tencent.mm", "com.eg.android.AlipayGphone", "com.example.bank"], { "com.example.bank": "My Bank" })).toBe(
      "WeChat, Alipay and 1 more",
    );
    expect(appsSummary(["com.example.one", "com.example.two"], {})).toBe("2 apps");
    expect(appsSummary(["com.example.one"], {})).toBe("1 app");
  });
});
