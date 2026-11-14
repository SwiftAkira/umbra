import { describe, expect, it } from "vitest";
import fixture from "./fixtures/backup-list.json";
import { CLOCK_SKEW_SECONDS, fetchLists, fillLinks, isCurrent, openList, readGroup, safeMirrors } from "./backup";
import type { HttpRequest } from "../engine";

/** When the fixture's list was made, and until when it counts (a week) */
const ISSUED = 1_763_000_000;
const EXPIRES = ISSUED + 7 * 86400;

describe("backup server lists", () => {
  it("read a list made by the account API: signature, this group's servers, this device's credentials", async () => {
    const list = openList(fixture.list, fixture.publicKey);
    expect(list).not.toBeNull();
    expect(list!.mirrors).toEqual(["https://mirror.example/umbra-list.json"]);
    expect(list!.onboarding).toHaveLength(1);
    const servers = await readGroup(list!, fixture.groupKey);
    expect(servers!.map((s) => s.id).sort()).toEqual(["tokyo-1", "tokyo-p"]);
    expect(servers!.find((s) => s.id === "tokyo-p")!.premium).toBe(true);
    for (const s of servers!) {
      expect(s.links.join()).toContain(fixture.placeholders[0]);
      expect(fillLinks(s.links, fixture.device)).toEqual(fixture.expected[s.id as keyof typeof fixture.expected]);
    }
  });

  it("refuse anything not signed by Umbra, and other groups' parts", async () => {
    const signed = JSON.parse(fixture.list) as { payload: string; sig: string };
    const otherKey = "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr1Zgw="; // one byte different
    expect(openList(fixture.list, otherKey)).toBeNull();
    expect(openList(JSON.stringify({ ...signed, payload: signed.payload.slice(0, -4) + "AAAA" }), fixture.publicKey)).toBeNull();
    expect(openList("not json", fixture.publicKey)).toBeNull();
    expect(openList(fixture.list, "")).toBeNull();
    const list = openList(fixture.list, fixture.publicKey)!;
    expect(await readGroup(list, btoa(String.fromCharCode(...new Uint8Array(32))))).toBeNull();
  });

  it("are fetched from every mirror at once; the newest valid one wins", async () => {
    const older = fixture.list;
    const seen: string[] = [];
    const request = async (r: HttpRequest) => {
      seen.push(r.url);
      if (r.url.includes("down")) throw new Error("timeout");
      if (r.url.includes("fake")) return { status: 200, body: JSON.stringify({ payload: "e30=", sig: "AAAA" }) };
      return { status: 200, body: older };
    };
    const urls = ["https://a.example/l", "https://down.example/l", "https://fake.example/l", "https://a.example/l"];
    const lists = await fetchLists(urls, request, fixture.publicKey, ISSUED + 3600);
    expect(seen.sort()).toEqual(["https://a.example/l", "https://down.example/l", "https://fake.example/l"]);
    expect(lists).toHaveLength(1);
    expect(lists[0]!.issued_at).toBe(ISSUED);
  });

  it("are refused once expired, or when dated in the future, give or take a day for a wrong clock", async () => {
    const list = openList(fixture.list, fixture.publicKey)!;
    expect(list.expires_at).toBe(EXPIRES);
    expect(isCurrent(list, ISSUED)).toBe(true);
    expect(isCurrent(list, EXPIRES + CLOCK_SKEW_SECONDS)).toBe(true);
    expect(isCurrent(list, EXPIRES + CLOCK_SKEW_SECONDS + 1)).toBe(false);
    // A list from "the future" would beat every real one until then
    expect(isCurrent(list, ISSUED - CLOCK_SKEW_SECONDS)).toBe(true);
    expect(isCurrent(list, ISSUED - CLOCK_SKEW_SECONDS - 1)).toBe(false);

    // A mirror that serves an old copy: the app keeps what it has
    const request = async () => ({ status: 200, body: fixture.list });
    expect(await fetchLists(["https://a.example/l"], request, fixture.publicKey, EXPIRES + 2 * 86400)).toEqual([]);
    expect(await fetchLists(["https://a.example/l"], request, fixture.publicKey)).toEqual([]); // today: long expired
  });

  it("trust every key the build knows, so the signing key can be replaced", () => {
    const next = "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr1Zgw="; // another key (not this list's)
    expect(openList(fixture.list, `${next} ${fixture.publicKey}`)).not.toBeNull();
    expect(openList(fixture.list, `${fixture.publicKey},${next}`)).not.toBeNull();
    expect(openList(fixture.list, `not-a-key\n${fixture.publicKey}`)).not.toBeNull();
    expect(openList(fixture.list, `${next} not-a-key`)).toBeNull();
    expect(openList(fixture.list, " , ")).toBeNull();
  });

  it("take a list from a key that a root key vouches for, until the certificate runs out", async () => {
    // The fixture's list again, with a certificate the API's own code made: the build only knows
    // the root key (which never sits on a server), the root says who may sign and until when
    const signed = JSON.parse(fixture.list) as { payload: string; sig: string };
    const withCert = (cert: unknown) => JSON.stringify({ ...signed, cert });
    const list = openList(withCert(fixture.cert), fixture.rootKey);
    expect(list).not.toBeNull();
    expect(list!.key_until).toBe(fixture.cert.not_after);
    expect((await readGroup(list!, fixture.groupKey))!.map((s) => s.id).sort()).toEqual(["tokyo-1", "tokyo-p"]);
    // Without the certificate the root key says nothing about this list
    expect(openList(fixture.list, fixture.rootKey)).toBeNull();
    // A certificate with another date, for another key, or from a key the build doesn't know
    expect(openList(withCert({ ...fixture.cert, not_after: fixture.cert.not_after + 86400 }), fixture.rootKey)).toBeNull();
    expect(openList(withCert({ ...fixture.cert, key: fixture.rootKey }), fixture.rootKey)).toBeNull();
    expect(openList(withCert(fixture.cert), "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr1Zgw=")).toBeNull();
    expect(openList(withCert({ key: fixture.cert.key }), fixture.rootKey)).toBeNull();
    // A certificate that's there must be right, even if the build knows the signing key itself
    expect(openList(withCert({ ...fixture.cert, sig: "AAAA" }), `${fixture.rootKey} ${fixture.publicKey}`)).toBeNull();
    // The list can't give itself more time: key_until comes from the certificate alone
    expect(openList(fixture.list, fixture.publicKey)!.key_until).toBeUndefined();

    // The list's own week is long over at this point; what's tested is the key's time
    const fresh = { ...list!, issued_at: fixture.cert.not_after - 3600, expires_at: fixture.cert.not_after + 7 * 86400 };
    expect(isCurrent(fresh, fixture.cert.not_after + CLOCK_SKEW_SECONDS)).toBe(true);
    expect(isCurrent(fresh, fixture.cert.not_after + CLOCK_SKEW_SECONDS + 1)).toBe(false); // a stolen key stops here
    expect(isCurrent({ ...fresh, key_until: undefined }, fixture.cert.not_after + CLOCK_SKEW_SECONDS + 1)).toBe(true);
  });

  it("only learn mirrors that are https addresses", () => {
    const urls = [
      "https://mirror.example/umbra-list.json",
      "http://mirror.example/umbra-list.json",
      "http://192.168.1.1/admin",
      "http://127.0.0.1:8788/mirror/umbra-list.json",
      "https://user:pw@mirror.example/l",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "/relative",
      "https://a.example/ b",
    ];
    expect(safeMirrors(urls, false)).toEqual(["https://mirror.example/umbra-list.json"]);
    // Development builds also take this computer's own address (pnpm demo)
    expect(safeMirrors(urls, true)).toEqual(["https://mirror.example/umbra-list.json", "http://127.0.0.1:8788/mirror/umbra-list.json"]);
    expect(safeMirrors(Array.from({ length: 30 }, (_, i) => `https://m${i}.example/l`), false)).toHaveLength(20);
  });
});
