/**
 * Backup server lists: how apps find servers when Umbra Cloud itself can't be reached (the
 * account API blocked, every known server blocked). Published to several big clouds; the app
 * fetches them directly and keeps a fresh copy while things work.
 *
 *   { "payload": base64(JSON), "sig": base64(Ed25519 signature over the payload's bytes),
 *     "cert": {key, not_after, sig}   (optional: see "Two keys" below) }
 *
 * The payload:
 *   v, issued_at, expires_at   format, when it was made, until when it counts as fresh
 *   mirrors                    every address this list is published at (apps learn new ones)
 *   onboarding                 the current sign-up servers' links (public anyway: they're in the app)
 *   crackdown                  crackdown mode, if on: {reason, until, note} (crackdown.ts)
 *   groups                     slot → AES-256-GCM(group key, {servers: [{id, name, premium, links}]})
 *
 * Each group's servers are encrypted with that group's own key, which only its accounts get
 * (GET /v1/servers), so the list reveals nothing a censor's account doesn't already see. The slot
 * is a hash of the key, so the file doesn't name groups either. Links carry placeholders for the
 * device's credentials, which each app fills in with its own.
 *
 * Two keys. The lists are rebuilt whenever the servers change, so the key that signs them has to
 * sit on the API server, and apps trust what they were built with for as long as they're
 * installed. To keep a stolen server from meaning "trusted forever", the key apps are built with
 * can be a root key that never touches a server: it signs a certificate saying "this signing key
 * may sign lists until <date>" (list-cli.ts delegate), the API attaches it to every list
 * (UMBRA_LIST_CERT), and apps check both. A stolen signing key then stops working when its
 * certificate runs out, and the owners make the next one for a new key. Without a certificate
 * the signing key is the one apps are built with, as before.
 */
import { createCipheriv, createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { currentCrackdown } from "./crackdown.ts";
import { shareLinks } from "./links.ts";
import type { Store } from "./store.ts";

export const UUID_PLACEHOLDER = "UMBRA-DEVICE-UUID";
export const PASSWORD_PLACEHOLDER = "UMBRA-DEVICE-PASSWORD";
/** A list is good for a week: apps refuse one that's older (a day's slack for a wrong clock) */
export const LIST_LIFETIME_SECONDS = 7 * 86400;

/** The slot a group's servers sit under: a hash of its key (the file doesn't name groups) */
export const slotOf = (keyB64: string): string =>
  createHash("sha256").update("umbra-list-slot:").update(Buffer.from(keyB64, "base64")).digest("base64url").slice(0, 16);

/** nonce (12) | ciphertext | tag (16), base64 */
export function encryptForGroup(keyB64: string, plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), nonce);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
}

// PKCS#8 wrapping for a raw Ed25519 seed
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** UMBRA_LIST_SIGNING_KEY: the 32-byte Ed25519 seed, as 64 hex characters */
export function signingKeyFromSeed(seedHex: string): KeyObject {
  if (!/^[0-9a-f]{64}$/i.test(seedHex)) throw new Error("the signing key should be 64 hex characters (a 32-byte Ed25519 seed)");
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" });
}

/** The raw 32-byte public key, base64: what the apps are built with (VITE_UMBRA_LIST_KEY) */
export function publicKeyOf(key: KeyObject): string {
  const jwk = createPublicKey(key).export({ format: "jwk" });
  return Buffer.from(String(jwk.x), "base64url").toString("base64");
}

