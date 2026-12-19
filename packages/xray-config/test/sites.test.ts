import { describe, expect, it } from "vitest";
import { buildClientConfig, normalizeSite, parseShareLink, siteGroups, siteMatchers, type BuildOptions } from "../src";
import { LINKS } from "./fixtures";

const base = (over: Partial<BuildOptions> = {}): BuildOptions => ({
  profiles: [parseShareLink(LINKS.reality)],
  target: "desktop-proxy",
  routing: "smart",
  blockAds: true,
  ports: { socks: 10808, http: 10809, metrics: 10813 },
  ...over,
});

describe("normalizeSite", () => {
  it.each([
    ["youtube.com", "youtube.com"],
    ["  YouTube.COM ", "youtube.com"],
    ["https://www.bilibili.com/video/BV1?t=3#x", "bilibili.com"],
    ["www.google.com.hk", "google.com.hk"],
    ["*.qq.com", "qq.com"],
    [".qq.com", "qq.com"],
    ["example.com.", "example.com"],
    ["mail.example.co.uk/inbox", "mail.example.co.uk"],
    ["example.com:8443", "example.com"],
    ["xn--fiqs8s.xn--fiqs8s", "xn--fiqs8s.xn--fiqs8s"],
    ["中国.中国", "xn--fiqs8s.xn--fiqs8s"],
    ["www.com", "www.com"],
    ["domain:example.com", "example.com"],
    ["full:www.example.com", "example.com"],
    // "www." goes, but not when what's left is a country's shared namespace
    ["www.gov.cn", "www.gov.cn"],
    ["www.co.uk", "www.co.uk"],
    ["www.com.cn", "www.com.cn"],
    ["www.bbc.co.uk", "bbc.co.uk"],
    ["www.www.example.com", "example.com"],
    ["www.www.gov.cn", "www.gov.cn"],
  ])("%s → %s", (input, want) => {
    expect(normalizeSite(input)).toBe(want);
  });

  it("gives the same name when a cleaned-up name is cleaned up again", () => {
    const inputs = ["www.www.ipwho.is", "https://WWW.www.Example.com/x", "*.www.qq.com", "中国.中国", "www.gov.cn", "a.b.c.example.org"];
    for (const input of inputs) {
      const once = normalizeSite(input);
      expect(once).not.toBeNull();
      expect(normalizeSite(once!)).toBe(once);
    }
  });

  it.each([
    "",
    "   ",
    "youtube",
    "1.2.3.4",
    "https://1.2.3.4/x",
    "[2001:db8::1]",
    "2001:db8::1",
    "-bad.com",
    "bad-.com",
    "exa mple.com",
    "example..com",
    "example.123",
    "a".repeat(64) + ".com",
    "geosite:cn",
    "regexp:.*",
    "domain:",
  ])("rejects %j", (input) => {
    expect(normalizeSite(input)).toBeNull();
  });

  it("turns a list into matchers without duplicates or junk", () => {
    expect(siteMatchers(["YouTube.com", "https://www.youtube.com/", "not a site", "googlevideo.com"])).toEqual([
      "domain:youtube.com",
      "domain:googlevideo.com",
    ]);
    expect(siteMatchers(undefined)).toEqual([]);
  });

  it("skips entries that aren't text (a damaged saved list) instead of failing", () => {
    expect(siteMatchers(["example.org", null, 123, {}, ["x.com"], "youtube.com"])).toEqual([
      "domain:example.org",
      "domain:youtube.com",
    ]);
  });
});

