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
  if (labels[0] === "www" && labels.length > 2) labels.shift();
  return labels.join(".");
}

/** Xray domain matchers for a list of sites: cleaned up, without duplicates, subdomains included */
export function siteMatchers(sites: readonly string[] | undefined): string[] {
  const out = new Set<string>();
  for (const s of sites ?? []) {
    const name = normalizeSite(s);
    if (name) out.add(`domain:${name}`);
  }
  return [...out];
}
