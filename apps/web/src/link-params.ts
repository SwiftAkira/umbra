/**
 * The page a family member's phone opens by scanning the QR code from "Add a phone or
 * computer" in the app: /link/#K7PQ4XMZ. The code stays in the address's #fragment, so it's
 * never sent to the web server; the page only shows it, with where to get the app.
 */

/** "#k7pq4xmz" → "K7PQ-4XMZ", or null if it isn't a code */
export function readLinkCode(hash: string): string | null {
  const raw = decodeURIComponent(hash.replace(/^#/, "")).toUpperCase().replace(/[\s-]/g, "");
  return /^[A-HJKMNP-Z2-9]{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4)}` : null;
}

export type Os = "mac" | "win" | "android" | "ios" | "linux";

/** Which download to put first, from the browser's user agent */
export function detectOs(ua: string): Os | null {
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Mac OS X|Macintosh/.test(ua)) return "mac";
  if (/Windows/.test(ua)) return "win";
  if (/Linux/.test(ua)) return "linux";
  return null;
}
