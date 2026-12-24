import { TAGS, type BuildOptions, type ProxyProfile } from "./types";
import { siteGroups } from "./sites";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const proxyTag = (i: number) => `${TAGS.proxyPrefix}-${i}`;

/** Only the stock single-stream Stealth+ transport has been tested with independent pools. */
export function supportsAdaptiveConnections(p: ProxyProfile) {
  const t = p.transport;
  return p.protocol === "vless" && p.security.type === "reality" && t.network === "xhttp"
    && (!t.mode || t.mode === "auto" || t.mode === "stream-one") && !t.extra
    && (!p.encryption || p.encryption === "none");
}

/**
 * XHTTP multiplexing (client side only, so it works with any server):
 * many connections share a few HTTP/2 connections, which blurs the
 * "handshake inside a handshake" pattern censors look for, and each
 * HTTP/2 connection is retired after a random 5–45 minutes, so there's
 * never one long, heavy flow to single out. Xray's default would be 3
 * connections kept for 30–50 minutes.
 */
export const XMUX = {
  maxConcurrency: "16-32",
  cMaxReuseTimes: "64-128",
  hMaxRequestTimes: "600-900",
  hMaxReusableSecs: "300-2700",
};

/** Hysteria2 port hopping: a new server port (and local socket) every 10–30 s */
export const HOP_INTERVAL = "10-30";

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const isIp = (h: string) => IPV4_RE.test(h) || h.includes(":");

/* ------------------------------------------------------------------ */
/* outbounds                                                           */
/* ------------------------------------------------------------------ */

/**
 * Settings a link must never bring along. An XHTTP link's "extra" is free-form JSON that Xray
 * reads as settings, including a whole second connection ("downloadSettings") with its own TLS
 * and socket options. Links come from anywhere (a subscription refreshes by itself), so whatever
 * in there touches this device rather than the connection is left out:
 *   - masterKeyLog: a file Xray writes TLS secrets to (in whole-device mode Xray runs as root)
 *   - certificates / certificateFile / keyFile: files Xray reads
 *   - sockopt / echSockopt: which network interface to bind, which other outbound to dial through
 */
const UNSAFE_LINK_SETTINGS = new Set(["masterkeylog", "certificates", "certificatefile", "keyfile", "sockopt", "echsockopt"]);

/**
 * A link's "extra" without those settings, at any depth. Xray matches setting names without
 * regard to case (and Go folds a few non-ASCII letters onto ASCII ones), so names are compared
 * in lower case and names that aren't plain ASCII are dropped: no real setting has one.
 */
export function safeExtra(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map((v) => safeExtra(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => /^[\x20-\x7e]*$/.test(k) && !UNSAFE_LINK_SETTINGS.has(k.toLowerCase()))
        .map(([k, v]) => [k, safeExtra(v, depth + 1)]),
    );
  }
  return value;
}

function tlsSettings(p: ProxyProfile): Json {
  const s = p.security;
  if (s.allowInsecure && !s.pinnedPeerCertSha256) {
    // Xray refuses allowInsecure since mid-2026. A certificate pin is the safe replacement.
    throw new ConfigError(
      `"${p.name}" skips certificate checks, which the VPN core no longer allows. ` +
        `Ask for a link that includes a certificate pin, or use a real certificate on the server.`,
    );
  }
  const out: Json = {};
  if (s.sni) out.serverName = s.sni;
  out.fingerprint = s.fingerprint || "chrome";
  if (s.alpn?.length) out.alpn = s.alpn;
  if (s.pinnedPeerCertSha256) out.pinnedPeerCertSha256 = s.pinnedPeerCertSha256;
  return out;
}

function realitySettings(p: ProxyProfile): Json {
  const s = p.security;
  if (!s.publicKey) throw new ConfigError(`"${p.name}" is missing its REALITY public key`);
  const out: Json = {
    serverName: s.sni ?? "",
    fingerprint: s.fingerprint && s.fingerprint !== "unsafe" ? s.fingerprint : "chrome",
    password: s.publicKey,
    shortId: s.shortId ?? "",
  };
  if (s.spiderX) out.spiderX = s.spiderX.startsWith("/") ? s.spiderX : `/${s.spiderX}`;
  if (s.mldsa65Verify) out.mldsa65Verify = s.mldsa65Verify;
  return out;
}

