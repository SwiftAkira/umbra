import { engine } from "./engine";

export interface ExitInfo {
  ip: string;
  country?: string;
  countryCode?: string;
  city?: string;
  isp?: string;
}

/**
 * Looks up the public IP the rest of the internet sees: through the tunnel,
 * or with `direct`, without it (where you really are).
 * Two providers so one being down (or blocked) doesn't matter.
 */
export async function fetchExitInfo(direct = false): Promise<ExitInfo | null> {
  const providers: { url: string; parse: (j: any) => ExitInfo | null }[] = [
    {
      url: "https://ipwho.is/",
      parse: (j) =>
        j && j.success !== false && j.ip
          ? {
              ip: j.ip,
              country: j.country,
              countryCode: j.country_code,
              city: j.city,
              isp: j.connection?.isp ?? j.connection?.org,
            }
          : null,
    },
    {
      url: "https://api.ip.sb/geoip",
      parse: (j) =>
        j && j.ip
          ? { ip: j.ip, country: j.country, countryCode: j.country_code, city: j.city, isp: j.isp ?? j.organization }
          : null,
    },
  ];
  for (const p of providers) {
    try {
      const res = await engine.httpGet(p.url, 8000, direct);
      if (res.status >= 200 && res.status < 300 && res.body) {
        const info = p.parse(JSON.parse(res.body));
        if (info) return info;
      }
    } catch {
      /* try the next provider */
    }
  }
  return null;
}