describe("siteGroups: the most specific name wins", () => {
  const order = (proxy: string[], direct: string[]) => siteGroups(proxy, direct).map((g) => `${g.via}:${g.domains.join(",")}`);

  it("is just [through the VPN, direct] when no name is inside another", () => {
    expect(order(["youtube.com", "bilibili.com"], ["example.org"])).toEqual([
      "proxy:domain:youtube.com,domain:bilibili.com",
      "direct:domain:example.org",
    ]);
    expect(order([], ["example.org"])).toEqual(["direct:domain:example.org"]);
    expect(order([], [])).toEqual([]);
  });

  it("puts a site inside one on the other list first, either way round", () => {
    expect(order(["google.com"], ["dl.google.com"])).toEqual(["direct:domain:dl.google.com", "proxy:domain:google.com"]);
    expect(order(["private.example.com"], ["example.com"])).toEqual([
      "proxy:domain:private.example.com",
      "direct:domain:example.com",
    ]);
  });

  it("orders long chains by depth across both lists", () => {
    // p.com and q.p.com direct, r.q.p.com through the VPN, s.r.q.p.com direct again
    const groups = order(["r.q.p.com"], ["p.com", "q.p.com", "s.r.q.p.com"]);
    expect(groups).toEqual(["direct:domain:s.r.q.p.com", "proxy:domain:r.q.p.com", "direct:domain:q.p.com", "direct:domain:p.com"]);
  });

  it("lets through-the-VPN win a tie (the same name on both lists)", () => {
    expect(order(["example.com"], ["example.com"])).toEqual(["proxy:domain:example.com", "direct:domain:example.com"]);
  });

  it("decides every name by its most specific entry", () => {
    // what Xray does: the first group with a matching entry decides
    const route = (groups: ReturnType<typeof siteGroups>, host: string) =>
      groups.find((g) => g.domains.some((d) => host === d.slice(7) || host.endsWith(`.${d.slice(7)}`)))?.via ?? "none";
    const proxy = ["a.com", "c.b.a.com", "x.org"];
    const direct = ["b.a.com", "d.c.b.a.com", "a.com", "y.x.org"];
    const groups = siteGroups(proxy, direct);
    expect(route(groups, "a.com")).toBe("proxy"); // the tie
    expect(route(groups, "www.a.com")).toBe("proxy");
    expect(route(groups, "b.a.com")).toBe("direct");
    expect(route(groups, "z.b.a.com")).toBe("direct");
    expect(route(groups, "c.b.a.com")).toBe("proxy");
    expect(route(groups, "e.d.c.b.a.com")).toBe("direct");
    expect(route(groups, "x.org")).toBe("proxy");
    expect(route(groups, "y.x.org")).toBe("direct");
    expect(route(groups, "other.net")).toBe("none");
  });
});

