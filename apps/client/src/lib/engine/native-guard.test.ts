/**
 * The desktop engine looks every config over before Xray runs it
 * (tauri-plugin-vpn/src/desktop/guard.rs) and refuses what the app's configs never contain. This
 * keeps a set of real configs for that code's own tests, so a change to the config builder that
 * the guard would refuse shows up there and not on someone's computer.
 *
 * When this fails because the builder changed on purpose:
 *   UPDATE_FIXTURES=1 pnpm --filter @umbra/client test
 *   cargo test --manifest-path apps/client/src-tauri/Cargo.toml -p tauri-plugin-vpn
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildClientConfig, parseShareLink, type BuildOptions } from "@umbra/xray-config";
import { LINKS } from "../../../../../packages/xray-config/test/fixtures";

const FIXTURE = fileURLToPath(new URL("../../../tauri-plugin-vpn/src/desktop/fixtures/built-configs.json", import.meta.url));

const extra = encodeURIComponent(JSON.stringify({ xPaddingBytes: "100-200", downloadSettings: { address: "203.0.113.9", port: 443, network: "xhttp", security: "tls" } }));
const profiles = [...Object.values(LINKS), LINKS.xhttpReality.replace("#", `&extra=${extra}#`)].map(parseShareLink);
const ports = { socks: 10808, http: 10809, metrics: 10813 };
const base: Omit<BuildOptions, "target"> = { profiles, routing: "smart", blockAds: true, ports, logLevel: "warning" };

/** Every kind of config a desktop app hands to the engine, with every kind of server link in it */
const built = () => [
  { mode: "proxy", config: buildClientConfig({ ...base, target: "desktop-proxy", platform: "linux" }) },
  { mode: "proxy", config: buildClientConfig({ ...base, target: "desktop-proxy", platform: "windows", allowLan: true, routing: "global", blockAds: false }) },
  { mode: "proxy", config: buildClientConfig({ ...base, target: "desktop-proxy", platform: "macos", profiles: [profiles[0]!] }) },
  { mode: "tun", config: buildClientConfig({ ...base, target: "desktop-tun", platform: "linux", allowLan: true }) },
  { mode: "tun", config: buildClientConfig({ ...base, target: "desktop-tun", platform: "macos", adaptiveConnections: true }) },
  { mode: "tun", config: buildClientConfig({ ...base, target: "desktop-tun", platform: "windows", logLevel: "debug" }) },
  // The user's own sites, in both modes
  { mode: "proxy", config: buildClientConfig({ ...base, target: "desktop-proxy", platform: "macos", proxySites: ["bilibili.com"], directSites: ["example.org"] }) },
  { mode: "tun", config: buildClientConfig({ ...base, target: "desktop-tun", platform: "macos", routing: "global", directSites: ["example.org", "example.net"] }) },
  // Sites inside each other (more groups, finalQuery), and a local resolver written as IP:port
  {
    mode: "tun",
    config: buildClientConfig({
      ...base,
      target: "desktop-tun",
      platform: "windows",
      domesticDns: "114.114.114.114:53",
      proxySites: ["google.com", "private.example.org"],
      directSites: ["dl.google.com", "example.org"],
    }),
  },
];

describe("configs for the desktop engine's guard", () => {
  it("are the ones its tests check", () => {
    const now = `${JSON.stringify(built(), null, 1)}\n`;
    if (process.env.UPDATE_FIXTURES || !existsSync(FIXTURE)) writeFileSync(FIXTURE, now);
    expect(readFileSync(FIXTURE, "utf8"), "the config builder changed: see the top of this file").toBe(now);
  });
});
