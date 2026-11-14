/**
 * Backup server lists (apps/api/src/backuplist.ts): how the app finds servers when Umbra Cloud
 * can't be reached at all. Lists are published on several big clouds; the app fetches all it
 * knows, keeps the newest one whose signature checks out, and reads its own group's part with the
 * key the account API gave it. Sign-up server links in it replace the ones built into the app.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import type { HttpRequest, HttpResult } from "../engine";

/**
 * The public key(s) lists are signed with (raw 32 bytes, base64), set at build time. Several keys,
 * separated by spaces or commas, are all trusted: that's how the signing key is replaced (ship
 * builds that know the new key next to the old one, then start signing with the new one, then
 * drop the old one from later builds).
 *
 * A key here either signs lists itself, or is a root key that never sits on a server and vouches
 * for the key that does (apps/api/src/backuplist.ts, "Two keys"): such a list carries the root's
 * certificate ("this key may sign lists until …"), and counts only until then.
 */
export const LIST_KEY: string = import.meta.env.VITE_UMBRA_LIST_KEY ?? "";
export const listKeys = (keys: string = LIST_KEY): string[] => keys.split(/[\s,]+/).filter(Boolean);
/** Where to look first (whitespace-separated URLs, set at build time); lists add more */
export const LIST_URLS: string[] = (import.meta.env.VITE_UMBRA_LIST_URLS ?? "").split(/\s+/).filter(Boolean);

/**
 * How wrong this device's clock may be (either way) before a list counts as expired, or as made
 * in the future. HTTPS needs a roughly right clock anyway, so a day is generous.
 */
export const CLOCK_SKEW_SECONDS = 24 * 3600;

export const UUID_PLACEHOLDER = "UMBRA-DEVICE-UUID";
export const PASSWORD_PLACEHOLDER = "UMBRA-DEVICE-PASSWORD";

export interface BackupList {
  v: number;
  issued_at: number;
  expires_at: number;
  mirrors: string[];
  onboarding: string[];
  /** Crackdown mode, if on (checked with parseCrackdown before use) */
  crackdown?: unknown;
  groups: Record<string, string>;
  /**
   * Until when (s) the key that signed this list may sign lists, when a root key vouched for it.
   * Set by openList from the checked certificate, never taken from the list's own word.
   */
  key_until?: number;
}

/** What a root key signs to vouch for a signing key (the API's certMessage) */
const certMessage = (key: string, notAfter: number): Uint8Array => new TextEncoder().encode(`umbra-list-key:v1:${key}:${notAfter}`);

export interface BackupServer {
  id: string;
  name: string;
  premium: boolean;
  links: string[];
}

const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * The list inside a signed file, or null if the signature (or anything else) doesn't check out.
 * Signed by any one of the keys this build trusts; the bytes that were signed are the bytes read.
 */
export function openList(raw: string, publicKeys: string = LIST_KEY): BackupList | null {
  try {
    const { payload, sig, cert } = JSON.parse(raw) as { payload?: unknown; sig?: unknown; cert?: unknown };
    if (typeof payload !== "string" || typeof sig !== "string") return null;
    const message = new TextEncoder().encode(payload);
    const signature = fromB64(sig);
    const verifies = (s: Uint8Array, m: Uint8Array, key: string) => {
      try {
        return ed25519.verify(s, m, fromB64(key));
      } catch {
        return false; // a key that isn't one: the others still count
      }
    };
    const trusted = listKeys(publicKeys);
    let keyUntil: number | undefined;
    if (cert !== undefined && cert !== null) {
      // Signed by a key that one of ours vouches for: the certificate must check out against a
      // key this build trusts, and the list against the key the certificate names
      const c = cert as { key?: unknown; not_after?: unknown; sig?: unknown };
      if (typeof c.key !== "string" || typeof c.sig !== "string" || !Number.isSafeInteger(c.not_after)) return null;
      const about = certMessage(c.key, c.not_after as number);
      const vouched = trusted.some((root) => verifies(fromB64(c.sig as string), about, root));
      if (!vouched || !verifies(signature, message, c.key)) return null;
      keyUntil = c.not_after as number;
    } else if (!trusted.some((key) => verifies(signature, message, key))) {
      return null;
    }
    const list = JSON.parse(new TextDecoder().decode(fromB64(payload))) as Partial<BackupList>;
    if (list.v !== 1 || !Number.isSafeInteger(list.issued_at) || !Number.isSafeInteger(list.expires_at)) return null;
    if (list.expires_at! <= list.issued_at!) return null;
    if (!strings(list.mirrors) || !strings(list.onboarding)) return null;
    if (!list.groups || typeof list.groups !== "object" || Array.isArray(list.groups)) return null;
    if (!Object.values(list.groups).every((blob) => typeof blob === "string")) return null;
    return { ...(list as BackupList), key_until: keyUntil };
  } catch {
    return null;
  }
}

