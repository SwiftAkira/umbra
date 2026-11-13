import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseListTargets } from "../src/config.ts";
import { ALERT_AFTER_MS, ListPublisher, PUBLISH_EVERY_MS, putList, RETRY_MS, signV4, type ListTarget } from "../src/publish.ts";
import { Store } from "../src/store.ts";

// AWS's worked examples for S3 (Signature Version 4, "Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk")
const AWS = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "s3" };
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const sig = (auth: string) => /Signature=([0-9a-f]{64})$/.exec(auth)?.[1];

describe("Signature V4", () => {
  it("matches AWS's GET Object example", () => {
    const auth = signV4({
      ...AWS,
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { Host: "examplebucket.s3.amazonaws.com", Range: "bytes=0-9", "x-amz-content-sha256": EMPTY, "x-amz-date": "20130524T000000Z" },
      payloadHash: EMPTY,
    });
    expect(auth).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("matches AWS's PUT Object example (a path that needs encoding)", () => {
    const body = "Welcome to Amazon S3.";
    const hash = createHash("sha256").update(body).digest("hex");
    expect(hash).toBe("44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
    const auth = signV4({
      ...AWS,
      method: "PUT",
      url: new URL("https://examplebucket.s3.amazonaws.com/test$file.text"),
      headers: {
        Host: "examplebucket.s3.amazonaws.com",
        Date: "Fri, 24 May 2013 00:00:00 GMT",
        "x-amz-date": "20130524T000000Z",
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
        "x-amz-content-sha256": hash,
      },
      payloadHash: hash,
    });
    expect(sig(auth)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
    expect(auth).toContain("SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,");
  });

  it("matches AWS's GET Bucket Lifecycle and List Objects examples (query strings)", () => {
    const headers = { Host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": EMPTY, "x-amz-date": "20130524T000000Z" };
    const lifecycle = signV4({ ...AWS, method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?lifecycle"), headers, payloadHash: EMPTY });
    expect(sig(lifecycle)).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
    const list = signV4({ ...AWS, method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"), headers, payloadHash: EMPTY });
    expect(sig(list)).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

const TARGET: ListTarget = {
  url: "https://acc123.r2.cloudflarestorage.com/umbra-lists/umbra-list.json",
  region: "auto",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secret-example",
};

type Put = { url: string; headers: Record<string, string>; body: string };
function fakeStorage() {
  const puts: Put[] = [];
  let failing = false;
  const fetch = (async (url: URL, init: RequestInit) => {
    puts.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
    return failing ? new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }) : new Response("", { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { puts, fetch, fail: (f: boolean) => (failing = f) };
}

describe("uploading the list", () => {
  it("PUTs the file, signed, with its content type and caching", async () => {
    const s = fakeStorage();
    await putList(TARGET, '{"payload":"x","sig":"y"}', { fetch: s.fetch, now: new Date("2026-11-13T10:00:00Z") });
    const [put] = s.puts;
    expect(put!.url).toBe(TARGET.url);
    expect(put!.body).toBe('{"payload":"x","sig":"y"}');
    expect(put!.headers).toMatchObject({
      "content-type": "application/json",
      "cache-control": "public, max-age=300",
      "x-amz-date": "20261113T100000Z",
      "x-amz-content-sha256": createHash("sha256").update('{"payload":"x","sig":"y"}').digest("hex"),
    });
    expect(put!.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261113\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(put!.headers).not.toHaveProperty("host"); // fetch sets it from the URL
  });

  it("says what the storage answered when it refuses", async () => {
    const s = fakeStorage();
    s.fail(true);
    await expect(putList(TARGET, "{}", { fetch: s.fetch })).rejects.toThrow("403 <Error><Code>AccessDenied</Code></Error>");
  });
});

describe("the publisher", () => {
  function setup() {
    const store = new Store(":memory:");
    const s = fakeStorage();
    let clock = Date.parse("2026-11-13T10:00:00Z");
    let n = 0;
    const alerts: string[] = [];
    const p = new ListPublisher(store, [TARGET], () => ({ payload: `list-${++n}`, sig: "s" }), {
      fetch: s.fetch,
      now: () => clock,
      notify: async (m) => void alerts.push(m),
    });
    return { store, s, p, alerts, tick: (ms = 0) => ((clock += ms), p.tick()) };
  }
  const server = (store: Store, id: string) =>
    store.upsertServer(
      { id, groupId: "g1", name: id, host: "198.51.100.7", port: 443, realitySni: "www.example.com", realityPbk: "k", realitySid: "ab", xhttpPath: "/x", hy2Obfs: "o", hy2Pin: "p", hopPorts: null, premium: false, active: true },
      "g1",
      0,
    );

  it("uploads at once, again when the servers change, and otherwise hourly", async () => {
    const t = setup();
    expect(await t.tick()).toBe(1);
    expect(await t.tick(60_000)).toBe(0); // nothing changed
    server(t.store, "s1");
    expect(await t.tick(60_000)).toBe(1);
    expect(await t.tick(PUBLISH_EVERY_MS - 60_000)).toBe(0);
    expect(await t.tick(60_000)).toBe(1); // an hour since the last upload
    expect(t.s.puts.map((p) => JSON.parse(p.body).payload)).toEqual(["list-1", "list-2", "list-3"]);
  });

  it("retries a mirror that refuses, alerts once after 6 hours, and says when it's back", async () => {
    const t = setup();
    t.s.fail(true);
    expect(await t.tick()).toBe(0);
    expect(await t.tick(60_000)).toBe(0);
    expect(t.s.puts).toHaveLength(1); // retried only every few minutes
    for (let ms = 0; ms < ALERT_AFTER_MS; ms += RETRY_MS) await t.tick(RETRY_MS);
    await t.tick(RETRY_MS);
    expect(t.alerts).toEqual([expect.stringContaining("acc123.r2.cloudflarestorage.com/umbra-lists/umbra-list.json has refused uploads for 6 hours: 403")]);
    expect(t.alerts[0]).not.toContain("secret-example");
    t.s.fail(false);
    expect(await t.tick(RETRY_MS)).toBe(1);
    expect(t.alerts[1]).toContain("takes uploads again");
  });

  it("is configured with JSON, and checks it", () => {
    expect(
      parseListTargets(JSON.stringify([{ url: TARGET.url, region: "auto", access_key_id: "AKIDEXAMPLE", secret_access_key: "secret-example" }])),
    ).toEqual([TARGET]);
    expect(parseListTargets("")).toEqual([]);
    expect(() => parseListTargets("{")).toThrow("isn't valid JSON");
    expect(() => parseListTargets('[{"url":"http://x.example/b/f","region":"auto","access_key_id":"a","secret_access_key":"b"}]')).toThrow(".url");
    expect(() => parseListTargets('[{"url":"https://x.example/b/f","region":"Auto!","access_key_id":"a","secret_access_key":"b"}]')).toThrow(".region");
    expect(() => parseListTargets('[{"url":"https://x.example/b/f","region":"auto"}]')).toThrow("access_key_id");
  });
});
