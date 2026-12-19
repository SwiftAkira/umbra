import { describe, expect, it } from "vitest";
import { addSites, appsSummary, removeSite, sitesSummary } from "./routing";

const empty = { proxySites: [] as string[], directSites: [] as string[] };

describe("the user's own websites", () => {
  it("adds a cleaned-up name to a list", () => {
    expect(addSites(empty, "directSites", " https://www.Example.org/page ")).toEqual({
      lists: { proxySites: [], directSites: ["example.org"] },
      added: ["example.org"],
      moved: [],
      errors: [],
    });
  });

  it("takes several at once, and says which ones it couldn't", () => {
    const r = addSites(empty, "proxySites", "youtube.com, googlevideo.com\nnot!valid  youtube.com");
    expect(r.lists.proxySites).toEqual(["youtube.com", "googlevideo.com"]);
    expect(r.errors).toEqual(['"not!valid" isn\'t a website name. Try something like bilibili.com']);
  });

  it("moves a site from the other list rather than having it in both", () => {
    const r = addSites({ proxySites: ["bilibili.com"], directSites: ["example.org"] }, "directSites", "bilibili.com");
    expect(r.lists).toEqual({ proxySites: [], directSites: ["example.org", "bilibili.com"] });
    expect(r.moved).toEqual(["bilibili.com"]);
  });

  it("says why it didn't add something", () => {
    expect(addSites(empty, "proxySites", "not a website").errors).toHaveLength(3);
    expect(addSites({ ...empty, proxySites: ["youtube.com"] }, "proxySites", "www.youtube.com").errors).toEqual([
      "youtube.com is already in this list",
    ]);
  });

  it("keeps the sites Umbra's own checks use with the VPN", () => {
    for (const site of ["gstatic.com", "www.gstatic.com", "ipwho.is", "ip.sb", "api.ip.sb"]) {
      const r = addSites(empty, "directSites", site);
      expect(r.added, site).toEqual([]);
      expect(r.errors[0], site).toMatch(/has to stay with the VPN/);
    }
    expect(addSites(empty, "proxySites", "gstatic.com").added).toEqual(["gstatic.com"]);
    expect(addSites(empty, "directSites", "fonts.gstatic.com").added).toEqual(["fonts.gstatic.com"]);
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
