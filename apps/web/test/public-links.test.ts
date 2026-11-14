import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { publicLinks, SOURCE_REPO } from "../src/public-links";

const page = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

describe("the pages' GitHub links", () => {
  it("stay as they are while the source repository is the public one", () => {
    const html = page("index.html");
    expect(publicLinks(html, undefined)).toBe(html);
    expect(publicLinks(html, "")).toBe(html);
    expect(publicLinks(html, "not a repository")).toBe(html);
  });

  it("lead to the public repository when the source is private: downloads, guides, licence, issues", () => {
    for (const name of ["index.html", "setup/index.html", "link/index.html"]) {
      const before = page(name);
      const after = publicLinks(before, "SwiftAkira/umbra-releases");
      expect(before, name).toContain(SOURCE_REPO);
      expect(after, name).not.toMatch(/github\.com\/SwiftAkira\/umbra(?![A-Za-z0-9_.-])/);
      expect(after.length - before.length, name).toBe("-releases".length * before.split(SOURCE_REPO).slice(1).length);
    }
    const home = publicLinks(page("index.html"), "SwiftAkira/umbra-releases");
    expect(home).toContain("https://github.com/SwiftAkira/umbra-releases/releases/latest/download/Umbra-Android.apk");
    expect(home).toContain("https://github.com/SwiftAkira/umbra-releases/blob/main/LICENSE.md");
    // Done twice (or with the public repository's own address in the page), nothing doubles up
    expect(publicLinks(home, "SwiftAkira/umbra-releases")).toBe(home);
  });

  it("the installer comes from the website itself, which stays public either way", () => {
    for (const name of ["index.html", "setup/index.html"]) {
      expect(page(name), name).toContain("curl -fsSL https://swiftakira.github.io/umbra/install.sh");
      expect(page(name), name).not.toContain("raw.githubusercontent.com");
    }
  });
});
