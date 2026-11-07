import { describe, expect, it } from "vitest";
import { countryFromName, parseShareLink, parseShareLinks, stripFlag, toShareLink } from "../src";
import { LINKS } from "./fixtures";

describe("parseShareLink", () => {
  it("parses VLESS + REALITY + Vision", () => {
    const p = parseShareLink(LINKS.reality);
    expect(p).toMatchObject({
      protocol: "vless",
      address: "198.51.100.7",
      port: 443,
      uuid: "2b7e1516-28ae-4d2a-a6ab-f7158809cf4f",
      flow: "xtls-rprx-vision",
      encryption: "none",
      transport: { network: "raw" },
      security: { type: "reality", sni: "www.microsoft.com", fingerprint: "chrome", shortId: "6ba85179", spiderX: "/" },
    });
    expect(p.name).toBe("🇯🇵 Tokyo Home");
  });

  it("parses VLESS + XHTTP + REALITY on a hostname", () => {
    const p = parseShareLink(LINKS.xhttpReality);
    expect(p.transport).toMatchObject({ network: "xhttp", path: "/api", mode: "auto" });
    expect(p.flow).toBeUndefined();
    expect(p.address).toBe("home.example.net");
  });

  it("parses VLESS over WebSocket + TLS (CDN)", () => {
    const p = parseShareLink(LINKS.cdnWs);
    expect(p.transport).toMatchObject({ network: "ws", path: "/ws?ed=2048", host: "cdn.example.com" });
    expect(p.security.alpn).toEqual(["h2", "http/1.1"]);
  });

  it("parses Hysteria2 with salamander + port hopping", () => {
    const p = parseShareLink(LINKS.hy2);
    expect(p).toMatchObject({
      protocol: "hysteria2",
      password: "correct-horse-battery",
      security: { type: "tls", sni: "www.bing.com" },
      hysteria: { obfsPassword: "staple", hopPorts: "20000-50000" },
    });
  });

  it("parses hy2:// with IPv6", () => {
    const p = parseShareLink(LINKS.hy2Short);
    expect(p.address).toBe("2001:db8::1");
    expect(p.port).toBe(8443);
  });

  it("parses Trojan over gRPC multi", () => {
    const p = parseShareLink(LINKS.trojan);
    expect(p.transport).toMatchObject({ network: "grpc", serviceName: "tun", multiMode: true });
    expect(p.security.type).toBe("tls");
  });

  it("parses Shadowsocks 2022 (plain userinfo) and legacy base64", () => {
    expect(parseShareLink(LINKS.ss2022)).toMatchObject({
      method: "2022-blake3-aes-128-gcm",
      password: "ZHVtbXlrZXlkdW1teWtleQ==",
      port: 8388,
    });
    expect(parseShareLink(LINKS.ssLegacy)).toMatchObject({ method: "aes-256-gcm", password: "password" });
  });

  it("parses VMess base64 JSON", () => {
    const p = parseShareLink(LINKS.vmess);
    expect(p).toMatchObject({ protocol: "vmess", address: "vm.example.com", transport: { network: "ws", path: "/vm" } });
  });

  it("rejects junk with readable errors", () => {
    expect(() => parseShareLink("hello")).toThrow(/doesn't look like/);
    expect(() => parseShareLink("socks://a@b:1")).toThrow(/aren't supported/);
    expect(() => parseShareLink("vless://id@host:443?security=reality")).toThrow(/public key/);
  });
});

describe("parseShareLinks", () => {
  it("handles base64 subscriptions with mixed links and errors", () => {
    const body = Buffer.from([LINKS.reality, LINKS.hy2, "garbage://x"].join("\n")).toString("base64");
    const r = parseShareLinks(body);
    expect(r.profiles).toHaveLength(2);
    expect(r.errors).toHaveLength(1);
  });

  it("handles several links pasted on one line", () => {
    const r = parseShareLinks(`${LINKS.reality} ${LINKS.trojan}`);
    expect(r.profiles).toHaveLength(2);
  });
});

describe("helpers", () => {
  it("reads country flags", () => {
    expect(countryFromName("🇯🇵 Tokyo")).toBe("JP");
    expect(countryFromName("Home")).toBeUndefined();
    expect(stripFlag("🇯🇵 Tokyo")).toBe("Tokyo");
  });

  it("round-trips share links", () => {
    for (const link of Object.values(LINKS)) {
      const p = parseShareLink(link);
      const again = parseShareLink(toShareLink(p));
      expect(again).toEqual(p);
    }
  });
});
