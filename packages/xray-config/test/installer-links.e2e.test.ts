/**
 * Helper for apps/server/test/e2e.sh: turns the installer's share links into
 * client configs with the app's own parser + builder. Not part of `pnpm test`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { buildClientConfig, parseShareLinks } from "../src";

const linksFile = process.env.UMBRA_E2E_LINKS;
const out = process.env.UMBRA_E2E_OUT;
// Optional: the profile names to expect ("|"-separated), and where the local ports start
const expected = (
  process.env.UMBRA_E2E_PROFILES ?? "E2E Test · Stealth|E2E Test · Stealth+|E2E Test · Turbo|E2E Test · Turbo Hop"
).split("|");
const base = Number(process.env.UMBRA_E2E_PORT_BASE ?? 29180);

test.skipIf(!linksFile || !out)("build client configs from installer links", () => {
  const { profiles, errors } = parseShareLinks(readFileSync(linksFile!, "utf8"));
  expect(errors).toEqual([]);
  expect(profiles.map((p) => p.profile.name)).toEqual(expected);
  const ports: string[] = [];
  const write = (key: string, list: typeof profiles, i: number) => {
    const socks = base + i;
    const cfg: any = buildClientConfig({
      profiles: list.map((p) => p.profile),
      target: "desktop-proxy",
      routing: "global",
      blockAds: false,
      ports: { socks, http: base + 100 + i, metrics: base + 200 + i },
    });
    // the test website is on 127.0.0.1, which the app normally keeps off the tunnel
    cfg.routing.rules = cfg.routing.rules.filter((r: any) => !r.ip?.includes("geoip:private"));
    if (cfg.observatory) Object.assign(cfg.observatory, { probeURL: "http://127.0.0.1:29090/", probeInterval: "2s" });
    // hop as often as Xray allows, so the test sees several hops
    for (const o of cfg.outbounds) for (const m of o.streamSettings?.finalmask?.udp ?? []) if (m.type === "udphop") m.settings.interval = "5";
    writeFileSync(`${out}/client-${key}.json`, JSON.stringify(cfg));
    ports.push(`${socks} ${key}`);
  };
  profiles.forEach((p, i) => write(p.profile.name.split("· ")[1]!.replace("+", "plus").replace(" ", "-"), [p], i));
  write("automatic", profiles, 9);
  writeFileSync(`${out}/ports.txt`, ports.join("\n") + "\n");
});
