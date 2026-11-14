import type { Network, ProxyProfile, Security, TransportOptions } from "./types";

export class ShareLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShareLinkError";
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, "%20"));
  } catch {
    return s;
  }
};

/** Accepts standard and URL-safe base64, with or without padding. */
export function decodeBase64(input: string): string {
  let s = input.trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const looksLikeBase64 = (s: string) => /^[A-Za-z0-9+/_=\-\s]+$/.test(s) && s.replace(/\s/g, "").length >= 8;

interface UrlParts {
  scheme: string;
  userinfo: string;
  host: string;
  /** Raw port section (may be a hysteria2 multi-port spec like "443,20000-30000") */
  portSpec: string;
  params: URLSearchParams;
  name: string;
}

function splitUrl(link: string): UrlParts {
  const m = /^([a-z0-9+]+):\/\/(?:([^@/?#]*)@)?(\[[^\]]+\]|[^:/?#]+)(?::([0-9,\-]+))?\/?(\?[^#]*)?(#.*)?$/i.exec(
    link.trim(),
  );
  if (!m) throw new ShareLinkError("Invalid link format");
  return {
    scheme: m[1]!.toLowerCase(),
    userinfo: m[2] ?? "",
    host: m[3]!.replace(/^\[|\]$/g, ""),
    portSpec: m[4] ?? "",
    params: new URLSearchParams(m[5] ?? ""),
    name: m[6] ? safeDecode(m[6].slice(1)) : "",
  };
}

function firstPort(spec: string, fallback?: number): number {
  const n = parseInt(spec.split(/[,-]/)[0] ?? "", 10);
  if (Number.isFinite(n) && n > 0 && n < 65536) return n;
  if (fallback) return fallback;
  throw new ShareLinkError("Missing or invalid port");
}

/** "AB:CD:…" or "abcd…" → lowercase hex without separators (comma lists kept) */
const normalizePin = (v: string) =>
  v
    .split(",")
    .map((x) => x.replace(/[:\s]/g, "").toLowerCase())
    .filter(Boolean)
    .join(",");

const truthy = (v: string | null) => v === "1" || v === "true" || v === "yes";

const list = (v: string | null | undefined) =>
  v
    ? v
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : undefined;

function normalizeNetwork(type: string | null | undefined): Network {
  switch ((type ?? "").toLowerCase()) {
    case "":
    case "tcp":
    case "raw":
      return "raw";
    case "xhttp":
    case "splithttp":
      return "xhttp";
    case "ws":
    case "websocket":
      return "ws";
    case "grpc":
    case "gun":
      return "grpc";
    case "httpupgrade":
      return "httpupgrade";
    case "kcp":
    case "mkcp":
      return "kcp";
    case "h2":
    case "http":
      // HTTP/2 transport was removed from Xray; XHTTP is its successor and speaks h2 too.
      return "xhttp";
    default:
      throw new ShareLinkError(`Unsupported transport "${type}"`);
  }
}

function normalizeSecurity(s: string | null | undefined, fallback: Security = "none"): Security {
  const v = (s ?? "").toLowerCase();
  if (v === "reality") return "reality";
  if (v === "tls" || v === "xtls") return "tls";
  if (v === "none" || v === "") return v === "" ? fallback : "none";
  throw new ShareLinkError(`Unsupported security "${s}"`);
}

function parseExtra(v: string | null): Record<string, unknown> | undefined {
  if (!v) return undefined;
  try {
    const o = JSON.parse(v);
    return o && typeof o === "object" && !Array.isArray(o) ? o : undefined;
  } catch {
    return undefined;
  }
}

/** Transport + TLS/REALITY section shared by vless:// and trojan:// links */
function transportFromParams(p: URLSearchParams, defaultSecurity: Security): Pick<ProxyProfile, "transport" | "security"> {
  const network = normalizeNetwork(p.get("type"));
  const transport: TransportOptions = { network };
  const path = p.get("path");
  const host = p.get("host");
  switch (network) {
    case "ws":
    case "httpupgrade":
      transport.path = path ?? "/";
      if (host) transport.host = host;
      break;
    case "xhttp":
      transport.path = path ?? "/";
      if (host) transport.host = host;
      if (p.get("mode")) transport.mode = p.get("mode")!;
      transport.extra = parseExtra(p.get("extra"));
      break;
    case "grpc":
      transport.serviceName = p.get("serviceName") ?? p.get("path") ?? "";
      if (p.get("authority")) transport.authority = p.get("authority")!;
      if (p.get("mode") === "multi") transport.multiMode = true;
      break;
    case "kcp":
      if (p.get("headerType")) transport.headerType = p.get("headerType")!;
      if (p.get("seed")) transport.seed = p.get("seed")!;
      break;
    case "raw":
      if (p.get("headerType") === "http") {
        transport.headerType = "http";
        if (path) transport.path = path;
        if (host) transport.host = host;
      }
      break;
  }

  const type = normalizeSecurity(p.get("security"), defaultSecurity);
  const security: ProxyProfile["security"] = { type };
  if (type !== "none") {
    const sni = p.get("sni") ?? p.get("peer") ?? p.get("serverName");
    if (sni) security.sni = sni;
    if (p.get("fp")) security.fingerprint = p.get("fp")!;
    const alpn = list(p.get("alpn"));
    if (alpn) security.alpn = alpn;
  }
  if (type === "tls" && (truthy(p.get("allowInsecure")) || truthy(p.get("insecure")))) security.allowInsecure = true;
  if (type === "tls" && p.get("pcs")) security.pinnedPeerCertSha256 = normalizePin(p.get("pcs")!);
  if (type === "reality") {
    const pbk = p.get("pbk") ?? p.get("publicKey");
    if (!pbk) throw new ShareLinkError("REALITY link is missing its public key (pbk)");
    security.publicKey = pbk;
    security.shortId = p.get("sid") ?? "";
    if (p.get("spx")) security.spiderX = p.get("spx")!;
    if (p.get("pqv")) security.mldsa65Verify = p.get("pqv")!;
  }
  return { transport, security };
}

/* ------------------------------------------------------------------ */
/* per-protocol parsers                                                */
/* ------------------------------------------------------------------ */

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function parseVless(link: string): ProxyProfile {
  const u = splitUrl(link);
  const uuid = safeDecode(u.userinfo);
  if (!uuid) throw new ShareLinkError("VLESS link is missing its user id");
  if (!UUID_RE.test(uuid) && uuid.length > 30) throw new ShareLinkError("VLESS user id is not valid");
  const { transport, security } = transportFromParams(u.params, "none");
  const flow = u.params.get("flow") || undefined;
  return {
    protocol: "vless",
    name: u.name || u.host,
    address: u.host,
    port: firstPort(u.portSpec),
    uuid,
    encryption: u.params.get("encryption") || "none",
    // Vision only works over the raw transport; ignore a stray flow on other transports
    flow: transport.network === "raw" ? flow : undefined,
    transport,
    security,
  };
}

function parseTrojan(link: string): ProxyProfile {
  const u = splitUrl(link);
  const password = safeDecode(u.userinfo);
  if (!password) throw new ShareLinkError("Trojan link is missing its password");
  const { transport, security } = transportFromParams(u.params, "tls");
  return {
    protocol: "trojan",
    name: u.name || u.host,
    address: u.host,
    port: firstPort(u.portSpec, 443),
    password,
    transport,
    security,
  };
}

function parseHysteria2(link: string): ProxyProfile {
  const u = splitUrl(link.replace(/^hy2:\/\//i, "hysteria2://"));
  const p = u.params;
  const password = safeDecode(u.userinfo);
  if (!password) throw new ShareLinkError("Hysteria2 link is missing its password");
  const obfs = p.get("obfs");
  if (obfs && obfs !== "salamander") throw new ShareLinkError(`Unsupported Hysteria2 obfuscation "${obfs}"`);
  const hop = p.get("mport") ?? (u.portSpec.includes(",") || u.portSpec.includes("-") ? u.portSpec : null);
  const alpn = list(p.get("alpn"));
  return {
    protocol: "hysteria2",
    name: u.name || u.host,
    address: u.host,
    port: firstPort(u.portSpec, 443),
    password,
    transport: { network: "hysteria" },
    security: {
      type: "tls",
      sni: p.get("sni") ?? p.get("peer") ?? undefined,
      alpn: alpn ?? ["h3"],
      allowInsecure: truthy(p.get("insecure")) || truthy(p.get("allowInsecure")) || undefined,
      pinnedPeerCertSha256: p.get("pinSHA256") ? normalizePin(p.get("pinSHA256")!) : undefined,
    },
    hysteria: {
      obfsPassword: obfs ? (p.get("obfs-password") ?? p.get("obfsParam") ?? "") : undefined,
      hopPorts: hop || undefined,
      hopInterval: p.get("hopInterval") ? parseInt(p.get("hopInterval")!, 10) || undefined : undefined,
      upMbps: p.get("upmbps") ? parseInt(p.get("upmbps")!, 10) || undefined : undefined,
      downMbps: p.get("downmbps") ? parseInt(p.get("downmbps")!, 10) || undefined : undefined,
    },
  };
}

const SS_METHODS = new Set([
  "2022-blake3-aes-128-gcm",
  "2022-blake3-aes-256-gcm",
  "2022-blake3-chacha20-poly1305",
  "aes-128-gcm",
  "aes-256-gcm",
  "chacha20-poly1305",
  "chacha20-ietf-poly1305",
  "xchacha20-poly1305",
  "xchacha20-ietf-poly1305",
  "none",
  "plain",
]);

function parseShadowsocks(link: string): ProxyProfile {
  let body = link.trim().slice("ss://".length);
  let name = "";
  const hashAt = body.indexOf("#");
  if (hashAt >= 0) {
    name = safeDecode(body.slice(hashAt + 1));
    body = body.slice(0, hashAt);
  }
  // Legacy format: ss://BASE64(method:password@host:port)
  if (!body.includes("@")) {
    try {
      body = decodeBase64(body.split("?")[0]!.replace(/\/$/, ""));
    } catch {
      throw new ShareLinkError("Invalid Shadowsocks link");
    }
  }
  const at = body.lastIndexOf("@");
  if (at < 0) throw new ShareLinkError("Invalid Shadowsocks link");
  let userinfo = body.slice(0, at);
  const rest = body.slice(at + 1);
  const hp = /^(\[[^\]]+\]|[^:/?]+):(\d+)\/?(\?.*)?$/.exec(rest);
  if (!hp) throw new ShareLinkError("Invalid Shadowsocks server address");
  const params = new URLSearchParams(hp[3] ?? "");
  if (params.get("plugin")) throw new ShareLinkError("Shadowsocks plugins (obfs / v2ray-plugin) aren't supported");

  userinfo = safeDecode(userinfo);
  if (!userinfo.includes(":")) {
    try {
      userinfo = decodeBase64(userinfo);
    } catch {
      throw new ShareLinkError("Invalid Shadowsocks credentials");
    }
  }
  const colon = userinfo.indexOf(":");
  const method = userinfo.slice(0, colon).toLowerCase();
  const password = userinfo.slice(colon + 1);
  if (!SS_METHODS.has(method)) throw new ShareLinkError(`Unsupported Shadowsocks cipher "${method}"`);
  const host = hp[1]!.replace(/^\[|\]$/g, "");
  return {
    protocol: "shadowsocks",
    name: name || host,
    address: host,
    port: firstPort(hp[2]!),
    method,
    password,
    transport: { network: "raw" },
    security: { type: "none" },
  };
}

function parseVmess(link: string): ProxyProfile {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(decodeBase64(link.trim().slice("vmess://".length)));
  } catch {
    throw new ShareLinkError("Invalid VMess link");
  }
  const str = (k: string) => (json[k] == null ? "" : String(json[k]));
  const p = new URLSearchParams();
  const net = str("net") || "tcp";
  p.set("type", net);
  if (str("path")) p.set("path", str("path"));
  if (str("host")) p.set("host", str("host"));
  if (net === "grpc") {
    p.set("serviceName", str("path"));
    if (str("type") === "multi") p.set("mode", "multi");
  } else if (str("type") && str("type") !== "none") {
    p.set("headerType", str("type"));
  }
  const tls = str("tls");
  p.set("security", tls === "tls" || tls === "reality" ? tls : "none");
  if (str("sni")) p.set("sni", str("sni"));
  if (str("alpn")) p.set("alpn", str("alpn"));
  if (str("fp")) p.set("fp", str("fp"));
  if (str("pbk")) p.set("pbk", str("pbk"));
  if (str("sid")) p.set("sid", str("sid"));
  const { transport, security } = transportFromParams(p, "none");
  const address = str("add");
  if (!address || !str("id")) throw new ShareLinkError("VMess link is missing server or id");
  return {
    protocol: "vmess",
    name: str("ps") || address,
    address,
    port: firstPort(str("port")),
    uuid: str("id"),
    alterId: parseInt(str("aid") || "0", 10) || 0,
    method: str("scy") || "auto",
    transport,
    security,
  };
}

/* ------------------------------------------------------------------ */
/* public API                                                          */
/* ------------------------------------------------------------------ */

/** Parses one share link. Throws ShareLinkError with a human-readable message. */
export function parseShareLink(link: string): ProxyProfile {
  const s = link.trim();
  const sep = s.indexOf("://");
  const scheme = sep > 0 ? s.slice(0, sep).toLowerCase() : "";
  switch (scheme) {
    case "vless":
      return parseVless(s);
    case "vmess":
      return parseVmess(s);
    case "trojan":
      return parseTrojan(s);
    case "ss":
      return parseShadowsocks(s);
    case "hysteria2":
    case "hy2":
      return parseHysteria2(s);
    case "":
      throw new ShareLinkError("That doesn't look like a server link");
    default:
      throw new ShareLinkError(`"${scheme}://" links aren't supported`);
  }
}

export interface ParsedLinks {
  profiles: { profile: ProxyProfile; link: string }[];
  errors: string[];
}

/**
 * Parses anything a user might paste: one link, many links (one per line),
 * or a base64 subscription body.
 */
export function parseShareLinks(text: string): ParsedLinks {
  let body = text.trim();
  if (!body.includes("://") && looksLikeBase64(body)) {
    try {
      body = decodeBase64(body);
    } catch {
      /* fall through – will produce an error below */
    }
  }
  const lines = body
    .split(/[\r\n]+|\s+(?=[a-z0-9]+:\/\/)/i)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: ParsedLinks = { profiles: [], errors: [] };
  for (const line of lines) {
    if (!line.includes("://")) {
      if (lines.length === 1) out.errors.push("That doesn't look like a server link");
      continue;
    }
    try {
      out.profiles.push({ profile: parseShareLink(line), link: line });
    } catch (e) {
      out.errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (!lines.length) out.errors.push("Nothing to import");
  return out;
}

/** Extracts an ISO country code from a flag emoji in a server name ("🇯🇵 Tokyo" → "JP"). */
export function countryFromName(name: string): string | undefined {
  const cps = Array.from(name).map((c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < cps.length - 1; i++) {
    const a = cps[i]!;
    const b = cps[i + 1]!;
    if (a >= 0x1f1e6 && a <= 0x1f1ff && b >= 0x1f1e6 && b <= 0x1f1ff) {
      return String.fromCharCode(a - 0x1f1e6 + 65, b - 0x1f1e6 + 65);
    }
  }
  return undefined;
}

/** Removes a leading flag emoji so names don't show the flag twice next to a flag icon. */
export function stripFlag(name: string): string {
  return name.replace(/^\s*(?:[\u{1F1E6}-\u{1F1FF}]{2})\s*/u, "").trim() || name;
}

/** Re-creates a share link (for "copy link" / QR). */
export function toShareLink(p: ProxyProfile): string {
  const host = p.address.includes(":") ? `[${p.address}]` : p.address;
  const name = encodeURIComponent(p.name);
  if (p.protocol === "shadowsocks") {
    const ui = btoa(`${p.method}:${p.password}`).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    return `ss://${ui}@${host}:${p.port}#${name}`;
  }
  if (p.protocol === "hysteria2") {
    const q = new URLSearchParams();
    if (p.security.sni) q.set("sni", p.security.sni);
    if (p.security.allowInsecure) q.set("insecure", "1");
    if (p.security.pinnedPeerCertSha256) q.set("pinSHA256", p.security.pinnedPeerCertSha256);
    if (p.hysteria?.obfsPassword) {
      q.set("obfs", "salamander");
      q.set("obfs-password", p.hysteria.obfsPassword);
    }
    if (p.hysteria?.hopPorts) q.set("mport", p.hysteria.hopPorts);
    return `hysteria2://${encodeURIComponent(p.password ?? "")}@${host}:${p.port}/?${q}#${name}`;
  }
  if (p.protocol === "vmess") {
    const j = {
      v: "2",
      ps: p.name,
      add: p.address,
      port: String(p.port),
      id: p.uuid,
      aid: String(p.alterId ?? 0),
      scy: p.method ?? "auto",
      net: p.transport.network === "raw" ? "tcp" : p.transport.network,
      type: p.transport.headerType ?? "none",
      host: p.transport.host ?? "",
      path: p.transport.path ?? p.transport.serviceName ?? "",
      tls: p.security.type === "none" ? "" : p.security.type,
      sni: p.security.sni ?? "",
      fp: p.security.fingerprint ?? "",
    };
    return `vmess://${btoa(JSON.stringify(j))}`;
  }
  const q = new URLSearchParams();
  const t = p.transport;
  q.set("type", t.network === "raw" ? "tcp" : t.network);
  if (p.protocol === "vless") q.set("encryption", p.encryption ?? "none");
  if (p.flow) q.set("flow", p.flow);
  q.set("security", p.security.type);
  const s = p.security;
  if (s.sni) q.set("sni", s.sni);
  if (s.fingerprint) q.set("fp", s.fingerprint);
  if (s.alpn?.length) q.set("alpn", s.alpn.join(","));
  if (s.allowInsecure) q.set("allowInsecure", "1");
  if (s.pinnedPeerCertSha256) q.set("pcs", s.pinnedPeerCertSha256);
  if (s.publicKey) q.set("pbk", s.publicKey);
  if (s.shortId) q.set("sid", s.shortId);
  if (s.spiderX) q.set("spx", s.spiderX);
  if (s.mldsa65Verify) q.set("pqv", s.mldsa65Verify);
  if (t.path) q.set("path", t.path);
  if (t.host) q.set("host", t.host);
  if (t.mode) q.set("mode", t.mode);
  if (t.extra) q.set("extra", JSON.stringify(t.extra));
  if (t.serviceName) q.set("serviceName", t.serviceName);
  if (t.authority) q.set("authority", t.authority);
  if (t.multiMode) q.set("mode", "multi");
  if (t.headerType) q.set("headerType", t.headerType);
  if (t.seed) q.set("seed", t.seed);
  const cred = encodeURIComponent((p.protocol === "vless" ? p.uuid : p.password) ?? "");
  return `${p.protocol}://${cred}@${host}:${p.port}?${q}#${name}`;
}
