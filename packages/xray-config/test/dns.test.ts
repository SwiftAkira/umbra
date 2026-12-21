import { expect, it } from "vitest";
import { validDns } from "../src";

it("keeps local DNS IP-based while allowing HTTPS hostnames for secure DNS", () => {
  for (const address of ["223.5.5.5", "223.5.5.5:53", "https://223.5.5.5/dns-query", "2400:3200::1", "https://[2400:3200::1]/dns-query"])
    expect(validDns(address, true), address).toBe(true);
  for (const address of ["", "not a resolver", "256.0.0.1", "223.5.5.5:65536", "223.5.5.5:0", "12::34::", "https://dns.example/dns-query"])
    expect(validDns(address, true), address).toBe(false);
  expect(validDns("https://dns.example/dns-query", false)).toBe(true);
  expect(validDns("https://", false)).toBe(false);
  expect(validDns("1.1.1.1:53", false)).toBe(false);
});
