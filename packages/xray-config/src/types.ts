/** Protocols the client understands. All of them are implemented by Xray-core itself. */
export type Protocol = "vless" | "vmess" | "trojan" | "shadowsocks" | "hysteria2";

/** Transport ("network") values Xray-core accepts in streamSettings. */
export type Network = "raw" | "xhttp" | "ws" | "grpc" | "httpupgrade" | "kcp" | "hysteria";

export type Security = "none" | "tls" | "reality";

export interface TransportOptions {
  network: Network;
  /** ws / httpupgrade / xhttp */
  path?: string;
  /** ws / httpupgrade / xhttp Host header */
  host?: string;
  /** xhttp mode: auto | packet-up | stream-up | stream-one */
  mode?: string;
  /** xhttp "extra" JSON object (already parsed) */
  extra?: Record<string, unknown>;
  /** grpc */
  serviceName?: string;
  authority?: string;
  multiMode?: boolean;
  /** raw (http obfs) / kcp header type */
  headerType?: string;
  /** kcp seed */
  seed?: string;
}

export interface SecurityOptions {
  type: Security;
  /** TLS / REALITY server name (SNI) */
  sni?: string;
  /** uTLS fingerprint, e.g. "chrome" */
  fingerprint?: string;
  alpn?: string[];
  /** TLS only: the link asked to skip certificate checks (Xray no longer allows this without a pin) */
  allowInsecure?: boolean;
  /** TLS only: SHA-256 of the server certificate (hex). Makes self-signed certificates safe. */
  pinnedPeerCertSha256?: string;
  /** REALITY */
  publicKey?: string;
  shortId?: string;
  spiderX?: string;
  mldsa65Verify?: string;
}

export interface HysteriaOptions {
  /** Salamander obfuscation password (obfs=salamander) */
  obfsPassword?: string;
  /** Port hopping range, e.g. "20000-50000" */
  hopPorts?: string;
  /** Port hopping interval in seconds */
  hopInterval?: number;
  /** Optional bandwidth hints in Mbps (enables Brutal congestion control when set) */
  upMbps?: number;
  downMbps?: number;
}

/** A single server, normalised from any supported share link. */
export interface ProxyProfile {
  protocol: Protocol;
  /** Human readable name (the "#remark" of a share link) */
  name: string;
  address: string;
  port: number;

  /** vless / vmess user id */
  uuid?: string;
  /** trojan / shadowsocks / hysteria2 password */
  password?: string;
  /** shadowsocks cipher, vmess security */
  method?: string;
  /** vless flow, e.g. "xtls-rprx-vision" */
  flow?: string;
  /** vless encryption, "none" unless the server uses VLESS Encryption */
  encryption?: string;
  /** vmess legacy alterId (should be 0) */
  alterId?: number;

  transport: TransportOptions;
  security: SecurityOptions;
  hysteria?: HysteriaOptions;
}

export type RoutingMode = "smart" | "global";

/**
 * Where the generated config is going to run.
 *  - desktop-proxy: local SOCKS/HTTP proxy + OS system proxy (no admin needed)
 *  - desktop-tun:   full-device mode through a TUN interface (admin needed)
 *  - mobile:        Android VpnService / iOS Packet Tunnel; the TUN file
 *                   descriptor is handed to Xray through XRAY_TUN_FD
 */
export type ConfigTarget = "desktop-proxy" | "desktop-tun" | "mobile";

export interface LocalPorts {
  socks: number;
  http: number;
  metrics: number;
}

export type ClientPlatform = "windows" | "macos" | "linux" | "android" | "ios" | "web";

export interface BuildOptions {
  /** One profile = direct connection. Several = automatic failover (fastest working server wins). */
  profiles: ProxyProfile[];
  target: ConfigTarget;
  /** Lets the builder use OS-specific TUN options (Windows leak protection, Linux DNS) */
  platform?: ClientPlatform;
  /** Opt in to Umbra's native Stealth+ connection scheduler on supported clients. */
  adaptiveConnections?: boolean;
  bondTransfers?: boolean;
  priorityTransfers?: boolean;
  routing: RoutingMode;
  blockAds: boolean;
  ports: LocalPorts;
  /** Let other devices on the LAN use the local proxy (desktop-proxy only) */
  allowLan?: boolean;
  /** Remote DNS (resolved through the tunnel). Defaults to Cloudflare DoH. */
  remoteDns?: string;
  /** Domestic DNS used for China sites in smart mode. Defaults to AliDNS. */
  domesticDns?: string;
  logLevel?: "debug" | "info" | "warning" | "error" | "none";
  /** URL used for latency probes in automatic mode */
  probeUrl?: string;
  /**
   * The user's own rules, whatever the routing mode: websites that always connect directly, and
   * websites that always go through the VPN (names as normalizeSite() gives them; each covers its
   * subdomains). Through-the-VPN wins when both match.
   */
  directSites?: string[];
  proxySites?: string[];
}

/** Tags used inside generated configs. Native code relies on these. */
export const TAGS = {
  proxyPrefix: "proxy",
  direct: "direct",
  block: "block",
  dnsOut: "dns-out",
  dnsInternal: "dns-internal",
  socksIn: "socks-in",
  httpIn: "http-in",
  tunIn: "tun-in",
  balancer: "auto",
} as const;
