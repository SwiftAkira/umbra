/**
 * The user's own routing rules for websites: sites that always connect directly, and sites that
 * always go through the VPN, whatever Smart routing would do with them.
 */

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Turns what someone types or pastes ("YouTube.com", "https://www.bilibili.com/video/1",
 * "*.qq.com") into the website name the rules use ("youtube.com"), or null when it isn't one.
 * A name covers all of its subdomains, so a leading "*.", "." or "www." is dropped, and so is the
 * "domain:" or "full:" of a rule copied from another app.
 * Addresses (IPs) aren't accepted: the rules are about websites.
 */
export function normalizeSite(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^(domain|full):/, ""); // a rule copied from another app's list

  if (s.includes("://")) {
    try {
      s = new URL(s).hostname;
    } catch {
      return null;
    }
  } else {
    s = s.split(/[/?#]/, 1)[0]!;
  }
  s = s.replace(/^(\*\.|\.)+/, "").replace(/\.$/, "");
  if (/^\[|:.*:/.test(s)) return null; // IPv6
  s = s.replace(/:\d{1,5}$/, ""); // a port
  if (!s || /[^\x21-\x7e]/.test(s)) {
    // Non-ASCII names (e.g. 中国政府.网) become their punycode form, as browsers send them
    try {
      s = new URL(`http://${s}`).hostname;
    } catch {
      return null;
    }
  }
  const labels = s.split(".");
  if (labels.length < 2 || s.length > 253 || !labels.every((l) => LABEL.test(l))) return null;
  if (labels.every((l) => /^\d+$/.test(l))) return null; // an IPv4 address
  if (/^\d+$/.test(labels.at(-1)!)) return null; // no top-level domain is all digits
  // "www." goes ("www.www." too, so a name comes out the same when it's cleaned up again), but
  // not when what's left is a whole country's namespace: www.gov.cn isn't all of gov.cn
  while (labels[0] === "www" && labels.length > 2 && !isSuffixLike(labels.slice(1))) labels.shift();
  return labels.join(".");
}

/** Second-level names countries hand out to everyone (gov.cn, co.uk, com.cn, or.jp, ...) */
const SHARED_SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "go", "gob", "gouv", "gov", "mil", "ne", "net", "nic", "or", "org"]);
const isSuffixLike = (labels: string[]) =>
  labels.length === 2 && SHARED_SECOND_LEVEL.has(labels[0]!) && /^[a-z]{2}$/.test(labels[1]!);

/** A list's names, cleaned up and without duplicates; anything that isn't text (damaged storage) is skipped */
function siteNames(sites: readonly unknown[] | undefined): string[] {
  const out = new Set<string>();
  for (const s of sites ?? []) {
    const name = typeof s === "string" ? normalizeSite(s) : null;
    if (name) out.add(name);
  }
  return [...out];
}

/** Xray domain matchers for a list of sites: cleaned up, without duplicates, subdomains included */
export function siteMatchers(sites: readonly unknown[] | undefined): string[] {
  return siteNames(sites).map((n) => `domain:${n}`);
}

export interface SiteGroup {
  via: "proxy" | "direct";
  /** Xray domain matchers (subdomains included) */
  domains: string[];
}

/**
 * Both lists as groups of rules, in the order Xray has to check them: the most specific name
 * wins, so a site inside one on the other list applies where it says (dl.google.com always
 * direct inside google.com always through the VPN, or the other way round). A name's depth is
 * how many of the other names, on either list, contain it; deeper groups come first, and at the
 * same depth through-the-VPN comes first, so it wins a tie (the same name on both lists).
 * Without names inside each other, that's just [through the VPN, direct].
 */
export function siteGroups(proxySites: readonly unknown[] | undefined, directSites: readonly unknown[] | undefined): SiteGroup[] {
  const proxy = siteNames(proxySites);
  const direct = siteNames(directSites);
  const all = [...new Set([...proxy, ...direct])];
  const depth = (name: string) => all.filter((o) => name.endsWith(`.${o}`)).length;
  const levels = new Map<number, { proxy: string[]; direct: string[] }>();
  const level = (d: number) => {
    let l = levels.get(d);
    if (!l) levels.set(d, (l = { proxy: [], direct: [] }));
    return l;
  };
  for (const n of proxy) level(depth(n)).proxy.push(n);
  for (const n of direct) level(depth(n)).direct.push(n);
  const groups: SiteGroup[] = [];
  for (const d of [...levels.keys()].sort((a, b) => b - a)) {
    const l = levels.get(d)!;
    if (l.proxy.length) groups.push({ via: "proxy", domains: l.proxy.map((n) => `domain:${n}`) });
    if (l.direct.length) groups.push({ via: "direct", domains: l.direct.map((n) => `domain:${n}`) });
  }
  return groups;
}
