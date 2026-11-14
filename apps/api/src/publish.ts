/**
 * Copies the signed backup list to its mirrors: buckets on big clouds (Cloudflare R2, Backblaze
 * B2, DigitalOcean Spaces, AWS S3, …), which a censor can't block without breaking a lot else.
 * Any S3-compatible storage works: the upload is a plain PUT signed with AWS Signature V4.
 *
 * UMBRA_LIST_TARGETS (JSON): [{"url": "https://<endpoint>/<bucket>/umbra-list.json",
 *   "region": "auto", "access_key_id": "…", "secret_access_key": "…"}, …]
 *
 * The bucket must be publicly readable; its public address goes in UMBRA_LIST_MIRRORS (and the
 * app builds' VITE_UMBRA_LIST_URLS), so apps learn every mirror from any copy they find.
 */
import { createHash, createHmac } from "node:crypto";
import type { SignedList } from "./backuplist.ts";
import { logNotifier, type Notify } from "./monitor.ts";
import type { Store } from "./store.ts";

export interface ListTarget {
  /** Where to PUT the file: the S3 endpoint, bucket and object name (path style) */
  url: string;
  /** The bucket's region ("auto" for R2, e.g. "us-west-004" for B2, "us-east-1" for AWS) */
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/* AWS Signature Version 4 ----------------------------------------------------------- */

const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data, "utf8").digest();

/** RFC 3986 encoding, as SigV4 wants it: everything but A-Z a-z 0-9 - . _ ~ */
const uriEncode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** 20130524T000000Z */
export const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/**
 * The Authorization header for a request. `headers` are the ones to sign and send (names in any
 * case); they must include host, x-amz-date and x-amz-content-sha256 (S3 wants the latter).
 */
export function signV4(o: {
  method: string;
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
}): string {
  const lower = Object.entries(o.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const date = lower.find(([k]) => k === "x-amz-date")?.[1];
  if (!date || !lower.some(([k]) => k === "host")) throw new Error("signV4 needs the host and x-amz-date headers");
  const signedHeaders = lower.map(([k]) => k).join(";");
  // S3 encodes the path once, segment by segment
  const path = o.url.pathname
    .split("/")
    .map((seg) => uriEncode(decodeURIComponent(seg)))
    .join("/");
  const query = [...o.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [o.method, path || "/", query, lower.map(([k, v]) => `${k}:${v}\n`).join(""), signedHeaders, o.payloadHash].join("\n");
  const day = date.slice(0, 8);
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secretAccessKey}`, day), o.region), o.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** Uploads the list to one target; throws with the storage's answer when it refuses */
export async function putList(target: ListTarget, body: string, o: { fetch?: typeof fetch; now?: Date } = {}): Promise<void> {
  const url = new URL(target.url);
  const payloadHash = sha256Hex(body);
  const headers: Record<string, string> = {
    "cache-control": "public, max-age=300",
    "content-type": "application/json",
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate(o.now ?? new Date()),
  };
  const authorization = signV4({
    method: "PUT",
    url,
    headers,
    payloadHash,
    region: target.region,
    service: "s3",
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
  });
  // fetch sets Host itself, from the same URL
  const { host: _host, ...send } = headers;
  const res = await (o.fetch ?? fetch)(url, {
    method: "PUT",
    headers: { ...send, authorization },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`${res.status} ${text}`);
  }
}

/* The publisher ---------------------------------------------------------------------- */

/** Republish at least this often (a fresh date), and right away when the servers change */
export const PUBLISH_EVERY_MS = 60 * 60_000;
/** A failing mirror is retried this often, and alerts once after failing this long */
export const RETRY_MS = 5 * 60_000;
export const ALERT_AFTER_MS = 6 * 3600_000;

interface TargetState {
  version: number | null;
  okAt: number;
  triedAt: number;
  failingSince: number | null;
  alerted: boolean;
}

/** Where a target uploads to, without its keys (for logs and alerts) */
export const targetName = (t: ListTarget) => {
  const u = new URL(t.url);
  return `${u.host}${u.pathname}`;
};

export class ListPublisher {
  private state: Map<ListTarget, TargetState>;
  private running = false;
  private store: Store;
  private targets: ListTarget[];
  private list: () => SignedList | null;
  private notify: Notify;
  private fetch: typeof fetch;
  private now: () => number;

  constructor(
    store: Store,
    targets: ListTarget[],
    list: () => SignedList | null,
    o: { notify?: Notify; fetch?: typeof fetch; now?: () => number } = {},
  ) {
    this.store = store;
    this.targets = targets;
    this.list = list;
    this.notify = o.notify ?? logNotifier;
    this.fetch = o.fetch ?? fetch;
    this.now = o.now ?? Date.now;
    this.state = new Map(targets.map((t) => [t, { version: null, okAt: 0, triedAt: 0, failingSince: null, alerted: false }]));
  }

  /** Uploads to every mirror that's due; returns how many uploads worked */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const now = this.now();
      const version = this.store.fleetVersion();
      const due = this.targets.filter((t) => {
        const s = this.state.get(t)!;
        if (s.failingSince !== null) return now - s.triedAt >= RETRY_MS;
        return s.version !== version || now - s.okAt >= PUBLISH_EVERY_MS;
      });
      if (!due.length) return 0;
      const list = this.list();
      if (!list) return 0;
      const body = JSON.stringify(list);
      const results = await Promise.all(
        due.map(async (t) => {
          const s = this.state.get(t)!;
          s.triedAt = now;
          try {
            await putList(t, body, { fetch: this.fetch, now: new Date(now) });
            if (s.alerted) await this.notify(`✅ Backup list mirror ${targetName(t)} takes uploads again`).catch(() => undefined);
            Object.assign(s, { version, okAt: now, failingSince: null, alerted: false });
            return true;
          } catch (e) {
            s.failingSince ??= now;
            // fetch's own errors keep the reason in `cause` (ECONNREFUSED, a certificate, …)
            const cause = e instanceof Error && e.cause instanceof Error ? ` (${(e.cause as NodeJS.ErrnoException).code ?? e.cause.message})` : "";
            const why = (e instanceof Error ? e.message : String(e)) + cause;
            console.error(`backup list → ${targetName(t)}: ${why}`);
            if (!s.alerted && now - s.failingSince >= ALERT_AFTER_MS) {
              s.alerted = true;
              await this.notify(`⚠️ Backup list mirror ${targetName(t)} has refused uploads for 6 hours: ${why}`).catch(() => undefined);
            }
            return false;
          }
        }),
      );
      return results.filter(Boolean).length;
    } finally {
      this.running = false;
    }
  }
}

/** Checks every minute (uploads only when due) */
export function startPublisher(p: ListPublisher): NodeJS.Timeout {
  void p.tick().catch(() => undefined);
  const timer = setInterval(() => void p.tick().catch(() => undefined), 60_000);
  timer.unref();
  return timer;
}