function streamSettings(p: ProxyProfile): Json {
  const t = p.transport;
  const ss: Json = { network: t.network, security: p.security.type };

  switch (t.network) {
    case "raw":
      if (t.headerType === "http") {
        ss.rawSettings = {
          header: {
            type: "http",
            request: {
              path: [t.path || "/"],
              ...(t.host ? { headers: { Host: t.host.split(",").map((h) => h.trim()) } } : {}),
            },
          },
        };
      }
      break;
    case "xhttp": {
      const x: Json = { path: t.path || "/" };
      if (t.host) x.host = t.host;
      if (t.mode) x.mode = t.mode;
      // Xray reads everything but host/path/mode from "extra" when a link has one,
      // so our multiplexing goes in there unless the link brings its own.
      const extra = t.extra && !Array.isArray(t.extra) ? (safeExtra(t.extra) as Json) : undefined;
      if (extra) x.extra = "xmux" in extra ? extra : { ...extra, xmux: XMUX };
      else x.xmux = XMUX;
      ss.xhttpSettings = x;
      break;
    }
    case "ws":
      ss.wsSettings = { path: t.path || "/", ...(t.host ? { host: t.host } : {}) };
      break;
    case "httpupgrade":
      ss.httpupgradeSettings = { path: t.path || "/", ...(t.host ? { host: t.host } : {}) };
      break;
    case "grpc":
      ss.grpcSettings = {
        serviceName: t.serviceName ?? "",
        ...(t.authority ? { authority: t.authority } : {}),
        ...(t.multiMode ? { multiMode: true } : {}),
      };
      break;
    case "hysteria":
      break;
    case "kcp":
      throw new ConfigError(`"${p.name}" uses mKCP, which isn't supported. Use REALITY, XHTTP or Hysteria2.`);
  }

  if (p.security.type === "tls") ss.tlsSettings = tlsSettings(p);
  if (p.security.type === "reality") {
    if (!["raw", "xhttp", "grpc"].includes(t.network))
      throw new ConfigError(`"${p.name}": REALITY only works with the TCP, XHTTP or gRPC transports`);
    ss.realitySettings = realitySettings(p);
  }

  // Resolve the server's hostname with Xray's own DNS (see buildDns) instead of the
  // OS resolver – the OS resolver may itself be going through the tunnel.
  if (!isIp(p.address)) ss.sockopt = { domainStrategy: "UseIPv4v6" };
  return ss;
}

function hysteriaOutbound(p: ProxyProfile, tag: string): Json {
  const tls = { ...tlsSettings(p), alpn: ["h3"] }; // throws the friendly error for unpinned insecure links
  delete (tls as Json).fingerprint; // QUIC has no uTLS fingerprint
  const h = p.hysteria ?? {};
  const finalmask: Json = {};
  const udp: Json[] = [];
  if (h.obfsPassword) udp.push({ type: "salamander", settings: { password: h.obfsPassword } });
  // Port hopping goes last: Xray 26.10.31 refuses it anywhere else ("incorrect index")
  if (h.hopPorts) {
    const every = h.hopInterval && h.hopInterval >= 5 ? String(h.hopInterval) : HOP_INTERVAL;
    udp.push({ type: "udphop", settings: { mode: "intervalLocal,intervalRemote", interval: every, remotePorts: h.hopPorts } });
  }
  if (udp.length) finalmask.udp = udp;
  const quic: Json = { congestion: "bbr" };
  if (h.upMbps) {
    quic.congestion = "brutal";
    quic.brutalUp = `${h.upMbps} mbps`;
    if (h.downMbps) quic.brutalDown = `${h.downMbps} mbps`;
  }
  finalmask.quicParams = quic;

  const ss: Json = {
    network: "hysteria",
    security: "tls",
    tlsSettings: tls,
    hysteriaSettings: { version: 2, auth: p.password ?? "" },
    finalmask,
  };
  if (!isIp(p.address)) ss.sockopt = { domainStrategy: "UseIPv4v6" };
  return {
    tag,
    protocol: "hysteria",
    settings: { version: 2, address: p.address, port: p.port },
    streamSettings: ss,
  };
}