describe("the user's own sites in the config", () => {
  it("changes nothing when no sites are set", () => {
    for (const routing of ["smart", "global"] as const)
      for (const target of ["desktop-proxy", "desktop-tun", "mobile"] as const) {
        const plain = buildClientConfig(base({ routing, target }));
        expect(buildClientConfig(base({ routing, target, directSites: [], proxySites: [] }))).toEqual(plain);
        expect(buildClientConfig(base({ routing, target, directSites: ["not a site"], proxySites: [" "] }))).toEqual(plain);
      }
  });

  it("puts through-the-VPN sites, then direct sites, before Smart routing", () => {
    const c = buildClientConfig(base({ proxySites: ["bilibili.com"], directSites: ["example.org", "www.example.net"] }));
    const rules = c.routing.rules;
    const at = (pred: (r: any) => boolean) => rules.findIndex(pred);
    const proxy = at((r: any) => r.domain?.includes("domain:bilibili.com"));
    const direct = at((r: any) => r.domain?.includes("domain:example.org"));
    const ads = at((r: any) => r.domain?.includes("geosite:category-ads-all"));
    const cn = at((r: any) => r.domain?.includes("geosite:cn"));
    expect(rules[proxy]).toEqual({ domain: ["domain:bilibili.com"], outboundTag: "proxy-0" });
    expect(rules[direct]).toEqual({ domain: ["domain:example.org", "domain:example.net"], outboundTag: "direct" });
    expect(ads).toBeLessThan(proxy);
    expect(proxy).toBeLessThan(direct);
    expect(direct).toBeLessThan(cn);
    expect(rules.at(-1)).toEqual({ network: "tcp,udp", outboundTag: "proxy-0" });
  });

  it("sends through-the-VPN sites to the balancer when there are several servers", () => {
    const profiles = [LINKS.reality, LINKS.hy2].map((l) => parseShareLink(l));
    const c = buildClientConfig(base({ profiles, proxySites: ["youtube.com"] }));
    expect(c.routing.rules).toContainEqual({ domain: ["domain:youtube.com"], balancerTag: "auto" });
  });

  it("looks up through-the-VPN sites remotely and direct sites at home, before China's list", () => {
    const c = buildClientConfig(base({ proxySites: ["bilibili.com"], directSites: ["example.org"] }));
    const servers = c.dns.servers;
    const proxy = servers.findIndex((s: any) => s.domains?.includes("domain:bilibili.com"));
    const direct = servers.findIndex((s: any) => s.domains?.includes("domain:example.org"));
    const cn = servers.findIndex((s: any) => s.domains?.includes("geosite:cn"));
    expect(servers[proxy]).toEqual({
      address: "https://1.1.1.1/dns-query",
      domains: ["domain:bilibili.com"],
      skipFallback: true,
      finalQuery: true,
    });
    expect(servers[direct]).toEqual({ address: "223.5.5.5", domains: ["domain:example.org"], skipFallback: true });
    expect(proxy).toBeLessThan(direct);
    expect(direct).toBeLessThan(cn);
    expect(servers.at(-1)).toBe("https://1.1.1.1/dns-query");
  });

  it("never lets a through-the-VPN name fall back to the domestic resolver", () => {
    // bilibili.com is also in geosite:cn: without finalQuery, Xray would try 223.5.5.5 next
    const c = buildClientConfig(base({ target: "mobile", proxySites: ["bilibili.com"] }));
    const proxy = c.dns.servers.find((s: any) => s.domains?.includes("domain:bilibili.com"));
    expect(proxy.finalQuery).toBe(true);
    const direct = buildClientConfig(base({ target: "mobile", directSites: ["example.org"] })).dns.servers;
    expect(direct.find((s: any) => s.domains?.includes("domain:example.org")).finalQuery).toBeUndefined();
  });

  it("orders the DNS servers like the rules when a site is inside another", () => {
    const c = buildClientConfig(base({ proxySites: ["google.com"], directSites: ["dl.google.com"] }));
    const rules = c.routing.rules;
    const ruleOf = (d: string) => rules.findIndex((r: any) => r.domain?.includes(d));
    expect(ruleOf("domain:dl.google.com")).toBeLessThan(ruleOf("domain:google.com"));
    expect(rules[ruleOf("domain:dl.google.com")].outboundTag).toBe("direct");
    const servers = c.dns.servers;
    const serverOf = (d: string) => servers.findIndex((s: any) => s.domains?.includes(d));
    expect(serverOf("domain:dl.google.com")).toBeLessThan(serverOf("domain:google.com"));
    expect(servers[serverOf("domain:dl.google.com")].address).toBe("223.5.5.5");
  });

  it("takes a local resolver written as IP:port, in both modes", () => {
    for (const routing of ["smart", "global"] as const) {
      const c = buildClientConfig(base({ routing, target: "mobile", domesticDns: "114.114.114.114:53", directSites: ["example.org"] }));
      const direct = c.dns.servers.find((s: any) => s.domains?.includes("domain:example.org"));
      expect(direct).toEqual({ address: "114.114.114.114", port: 53, domains: ["domain:example.org"], skipFallback: true });
      expect(JSON.stringify(c.dns)).not.toContain("114.114.114.114:53");
      // the rule that lets the resolver's own queries out directly uses the address alone
      expect(c.routing.rules).toContainEqual({ inboundTag: ["dns-internal"], ip: ["114.114.114.114"], outboundTag: "direct" });
    }
    // a resolver given as a URL is passed on as it is
    const doh = buildClientConfig(base({ target: "mobile", domesticDns: "https://223.5.5.5/dns-query", directSites: ["example.org"] }));
    expect(doh.dns.servers.find((s: any) => s.domains?.includes("domain:example.org")).address).toBe("https://223.5.5.5/dns-query");
  });

  it("keeps direct sites direct in Everything mode too", () => {
    const c = buildClientConfig(base({ routing: "global", directSites: ["example.org"] }));
    expect(c.routing.rules).toContainEqual({ domain: ["domain:example.org"], outboundTag: "direct" });
    expect(c.dns.servers).toContainEqual({ address: "223.5.5.5", domains: ["domain:example.org"], skipFallback: true });
    expect(JSON.stringify(c)).not.toContain("geosite:cn");
  });
});
