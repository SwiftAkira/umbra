import { normalizeSite } from "@umbra/xray-config";

// Only TikTok-specific names. Shared ad, attribution and ByteDance domains
// keep the user's existing policy. Xray matches subdomains as well.
export const tiktokDomains = [
  "muscdn.com", "musical.ly", "tik-tokapi.com", "tiktok-minis.com", "tiktok-row.net",
  "tiktok.com", "tiktokcdn-eu.com", "tiktokcdn-us.com", "tiktokcdn.com", "tiktokd.net",
  "tiktokd.org", "tiktokeu-cdn.com", "tiktokglobalshopv.com", "tiktokminis.us",
  "tiktokrow-cdn.com", "tiktokshop.com", "tiktokstaticb.com", "tiktokv.com",
  "tiktokv.eu", "tiktokv.us", "tiktokvapp.com", "tiktokw.eu", "tiktokw.us",
  "ttcdn-us.com", "ttlivecdn.com", "ttoverseaus.net", "ttwstatic.com",
  "tiktokcdn-us.com.edgesuite.net", "tiktokcdn.com.akamaized.net",
  "tiktokcdn.com.edgesuite.net", "tiktokv.com.edgekey.net", "tiktokv.com.edgesuite.net",
  "p16-tiktokcdn-com.akamaized.net", "p16-tiktok-dm-sticker-sign-sg.ibyteimg.com",
];
const packages = new Set([
  "com.zhiliaoapp.musically", "com.ss.android.ugc.trill",
  "com.zhiliaoapp.musically.go", "com.ss.android.ugc.tiktok.lite",
]);

export const isTikTokApp = (id: string) => packages.has(id);

/** Overlay the connection only. A more specific direct exception would
 * otherwise beat the parent VPN rule in both routing and DNS. */
export function tiktokRoutes(enabled: boolean, directSites: string[], proxySites: string[], excludedApps: string[]) {
  if (!enabled) return { directSites, proxySites, excludedApps };
  return {
    directSites: directSites.filter((raw) => {
      const name = normalizeSite(raw);
      return !tiktokDomains.some((domain) => name === domain || name?.endsWith("." + domain));
    }),
    proxySites: [...proxySites, ...tiktokDomains],
    excludedApps: excludedApps.filter((app) => !isTikTokApp(app)),
  };
}