export function buildOutbound(p: ProxyProfile, tag: string): Json {
  switch (p.protocol) {
    case "vless":
      return {
        tag,
        protocol: "vless",
        settings: {
          address: p.address,
          port: p.port,
          id: p.uuid,
          encryption: p.encryption || "none",
          ...(p.flow && p.transport.network === "raw" ? { flow: p.flow } : {}),
        },
        streamSettings: streamSettings(p),
      };
    case "vmess":
      return {
        tag,
        protocol: "vmess",
        settings: { address: p.address, port: p.port, id: p.uuid, security: p.method || "auto" },
        streamSettings: streamSettings(p),
      };
    case "trojan":
      return {
        tag,
        protocol: "trojan",
        settings: { address: p.address, port: p.port, password: p.password },
        streamSettings: streamSettings(p),
      };
    case "shadowsocks":
      return {
        tag,
        protocol: "shadowsocks",
        settings: { address: p.address, port: p.port, method: p.method, password: p.password, uot: true },
        streamSettings: streamSettings(p),
      };
    case "hysteria2":
      return hysteriaOutbound(p, tag);
  }
}

/* ------------------------------------------------------------------ */
/* inbounds                                                            */
/* ------------------------------------------------------------------ */

/**
 * Sniff the real domain out of TLS/HTTP/QUIC and use it as the destination
 * (routeOnly: false). In China the ISP's DNS returns fake IPs for blocked sites;
 * overriding with the sniffed domain lets the server resolve it correctly instead.
 */
const sniffing = { enabled: true, destOverride: ["http", "tls", "quic"], routeOnly: false };

function buildInbounds(o: BuildOptions): Json[] {
  const listen = o.allowLan && o.target === "desktop-proxy" ? "0.0.0.0" : "127.0.0.1";
  const local: Json[] = [
    {
      tag: TAGS.socksIn,
      protocol: "socks",
      listen,
      port: o.ports.socks,
      settings: { udp: true, auth: "noauth" },
      sniffing,
    },
  ];
  if (o.target === "desktop-proxy") {
    local.push({
      tag: TAGS.httpIn,
      protocol: "http",
      listen,
      port: o.ports.http,
      settings: {},
      sniffing,
    });
    return local;
  }
  if (o.target === "desktop-tun") {
    const tun: Json = {
      tag: TAGS.tunIn,
      protocol: "tun",
      settings: {
        mtu: 1500,
        gateway: ["172.19.0.1/30"],
        dns: ["172.19.0.2"],
        autoSystemRoutingTable: ["0.0.0.0/0", "::/0"],
        autoOutboundsInterface: "auto",
      },
      sniffing,
    };
    if (o.platform === "windows") {
      tun.settings.name = "umbra";
      tun.settings.desc = "umbra";
      // Windows asks every network adapter for DNS at once – block that so nothing leaks
      tun.settings.autoSystemWfpBlockLeak = ["dns"];
    } else if (o.platform === "linux") {
      tun.settings.autoSystemDnsToGateway = true;
    }
    // On macOS the core picks a free utunN name itself.
    // The local SOCKS inbound stays so the app can measure latency through the tunnel.
    return [tun, ...local];
  }
  // mobile: the OS (VpnService / NEPacketTunnelProvider) owns routes and DNS;
  // the core only reads packets from the file descriptor in XRAY_TUN_FD.
  // No local SOCKS port on phones – other apps could use it.
  return [{ tag: TAGS.tunIn, protocol: "tun", settings: { name: "xray0", MTU: 1500 }, sniffing }];
}

/* ------------------------------------------------------------------ */
/* DNS + routing                                                       */
/* ------------------------------------------------------------------ */

