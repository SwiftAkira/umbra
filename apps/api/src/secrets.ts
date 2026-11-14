/**
 * Account numbers, tokens and ids.
 *
 * An account number is 16 random digits and is both the username and the password,
 * the way Mullvad does it: no email, no password, nothing personal. It's stored only as
 * an HMAC with a secret pepper that lives outside the database, so a leaked database
 * alone can't be used to sign in or to brute-force the numbers back.
 */
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

export const ACCOUNT_DIGITS = 16;

export function newAccountNumber(): string {
  let n = "";
  for (let i = 0; i < ACCOUNT_DIGITS; i++) n += String(randomInt(10));
  return n;
}

/** "1234 5678 9012 3456" → "1234567890123456"; null unless it's exactly 16 digits */
export function normalizeAccountNumber(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{16}$/.test(digits) ? digits : null;
}

/** "1234567890123456" → "1234 5678 9012 3456" */
export const formatAccountNumber = (digits: string): string => digits.replace(/(\d{4})(?=\d)/g, "$1 ");

export const hashAccountNumber = (pepper: string, digits: string): string =>
  createHmac("sha256", pepper).update(`account:${digits}`).digest("hex");

/** Device tokens: 256 random bits, shown once, stored as a SHA-256 (they're too random to guess) */
/**
 * Codes for adding a device to an account from one that's signed in (family, a new phone):
 * 8 characters without look-alikes (no 0/O, 1/I/L), about 40 bits, valid for minutes, single use.
 */
const LINK_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const newLinkCode = (): string => Array.from({ length: 8 }, () => LINK_ALPHABET[randomInt(LINK_ALPHABET.length)]).join("");
/** "k7pq 4xmz" or "K7PQ-4XMZ" → "K7PQ4XMZ" */
export function normalizeLinkCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-HJKMNP-Z2-9]{8}$/.test(code) ? code : null;
}
export const hashLinkCode = (pepper: string, code: string): string => createHmac("sha256", pepper).update(`link:${code}`).digest("hex");

export const newDeviceToken = (): string => `umb_${randomBytes(32).toString("base64url")}`;
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A server's own token for /agent: it only ever sees and reports for that server's group */
export const newAgentToken = (): string => `umbs_${randomBytes(32).toString("base64url")}`;

/** Single-use, short-lived: a new server trades it for its agent token (`umbra fleet enroll`) */
export const newEnrollToken = (): string => `umbe_${randomBytes(32).toString("base64url")}`;

/** Opaque ids: "acc_…", "dev_…" */
export const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString("hex")}`;

/** What the servers know a device by */
export const newUuid = (): string => randomUUID();
export const newPassword = (): string => randomBytes(16).toString("hex");

/** Compares secrets without leaking how much of them matched through timing */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
