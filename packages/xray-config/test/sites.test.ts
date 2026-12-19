import { describe, expect, it } from "vitest";
import { buildClientConfig, normalizeSite, parseShareLink, siteMatchers, type BuildOptions } from "../src";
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
  ])("%s → %s", (input, want) => {
    expect(normalizeSite(input)).toBe(want);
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
    expect(servers[proxy]).toEqual({ address: "https://1.1.1.1/dns-query", domains: ["domain:bilibili.com"], skipFallback: true });
    expect(servers[direct]).toEqual({ address: "223.5.5.5", domains: ["domain:example.org"], skipFallback: true });
    expect(proxy).toBeLessThan(direct);
    expect(direct).toBeLessThan(cn);
    expect(servers.at(-1)).toBe("https://1.1.1.1/dns-query");
  });

  it("keeps direct sites direct in Everything mode too", () => {
    const c = buildClientConfig(base({ routing: "global", directSites: ["example.org"] }));
    expect(c.routing.rules).toContainEqual({ domain: ["domain:example.org"], outboundTag: "direct" });
    expect(c.dns.servers).toContainEqual({ address: "223.5.5.5", domains: ["domain:example.org"], skipFallback: true });
    expect(JSON.stringify(c)).not.toContain("geosite:cn");
  });
});