/** The domestic DNS rule matches an IP, never a hostname. Keep IPv6 intact. */
function resolverIp(value: string): string | null {
  if (IPV4_RE.test(value) && value.split(".").every((part) => +part <= 255 && String(+part) === part)) return value;
  if (!value.includes(":") || !/^[0-9a-f:.]+$/i.test(value)) return null;
  try {
    return new URL(`https://[${value}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

export function validDns(value: string, local: boolean): boolean {
  if (resolverIp(value)) return true;
  if (local && /^\d+(?:\.\d+){3}:\d{1,5}$/.test(value)) {
    const [host, port] = value.split(":");
    return !!resolverIp(host!) && Number(port) > 0 && Number(port) <= 65535;
  }
  if (!/^https:\/\/[^/\s]+/.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.password || url.username || url.hash || url.port === "0") return false;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    return !local || !!resolverIp(host);
  } catch {
    return false;
  }
}

function domesticIpOf(value: string): string {
  if (!validDns(value, true)) throw new Error("Local DNS needs an IP address, optionally with a port or in an HTTPS URL.");
  return resolverIp(value) ?? (value.startsWith("https://")
    ? new URL(value).hostname.replace(/^\[|\]$/g, "")
    : value.split(":")[0]!);
}

/**
 * A DNS server entry for the domestic resolver. Xray won't take "IP:port" as an address (it reads
 * it as a URL), so that becomes the address and the port; anything else is used as it is.
 */
function domesticServer(domestic: string): (entry: Json) => Json {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(domestic.trim());
  return m ? (entry) => ({ address: m[1], port: Number(m[2]), ...entry }) : (entry) => ({ address: domestic, ...entry });
}

function buildDns(o: BuildOptions): Json {
  const remote = o.remoteDns || "https://1.1.1.1/dns-query";
  const domestic = domesticServer(o.domesticDns || "223.5.5.5");
  const serverDomains = [...new Set(o.profiles.map((p) => p.address).filter((h) => !isIp(h)))];
  const servers: (Json | string)[] = [];
  // Server hostnames are resolved directly (they must be reachable before the tunnel exists)
  if (serverDomains.length) servers.push(domestic({ domains: serverDomains.map((d) => `full:${d}`), skipFallback: true }));
  // The user's own sites, in the routing rules' order: through-the-VPN ones are looked up through
  // the tunnel even when they're Chinese, and only there (finalQuery: if the tunnel's resolver
  // doesn't answer, the name must not go to the domestic one in plain text instead); direct ones
  // at home, so they get the servers nearest to where they connect from
  for (const g of siteGroups(o.proxySites, o.directSites))
    servers.push(
      g.via === "proxy"
        ? { address: remote, domains: g.domains, skipFallback: true, finalQuery: true }
        : domestic({ domains: g.domains, skipFallback: true }),
    );
  if (o.routing === "smart") servers.push(domestic({ domains: ["geosite:cn"], expectedIPs: ["geoip:cn"], skipFallback: true }));
  servers.push(remote);
  return { tag: TAGS.dnsInternal, queryStrategy: "UseIPv4", servers };
}

function buildRouting(o: BuildOptions, toProxy: Json): Json {
  const domesticIp = domesticIpOf(o.domesticDns || "223.5.5.5");
  const rules: Json[] = [];
  if (o.target !== "desktop-proxy") {
    // Hijack every DNS query entering the tunnel so it can't leak or be poisoned
    rules.push({ inboundTag: [TAGS.tunIn], port: "53", outboundTag: TAGS.dnsOut });
  }
  rules.push({ inboundTag: [TAGS.dnsInternal], ip: [domesticIp], outboundTag: TAGS.direct });
  rules.push({ inboundTag: [TAGS.dnsInternal], ...toProxy });
  rules.push({ ip: ["geoip:private"], outboundTag: TAGS.direct });
  if (o.blockAds) rules.push({ domain: ["geosite:category-ads-all"], outboundTag: TAGS.block });
  // The user's own sites come before Smart routing, the most specific first (see siteGroups)
  for (const g of siteGroups(o.proxySites, o.directSites))
    rules.push(g.via === "proxy" ? { domain: g.domains, ...toProxy } : { domain: g.domains, outboundTag: TAGS.direct });
  if (o.routing === "smart") {
    rules.push({ domain: ["geosite:cn"], outboundTag: TAGS.direct });
    rules.push({ ip: ["geoip:cn"], outboundTag: TAGS.direct });
  }
  rules.push({ network: "tcp,udp", ...toProxy });
  return { domainStrategy: "IPIfNonMatch", rules };
}

/* ------------------------------------------------------------------ */
/* public                                                              */
/* ------------------------------------------------------------------ */

/**
 * Builds a complete Xray-core client config.
 *
 * With several profiles, every server becomes its own outbound (proxy-0, proxy-1, …)
 * and a leastPing balancer, fed by the observatory, always routes through the fastest
 * server that currently works. If one gets blocked, traffic moves to the next one
 * automatically.
 */
export function buildClientConfig(o: BuildOptions): Json {
  if (!o.profiles.length) throw new ConfigError("No servers to connect to");
  const proxies = o.profiles.map((p, i) => buildOutbound(p, proxyTag(i)));
  const auto = proxies.length > 1;
  const toProxy: Json = auto ? { balancerTag: TAGS.balancer } : { outboundTag: proxyTag(0) };

  const outbounds: Json[] = [
    ...proxies,
    { tag: TAGS.direct, protocol: "freedom", settings: {}, streamSettings: { sockopt: { domainStrategy: "UseIPv4v6" } } },
    { tag: TAGS.block, protocol: "blackhole", settings: {} },
  ];
  if (o.target !== "desktop-proxy") outbounds.push({ tag: TAGS.dnsOut, protocol: "dns", settings: {} });

  const routing = buildRouting(o, toProxy);
  const config: Json = {
    log: { loglevel: o.logLevel ?? "warning", access: "none" },
    dns: buildDns(o),
    inbounds: buildInbounds(o),
    outbounds,
    routing,
    stats: {},
    policy: {
      levels: { "0": { handshake: 6, connIdle: 300, uplinkOnly: 1, downlinkOnly: 1 } },
      system: {
        statsOutboundUplink: true,
        statsOutboundDownlink: true,
      },
    },
  };
  // Desktop reads counters over HTTP; on phones the native bridge reads them in-process.
  if (o.target !== "mobile") config.metrics = { tag: "metrics", listen: `127.0.0.1:${o.ports.metrics}` };

  // Keep the original handlers and routing intact. Only Umbra's native wrapper reads
  // this list, after Xray has picked a server. Stock Xray safely ignores the marker.
  const bond = o.bondTransfers === true && o.profiles.length === 1 && !o.profiles[0]?.flow;
  const priority = !bond && o.priorityTransfers === true && o.profiles.length === 1 && !o.profiles[0]?.flow;
  if ((o.adaptiveConnections === true || bond || priority) && (o.platform === "android" || o.platform === "macos")) {
    const tags = o.profiles.flatMap((p, i) => supportsAdaptiveConnections(p) ? [proxyTag(i)] : []);
    if (tags.length) config.umbraAdaptive = tags;
    if (bond && tags.length === 1) config.umbraBond = true;
    if (priority && tags.length === 1) config.umbraPriority = true;
  }

  if (auto) {
    routing.balancers = [
      {
        tag: TAGS.balancer,
        selector: [`${TAGS.proxyPrefix}-`],
        strategy: { type: "leastPing" },
        fallbackTag: proxyTag(0),
      },
    ];
    config.observatory = {
      subjectSelector: [`${TAGS.proxyPrefix}-`],
      probeURL: o.probeUrl ?? "https://www.gstatic.com/generate_204",
      // Refresh a small choice of routes faster. Keep large fleets at the old
      // cadence to avoid waking the radio and fanning out too many probes.
      probeInterval: (o.platform === "android" || o.platform === "macos") && o.profiles.length <= 4 ? "15s" : "30s",
      enableConcurrency: true,
    };
  }
  return config;
}