// SubjectPublicKeyInfo wrapping for a raw Ed25519 public key
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** A raw 32-byte public key (base64), as apps are built with */
export function publicKeyFromRaw(b64: string): KeyObject {
  const raw = Buffer.from(b64, "base64");
  if (raw.length !== 32) throw new Error("a public key is 32 bytes, base64");
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

/**
 * A root key's word that a signing key may sign lists until `not_after` (unix seconds). `root`
 * is only there so the API can check the certificate when it starts; apps go by the keys they
 * were built with, never by what a list says about itself.
 */
export interface ListCert {
  key: string;
  not_after: number;
  root: string;
  sig: string;
}

/** What the root key signs: the signing key's public half and the date, in a form that can't be mistaken for a list */
export const certMessage = (key: string, notAfter: number): Buffer => Buffer.from(`umbra-list-key:v1:${key}:${notAfter}`, "utf8");

export function makeListCert(rootKey: KeyObject, signingPublicKey: string, notAfter: number): ListCert {
  publicKeyFromRaw(signingPublicKey); // a typo here would make a certificate for nobody
  return { key: signingPublicKey, not_after: notAfter, root: publicKeyOf(rootKey), sig: sign(null, certMessage(signingPublicKey, notAfter), rootKey).toString("base64") };
}

/** Checks a certificate (UMBRA_LIST_CERT) against the signing key it should be for; throws with what's wrong */
export function checkListCert(value: unknown, signingKey: KeyObject): ListCert {
  const c = value as Partial<ListCert> | null;
  if (!c || typeof c !== "object" || typeof c.key !== "string" || typeof c.root !== "string" || typeof c.sig !== "string" || !Number.isSafeInteger(c.not_after)) {
    throw new Error("it should be the JSON that `node src/list-cli.ts delegate` prints: {key, not_after, root, sig}");
  }
  if (c.key !== publicKeyOf(signingKey)) throw new Error("it's for a different signing key than UMBRA_LIST_SIGNING_KEY");
  let good = false;
  try {
    good = verify(null, certMessage(c.key, c.not_after!), publicKeyFromRaw(c.root), Buffer.from(c.sig, "base64"));
  } catch {
    good = false;
  }
  if (!good) throw new Error("its signature doesn't match (copied incompletely?)");
  return { key: c.key, not_after: c.not_after!, root: c.root, sig: c.sig };
}

export interface SignedList {
  payload: string;
  sig: string;
  /** The root key's certificate for the key that made `sig`, when there is one */
  cert?: { key: string; not_after: number; sig: string };
}

/**
 * The current list, kept until the servers change or five minutes pass (then a fresh date).
 * The API's /v1/list and the publisher share one, so every copy is the same file.
 */
export function backupListSource(store: Store, o: { signingKey: KeyObject; mirrors: string[]; cert?: ListCert | null; now?: () => number }): () => SignedList {
  const now = o.now ?? Date.now;
  let cache: { at: number; issuedAt: number; version: number; list: SignedList } | null = null;
  return () => {
    if (!cache || cache.version !== store.fleetVersion() || now() - cache.at > 5 * 60_000) {
      // Each list newer than the last (apps keep the newest), even two within a second
      const issuedAt = Math.max(Math.floor(now() / 1000), (cache?.issuedAt ?? 0) + 1);
      const list = buildBackupList(store, { nowSec: issuedAt, signingKey: o.signingKey, mirrors: o.mirrors, cert: o.cert });
      cache = { at: now(), issuedAt, version: store.fleetVersion(), list };
    }
    return cache.list;
  };
}

export function buildBackupList(store: Store, o: { nowSec: number; signingKey: KeyObject; mirrors: string[]; cert?: ListCert | null }): SignedList {
  const placeholder = { uuid: UUID_PLACEHOLDER, hy2Password: PASSWORD_PLACEHOLDER };
  const groups: Record<string, string> = {};
  for (const g of store.listedGroups()) {
    const key = store.groupBackupKey(g.id);
    if (!key) continue;
    const servers = g.servers.map((s) => ({ id: s.id, name: s.name, premium: s.premium, links: shareLinks(s, placeholder) }));
    groups[slotOf(key)] = encryptForGroup(key, JSON.stringify({ servers }));
  }
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      issued_at: o.nowSec,
      expires_at: o.nowSec + LIST_LIFETIME_SECONDS,
      mirrors: o.mirrors,
      onboarding: store.activeOnboarding().flatMap((s) => s.links),
      crackdown: currentCrackdown(store, o.nowSec),
      groups,
    }),
    "utf8",
  ).toString("base64");
  return {
    payload,
    sig: sign(null, Buffer.from(payload, "utf8"), o.signingKey).toString("base64"),
    ...(o.cert ? { cert: { key: o.cert.key, not_after: o.cert.not_after, sig: o.cert.sig } } : {}),
  };
}
