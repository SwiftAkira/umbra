/**
 * Where a request comes from, and lists of addresses that may do something (the admin endpoints).
 *
 * The API normally sits behind a reverse proxy on the same machine, so the socket's peer is the
 * proxy and the real caller is in X-Forwarded-For. That header is only believed when it can have
 * come from a proxy of ours: TRUST_PROXY is on and the peer is this machine or a private network.
 * Anyone connecting straight to the API is known by the address they connected from, whatever
 * headers they send.
 */
import { BlockList, isIP } from "node:net";

/** "::ffff:203.0.113.5" → "203.0.113.5", "[::1]" → "::1", "fe80::1%eth0" → "fe80::1" */
export function plainAddress(address: string): string {
  const a = address.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  return mapped ? mapped[1]! : a;
}

const family = (ip: string) => (isIP(ip) === 6 ? "ipv6" : "ipv4");

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");

const inList = (list: BlockList, address: string): boolean => {
  const ip = plainAddress(address);
  return isIP(ip) !== 0 && list.check(ip, family(ip));
};

export const isLoopback = (address: string): boolean => inList(LOOPBACK, address);
/** This machine or a private network: where a reverse proxy of ours can be */
export const isLocalNetwork = (address: string): boolean => inList(LOOPBACK, address) || inList(PRIVATE, address);

/**
 * The client's address from X-Forwarded-For, behind a reverse proxy we run. The last entry is
 * the one our proxy added; anything before it came from the client and could be made up.
 */
export function forwardedFor(header: string | undefined): string {
  const parts = (header ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? "unknown";
}

/**
 * The caller's address: `peer` is who the socket is connected to, `forwarded` the
 * X-Forwarded-For header (if any).
 *
 *   no header                           → the peer (a direct connection)
 *   header, TRUST_PROXY, peer is ours   → what our proxy saw (the header's last entry)
 *   header, no TRUST_PROXY, peer local  → "unknown": something on this machine forwarded it,
 *                                         but we weren't told to believe it
 *   header, peer is out on the internet → the peer (the header is the caller's own invention)
 */
export function sourceAddress(peer: string | undefined, forwarded: string | undefined, trustProxy: boolean): string {
  const from = peer ? plainAddress(peer) : "unknown";
  if (!forwarded?.trim()) return from;
  if (from === "unknown" || isLocalNetwork(from)) return trustProxy ? plainAddress(forwardedFor(forwarded)) : "unknown";
  return from;
}

/**
 * What a per-address limit counts by. An IPv4 address stands for one line (or one NAT); with IPv6
 * every line has a /64 of its own, 18 billion billion addresses, so counting them one by one
 * would be no limit at all: IPv6 is counted by its /64.
 */
export function limitKey(address: string): string {
  const ip = plainAddress(address);
  if (isIP(ip) !== 6) return ip;
  const [head = "", tail] = ip.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // An IPv4 tail ("64:ff9b::192.0.2.1") is the last two groups: only the first four matter here
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length - (right.at(-1)?.includes(".") ? 1 : 0))).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":")}::/64`;
}

export class AddressListError extends Error {}

/**
 * Checks a list like "loopback, 203.0.113.7, 198.51.100.0/24, 2001:db8::/32" and returns it
 * tidied up. "any" allows every address (and must stand alone).
 */
export function parseAddressList(raw: string): string[] {
  const entries = raw.split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (entries.includes("any") && entries.length > 1) throw new AddressListError('"any" allows every address: it can\'t be combined with others');
  for (const e of entries) {
    if (e === "any" || e === "loopback") continue;
    const [ip, bits, ...rest] = e.split("/");
    const kind = isIP(ip ?? "");
    const max = kind === 6 ? 128 : 32;
    const okBits = bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= max);
    if (!kind || !okBits || rest.length) throw new AddressListError(`"${e}" isn't an address, a range like 198.51.100.0/24, "loopback" or "any"`);
  }
  return entries;
}

/** A test for "is this address on the list?" (entries as parseAddressList returns them) */
export function addressMatcher(entries: string[]): (address: string) => boolean {
  if (entries.includes("any")) return () => true;
  const list = new BlockList();
  for (const e of entries) {
    if (e === "loopback") {
      list.addSubnet("127.0.0.0", 8, "ipv4");
      list.addAddress("::1", "ipv6");
      continue;
    }
    const [ip, bits] = e.split("/") as [string, string | undefined];
    if (bits === undefined) list.addAddress(ip, family(ip));
    else list.addSubnet(ip, Number(bits), family(ip));
  }
  return (address) => inList(list, address);
}
