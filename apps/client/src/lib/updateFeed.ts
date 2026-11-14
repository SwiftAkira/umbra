/**
 * Android self-updates read a small feed that every release publishes next to
 * the APK, in Wave's shape:
 *
 *   { "version": "0.1.5", "notes": "…", "pub_date": "…",
 *     "platforms": { "android": { "url": "https://…/Umbra-Android.apk", "sha256": "…", "size": 123 } } }
 *
 * The phone downloads the APK, checks the SHA-256 and hands it to Android, which
 * also insists it's signed with the same key as the installed app.
 *
 * Test builds from the dev branch get the dev-build pre-release's feed instead
 * (VITE_ANDROID_FEED, set by CI), so they only ever update to newer test builds.
 */
import { PUBLIC_REPO } from "./publicRepo";

export const ANDROID_FEED: string =
  import.meta.env.VITE_ANDROID_FEED || `https://github.com/${PUBLIC_REPO}/releases/latest/download/android-update.json`;

export interface AndroidRelease {
  version: string;
  notes: string;
  url: string;
  sha256: string;
  size: number | null;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The Android entry of a feed, or null when it's missing or anything looks off */
export function parseAndroidFeed(text: string): AndroidRelease | null {
  let doc: Record<string, unknown> | null;
  try {
    doc = obj(JSON.parse(text));
  } catch {
    return null;
  }
  const a = obj(obj(doc?.platforms)?.android);
  const version = typeof doc?.version === "string" ? doc.version.trim().replace(/^v/, "") : "";
  const url = typeof a?.url === "string" ? a.url : "";
  const sha256 = typeof a?.sha256 === "string" ? a.sha256.trim().toLowerCase() : "";
  if (!a || !/^\d+(\.\d+){0,3}$/.test(version)) return null;
  if (!url.startsWith("https://") || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return {
    version,
    notes: typeof doc?.notes === "string" ? doc.notes : "",
    url,
    sha256,
    size: typeof a.size === "number" && a.size > 0 ? a.size : null,
  };
}

/** True when version [a] is higher than [b], comparing numbers ("0.1.10" > "0.1.9") */
export function isNewerVersion(a: string, b: string): boolean {
  const parts = (v: string) => v.trim().replace(/^v/, "").split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}
