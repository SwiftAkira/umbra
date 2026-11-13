import { describe, expect, it } from "vitest";
import fixture from "./fixtures/backup-list.json";
import { fetchLists, fillLinks, openList, readGroup } from "./backup";
import type { HttpRequest } from "../engine";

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
    const lists = await fetchLists(["https://a.example/l", "https://down.example/l", "https://fake.example/l", "https://a.example/l"], request, fixture.publicKey);
    expect(seen.sort()).toEqual(["https://a.example/l", "https://down.example/l", "https://fake.example/l"]);
    expect(lists).toHaveLength(1);
    expect(lists[0]!.issued_at).toBe(1_763_000_000);
  });
});
