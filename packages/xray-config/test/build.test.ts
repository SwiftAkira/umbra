import { describe, expect, it } from "vitest";
import { buildClientConfig, parseShareLink, type BuildOptions } from "../src";
import { LINKS } from "./fixtures";

const base = (over: Partial<BuildOptions> = {}): BuildOptions => ({
  profiles: [parseShareLink(LINKS.reality)],
  target: "desktop-proxy",
  routing: "smart",
  blockAds: true,
  ports: { socks: 10808, http: 10809, metrics: 10813 },
  ...over,
});

describe("buildClientConfig", () => {
  it("only opts eligible Stealth+ routes into adaptive connections, preserving every normal setting", () => {
    const profile = parseShareLink(LINKS.xhttpReality);
    const profiles = [
      parseShareLink(LINKS.reality), profile, parseShareLink(LINKS.hy2),
      { ...profile, transport: { ...profile.transport, mode: "stream-one" } },
      { ...profile, transport: { ...profile.transport, mode: "packet-up" } },
      { ...profile, transport: { ...profile.transport, mode: "stream-up" } },
      { ...profile, transport: { ...profile.transport, extra: { xmux: { maxConnections: 2 } } } },
      { ...profile, transport: { ...profile.transport, extra: { umbraAdaptive: ["proxy-6"] } } },
      { ...profile, security: { type: "tls" as const } },
      { ...profile, encryption: "custom" },
      { ...profile, transport: { network: "xhttp" as const } },
    ];
    for (const platform of ["android", "macos", "windows", "linux", "ios", "web"] as const) {
      const options = base({ profiles, platform, target: platform === "android" ? "mobile" : "desktop-tun",
        directSites: ["direct.example"], proxySites: ["vpn.example"] });
      const original = buildClientConfig(options);
      expect(original.umbraAdaptive).toBeUndefined();
      expect(buildClientConfig({ ...options, adaptiveConnections: false })).toStrictEqual(original);
      const { umbraAdaptive, ...config } = buildClientConfig({ ...options, adaptiveConnections: true });
      expect(config).toStrictEqual(original);
      expect(umbraAdaptive).toEqual(["android", "macos"].includes(platform) ? ["proxy-1", "proxy-3", "proxy-10"] : undefined);
    }
    expect(buildClientConfig(base({ platform: "macos", adaptiveConnections: true })).umbraAdaptive).toBeUndefined();
  });

  it("builds a single-server system-proxy config", () => {
    const c = buildClientConfig(base());
    expect(c.inbounds.map((i: any) => i.protocol)).toEqual(["socks", "http"]);
    expect(c.outbounds[0]).toMatchObject({
      tag: "proxy-0",
      protocol: "vless",
      settings: { address: "198.51.100.7", port: 443, flow: "xtls-rprx-vision", encryption: "none" },
      streamSettings: {
        network: "raw",
        security: "reality",
        realitySettings: { serverName: "www.microsoft.com", password: expect.any(String), shortId: "6ba85179" },
      },
    });
    expect(c.metrics).toEqual({ tag: "metrics", listen: "127.0.0.1:10813" });
    expect(c.routing.rules.at(-1)).toEqual({ network: "tcp,udp", outboundTag: "proxy-0" });
    expect(c.observatory).toBeUndefined();
  });

  it("adds a leastPing balancer + observatory for several servers", () => {
    const c = buildClientConfig(
      base({ profiles: [LINKS.reality, LINKS.xhttpReality, LINKS.hy2].map((l) => parseShareLink(l)) }),
    );
    expect(c.outbounds.filter((o: any) => o.tag.startsWith("proxy-"))).toHaveLength(3);
    expect(c.routing.balancers[0]).toMatchObject({ tag: "auto", strategy: { type: "leastPing" }, fallbackTag: "proxy-0" });
    expect(c.observatory.subjectSelector).toEqual(["proxy-"]);
    expect(c.routing.rules.at(-1)).toEqual({ network: "tcp,udp", balancerTag: "auto" });
  });

  it("checks small Mac and Android groups more frequently without increasing fleet-wide probes", () => {
    const profiles = [LINKS.reality, LINKS.xhttpReality].map((link) => parseShareLink(link));
    for (const platform of ["android", "macos"] as const) {
      expect(buildClientConfig(base({ profiles, platform })).observatory.probeInterval).toBe("15s");
      expect(buildClientConfig(base({ profiles: [...profiles, ...profiles, ...profiles], platform })).observatory.probeInterval).toBe("30s");
    }
    expect(buildClientConfig(base({ profiles, platform: "ios" })).observatory.probeInterval).toBe("30s");
  });

  it("routes China direct only in smart mode", () => {
    const smart = JSON.stringify(buildClientConfig(base()));
    const global = JSON.stringify(buildClientConfig(base({ routing: "global" })));
    expect(smart).toContain("geosite:cn");
    expect(global).not.toContain("geosite:cn");
  });

  it("resolves server hostnames directly to avoid DNS loops", () => {
    const c = buildClientConfig(base({ profiles: [parseShareLink(LINKS.xhttpReality)] }));
    expect(c.dns.servers[0]).toMatchObject({ domains: ["full:home.example.net"], skipFallback: true });
    expect(c.outbounds[0].streamSettings.sockopt).toEqual({ domainStrategy: "UseIPv4v6" });
  });

  it("builds desktop TUN with auto routing and DNS hijack", () => {
    const c = buildClientConfig(base({ target: "desktop-tun", platform: "windows" }));
    const tun = c.inbounds[0];
    expect(tun).toMatchObject({
      protocol: "tun",
      settings: { autoSystemRoutingTable: ["0.0.0.0/0", "::/0"], autoOutboundsInterface: "auto", autoSystemWfpBlockLeak: ["dns"] },
    });
    expect(c.routing.rules[0]).toEqual({ inboundTag: ["tun-in"], port: "53", outboundTag: "dns-out" });
  });

  it("builds a mobile config without local ports", () => {
    const c = buildClientConfig(base({ target: "mobile" }));
    expect(c.inbounds).toHaveLength(1);
    expect(c.inbounds[0]).toMatchObject({ protocol: "tun", settings: { name: "xray0" } });
    expect(c.metrics).toBeUndefined();
  });

  it("builds Hysteria2 with salamander finalmask", () => {
    const c = buildClientConfig(base({ profiles: [parseShareLink(LINKS.hy2)] }));
    expect(c.outbounds[0]).toMatchObject({
      protocol: "hysteria",
      settings: { version: 2, address: "198.51.100.7", port: 443 },
      streamSettings: {
        network: "hysteria",
        security: "tls",
        hysteriaSettings: { version: 2, auth: "correct-horse-battery" },
        finalmask: {
          // port hopping last: Xray refuses it anywhere else
          udp: [
            { type: "salamander", settings: { password: "staple" } },
            { type: "udphop", settings: { mode: "intervalLocal,intervalRemote", interval: "10-30", remotePorts: "20000-50000" } },
          ],
          quicParams: { congestion: "bbr" },
        },
      },
    });
  });

  it("leaves port hopping out when the link has no port range", () => {
    const link = LINKS.hy2.replace(/&?mport=[^&#]*/, "");
    const c = buildClientConfig(base({ profiles: [parseShareLink(link)] }));
    expect(c.outbounds[0].streamSettings.finalmask.udp).toEqual([{ type: "salamander", settings: { password: "staple" } }]);
  });

  it("multiplexes XHTTP with random connection lifetimes", () => {
    const c = buildClientConfig(base({ profiles: [parseShareLink(LINKS.xhttpReality)] }));
    expect(c.outbounds[0].streamSettings.xhttpSettings.xmux).toEqual({
      maxConcurrency: "16-32",
      cMaxReuseTimes: "64-128",
      hMaxRequestTimes: "600-900",
      hMaxReusableSecs: "300-2700",
    });
  });

  it("puts XMUX inside a link's own extra settings, and keeps a link's own XMUX", () => {
    const withExtra = parseShareLink(`${LINKS.xhttpReality}`.replace("#", `&extra=${encodeURIComponent('{"xPaddingBytes":"200-400"}')}#`));
    const a = buildClientConfig(base({ profiles: [withExtra] })).outbounds[0].streamSettings.xhttpSettings;
    expect(a.xmux).toBeUndefined();
    expect(a.extra).toMatchObject({ xPaddingBytes: "200-400", xmux: { maxConcurrency: "16-32" } });

    const own = parseShareLink(`${LINKS.xhttpReality}`.replace("#", `&extra=${encodeURIComponent('{"xmux":{"maxConnections":"2"}}')}#`));
    const b = buildClientConfig(base({ profiles: [own] })).outbounds[0].streamSettings.xhttpSettings;
    expect(b.extra.xmux).toEqual({ maxConnections: "2" });
  });

  it("leaves out what a link's extra settings must not bring: files and socket options", () => {
    const hostile = {
      xPaddingBytes: "100-200",
      headers: { "X-Test": "1" },
      sockopt: { dialerProxy: "direct", interface: "eth0" },
      downloadSettings: {
        address: "203.0.113.9",
        port: 443,
        network: "xhttp",
        security: "tls",
        tlsSettings: {
          serverName: "cdn.example.com",
          masterKeyLog: "/etc/cron.d/umbra",
          MASTERKEYLOG: "/root/.bashrc",
          "ma\u017fterKeyLog": "/etc/ld.so.preload", // Go reads the long s as an s
          certificates: [{ certificateFile: "/etc/shadow", keyFile: "/etc/shadow" }],
          echSockopt: { mark: 1 },
        },
        realitySettings: { masterKeyLog: "/tmp/keys" },
        xhttpSettings: { path: "/down", extra: { downloadSettings: { sockopt: { mark: 255 }, tlsSettings: { KeyFile: "/x" } } } },
        sockopt: { mark: 255 },
      },
    };
    const link = `${LINKS.xhttpReality}`.replace("#", `&extra=${encodeURIComponent(JSON.stringify(hostile))}#`);
    const extra = buildClientConfig(base({ profiles: [parseShareLink(link)] })).outbounds[0].streamSettings.xhttpSettings.extra;
    const text = JSON.stringify(extra).toLowerCase();
    for (const gone of ["masterkeylog", "ma\u017fterkeylog", "certificat", "keyfile", "sockopt", "/etc/", "/root/", "/tmp/", "eth0"]) {
      expect(text, gone).not.toContain(gone);
    }
    // What a link may set stays: padding, headers, a separate download address
    expect(extra).toMatchObject({
      xPaddingBytes: "100-200",
      headers: { "X-Test": "1" },
      downloadSettings: { address: "203.0.113.9", port: 443, tlsSettings: { serverName: "cdn.example.com" }, xhttpSettings: { path: "/down" } },
      xmux: { maxConcurrency: "16-32" },
    });
    // An "extra" that isn't an object is ignored
    const list = parseShareLink(`${LINKS.xhttpReality}`.replace("#", `&extra=${encodeURIComponent('[{"sockopt":{}}]')}#`));
    expect(list.transport.extra).toBeUndefined();
  });

  it("accepts self-signed Hysteria2 when the certificate is pinned", () => {
    const c = buildClientConfig(base({ profiles: [parseShareLink(LINKS.hy2Pinned)] }));
    expect(c.outbounds[0].streamSettings.tlsSettings).toEqual({
      serverName: "www.bing.com",
      alpn: ["h3"],
      pinnedPeerCertSha256: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    });
  });

  it("refuses insecure TLS with a friendly message", () => {
    const p = parseShareLink(LINKS.trojan.replace("security=tls", "security=tls&allowInsecure=1"));
    expect(() => buildClientConfig(base({ profiles: [p] }))).toThrow(/certificate/);
  });
});

it("opts only a single compatible Mac or Android route into prioritisation", () => {
  const p = parseShareLink(LINKS.xhttpReality);
  const options = base({ profiles: [p], platform: "macos", priorityTransfers: true });
  expect(buildClientConfig(options)).toMatchObject({ umbraAdaptive: ["proxy-0"], umbraPriority: true });
  for (const patch of [{ priorityTransfers: false }, { profiles: [p,p] }, { profiles: [parseShareLink(LINKS.hy2)] },
    { profiles: [{ ...p, flow: "xtls-rprx-vision" }] }, { platform: "linux" as const }]) {
    expect(buildClientConfig({ ...options, ...patch })).not.toHaveProperty("umbraPriority");
  }
});

it.each(["macos","android"] as const)("combines both experiments on one supported %s route", (platform) => {
  const p = parseShareLink(LINKS.xhttpReality);
  const options = base({ profiles: [p], platform, bondTransfers: true, priorityTransfers: true });
  expect(buildClientConfig(options)).toMatchObject({ umbraAdaptive: ["proxy-0"], umbraBond: true, umbraPriority: true });
  for (const profiles of [[p,p], [parseShareLink(LINKS.hy2)], [{ ...p, flow: "xtls-rprx-vision" }]]) {
    const config = buildClientConfig({ ...options, profiles });
    expect(config).not.toHaveProperty("umbraBond");
    expect(config).not.toHaveProperty("umbraPriority");
  }
});