/**
 * Is this list good to use right now? Not when it has expired, and not when it claims to be from
 * the future.
 *
 * An expired list is refused outright, even when nothing else is at hand. Lists are signed again
 * every few minutes and last a week, so a mirror only holds an expired one when publishing has
 * stopped for a week (then it says nothing the app hasn't seen) or when someone serves an old copy
 * on purpose: a mirror address that changed hands can replay a list for ever, pointing apps at
 * sign-up servers and addresses that were retired since. The servers the app already has stay.
 * A list dated in the future is refused too: "the newest list wins", so one dated years ahead
 * would win over every real one until then. And when a root key vouched for the key that signed
 * it, only until that certificate runs out: that's what makes a stolen signing key stop working.
 */
export function isCurrent(list: BackupList, nowSec: number = Math.floor(Date.now() / 1000)): boolean {
  if (list.key_until !== undefined && nowSec > list.key_until + CLOCK_SKEW_SECONDS) return false;
  return list.issued_at <= nowSec + CLOCK_SKEW_SECONDS && nowSec <= list.expires_at + CLOCK_SKEW_SECONDS;
}

/**
 * The mirrors a list names that the app will ask: https addresses only (plus this computer's own
 * in development builds, for `pnpm demo`), without a user name or password in them. A list is
 * signed, but it still shouldn't be able to point the app at an address inside someone's network.
 */
export function safeMirrors(urls: string[], allowLocal: boolean = import.meta.env.DEV === true): string[] {
  return urls
    .filter((u) => {
      if (u.length > 500 || /\s/.test(u)) return false;
      try {
        const url = new URL(u);
        if (url.username || url.password) return false;
        if (url.protocol === "https:") return true;
        return allowLocal && url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
      } catch {
        return false;
      }
    })
    .slice(0, 20);
}

/** Where a group's part sits: a hash of its key (matches the API's slotOf) */
export async function slotOf(keyB64: string): Promise<string> {
  const key = fromB64(keyB64);
  const prefix = new TextEncoder().encode("umbra-list-slot:");
  const data = new Uint8Array(prefix.length + key.length);
  data.set(prefix);
  data.set(key, prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").slice(0, 16);
}

/** This group's servers from a list, or null if it has no part for this key */
export async function readGroup(list: BackupList, keyB64: string): Promise<BackupServer[] | null> {
  const blob = list.groups[await slotOf(keyB64)];
  if (!blob) return null;
  try {
    const raw = fromB64(blob);
    const key = await crypto.subtle.importKey("raw", fromB64(keyB64), "AES-GCM", false, ["decrypt"]);
    // nonce (12) | ciphertext | tag (16): WebCrypto takes the tag at the end of the ciphertext
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, key, raw.slice(12));
    const { servers } = JSON.parse(new TextDecoder().decode(plain)) as { servers?: BackupServer[] };
    return Array.isArray(servers) ? servers.filter((s) => s && typeof s === "object" && typeof s.id === "string" && strings(s.links)) : null;
  } catch {
    return null;
  }
}

/** The list's links, with this device's own credentials in place of the placeholders */
export const fillLinks = (links: string[], device: { uuid: string; hy2_password: string }): string[] =>
  links.map((l) => l.replaceAll(UUID_PLACEHOLDER, device.uuid).replaceAll(PASSWORD_PLACEHOLDER, device.hy2_password));

/** Fetches every URL at once; the valid lists that are current (see isCurrent), newest first */
export async function fetchLists(
  urls: string[],
  request: (r: HttpRequest) => Promise<HttpResult>,
  publicKeys: string = LIST_KEY,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<BackupList[]> {
  const results = await Promise.allSettled(
    [...new Set(urls)].map(async (url) => {
      const res = await request({ url, method: "GET", timeoutMs: 12_000 });
      return res.status === 200 ? openList(res.body, publicKeys) : null;
    }),
  );
  return results
    .flatMap((r) => (r.status === "fulfilled" && r.value && isCurrent(r.value, nowSec) ? [r.value] : []))
    .sort((a, b) => b.issued_at - a.issued_at);
}
