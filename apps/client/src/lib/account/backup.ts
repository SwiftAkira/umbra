/**
 * Backup server lists (apps/api/src/backuplist.ts): how the app finds servers when Umbra Cloud
 * can't be reached at all. Lists are published on several big clouds; the app fetches all it
 * knows, keeps the newest one whose signature checks out, and reads its own group's part with the
 * key the account API gave it. Sign-up server links in it replace the ones built into the app.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import type { HttpRequest, HttpResult } from "../engine";

/** The public key lists are signed with (raw 32 bytes, base64), set at build time */
export const LIST_KEY: string = import.meta.env.VITE_UMBRA_LIST_KEY ?? "";
/** Where to look first (whitespace-separated URLs, set at build time); lists add more */
export const LIST_URLS: string[] = (import.meta.env.VITE_UMBRA_LIST_URLS ?? "").split(/\s+/).filter(Boolean);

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
}

export interface BackupServer {
  id: string;
  name: string;
  premium: boolean;
  links: string[];
}

const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The list inside a signed file, or null if the signature (or anything else) doesn't check out */
export function openList(raw: string, publicKeyB64: string = LIST_KEY): BackupList | null {
  try {
    const { payload, sig } = JSON.parse(raw) as { payload?: unknown; sig?: unknown };
    if (typeof payload !== "string" || typeof sig !== "string" || !publicKeyB64) return null;
    if (!ed25519.verify(fromB64(sig), new TextEncoder().encode(payload), fromB64(publicKeyB64))) return null;
    const list = JSON.parse(new TextDecoder().decode(fromB64(payload))) as Partial<BackupList>;
    if (list.v !== 1 || typeof list.issued_at !== "number" || typeof list.expires_at !== "number") return null;
    if (!strings(list.mirrors) || !strings(list.onboarding) || !list.groups || typeof list.groups !== "object") return null;
    return list as BackupList;
  } catch {
    return null;
  }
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
    return Array.isArray(servers) ? servers.filter((s) => typeof s.id === "string" && strings(s.links)) : null;
  } catch {
    return null;
  }
}

/** The list's links, with this device's own credentials in place of the placeholders */
export const fillLinks = (links: string[], device: { uuid: string; hy2_password: string }): string[] =>
  links.map((l) => l.replaceAll(UUID_PLACEHOLDER, device.uuid).replaceAll(PASSWORD_PLACEHOLDER, device.hy2_password));

/** Fetches every URL at once; the valid lists, newest first */
export async function fetchLists(urls: string[], request: (r: HttpRequest) => Promise<HttpResult>, publicKeyB64: string = LIST_KEY): Promise<BackupList[]> {
  const results = await Promise.allSettled(
    [...new Set(urls)].map(async (url) => {
      const res = await request({ url, method: "GET", timeoutMs: 12_000 });
      return res.status === 200 ? openList(res.body, publicKeyB64) : null;
    }),
  );
  return results
    .flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []))
    .sort((a, b) => b.issued_at - a.issued_at);
}
