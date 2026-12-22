/**
 * Runs every generated config through the real Xray core (`xray run -test`).
 * Enabled when XRAY_BIN points to an xray binary and XRAY_LOCATION_ASSET to a
 * folder with geoip.dat / geosite.dat:
 *
 *   XRAY_BIN=/path/to/xray XRAY_LOCATION_ASSET=/path/to/geo pnpm test
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildClientConfig, parseShareLink, type BuildOptions, type ConfigTarget } from "../src";
import { LINKS } from "./fixtures";

const bin = process.env.XRAY_BIN;
const dir = bin ? mkdtempSync(join(tmpdir(), "umbra-xray-")) : "";

function xrayTest(name: string, cfg: object) {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  try {
    return execFileSync(bin!, ["run", "-test", "-c", file], { encoding: "utf8", stdio: "pipe" });
  } catch (e: any) {
    throw new Error(`xray rejected ${name}:\n${e.stdout}\n${e.stderr}`);
  }
}

describe.skipIf(!bin)("generated configs pass `xray run -test`", () => {
  const targets: [ConfigTarget, BuildOptions["platform"]][] = [
    ["desktop-proxy", "macos"],
    ["desktop-tun", "macos"],
    ["desktop-tun", "windows"],
    ["desktop-tun", "linux"],
    ["mobile", "android"],
  ];
  const opts = (over: Partial<BuildOptions>): BuildOptions => ({
    profiles: [],
    target: "desktop-proxy",
    routing: "smart",
    blockAds: true,
    ports: { socks: 10808, http: 10809, metrics: 10813 },
    ...over,
  });

  for (const [key, link] of Object.entries(LINKS)) {
    it(`single server: ${key}`, () => {
      const out = xrayTest(`single-${key}`, buildClientConfig(opts({ profiles: [parseShareLink(link)] })));
      expect(out).toMatch(/Configuration OK/);
    });
  }

  for (const [target, platform] of targets) {
    if (platform === "macos" || platform === "android") {
      it(`adaptive Stealth+ remains a valid stock Xray config: ${target}`, () => {
        const cfg = buildClientConfig(opts({ profiles: [parseShareLink(LINKS.xhttpReality)], target, platform, adaptiveConnections: true }));
        expect(cfg.umbraAdaptive).toEqual(["proxy-0"]);
        expect(xrayTest(`adaptive-${target}`, cfg)).toMatch(/Configuration OK/);
      });
    }
    it(`the user's own sites: ${target} (${platform})`, () => {
      const profiles = [LINKS.reality, LINKS.hy2].map((l) => parseShareLink(l));
      const cfg = buildClientConfig(
        opts({ profiles, target, platform, proxySites: ["bilibili.com", "youtube.com"], directSites: ["example.org", "中国.中国"] }),
      );
      expect(xrayTest(`sites-${target}-${platform}`, cfg)).toMatch(/Configuration OK/);
    });

    it(`sites inside each other, a local resolver with a port: ${target} (${platform})`, () => {
      for (const routing of ["smart", "global"] as const) {
        const cfg = buildClientConfig(
          opts({
            profiles: [parseShareLink(LINKS.reality)],
            target,
            platform,
            routing,
            domesticDns: "114.114.114.114:53",
            proxySites: ["google.com", "r.q.p.com", "example.com"],
            directSites: ["dl.google.com", "p.com", "q.p.com", "s.r.q.p.com", "example.com"],
          }),
        );
        expect(xrayTest(`nested-${routing}-${target}-${platform}`, cfg)).toMatch(/Configuration OK/);
      }
    });
  }

  for (const [target, platform] of targets) {
    it(`automatic failover: ${target} (${platform})`, () => {
      const profiles = [LINKS.reality, LINKS.xhttpReality, LINKS.hy2, LINKS.cdnWs].map((l) => parseShareLink(l));
      const out = xrayTest(`auto-${target}-${platform}`, buildClientConfig(opts({ profiles, target, platform })));
      expect(out).toMatch(/Configuration OK/);
    });
  }

  it.each(["2400:3200::1", "https://[2400:3200::1]/dns-query"])("Android local IPv6 DNS %s", (domesticDns) => {
    const cfg = buildClientConfig(opts({ profiles: [parseShareLink(LINKS.reality)], target: "mobile", platform: "android", domesticDns }));
    expect(xrayTest(domesticDns.startsWith("https") ? "ipv6-doh" : "ipv6-dns", cfg)).toMatch(/Configuration OK/);
  });

  it("global routing without ad blocking", () => {
    const out = xrayTest(
      "global",
      buildClientConfig(opts({ profiles: [parseShareLink(LINKS.reality)], routing: "global", blockAds: false })),
    );
    expect(out).toMatch(/Configuration OK/);
  });
});
