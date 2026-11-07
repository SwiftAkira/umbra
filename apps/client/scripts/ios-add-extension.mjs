#!/usr/bin/env node
/**
 * Adds the PacketTunnel Network Extension to the Xcode project that
 * `pnpm tauri ios init` generates, then regenerates it with XcodeGen.
 *
 *   node scripts/ios-add-extension.mjs            # after `pnpm tauri ios init`
 *   APPLE_TEAM_ID=ABCDE12345 node scripts/…       # to sign with your team
 *
 * Idempotent: running it twice is fine.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appleDir = join(root, "src-tauri", "gen", "apple");
const specPath = join(appleDir, "project.yml");
const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const team = process.env.APPLE_TEAM_ID || "";

const spec = YAML.parse(readFileSync(specPath, "utf8"));
const snippet = YAML.parse(readFileSync(join(root, "tauri-plugin-vpn", "ios", "PacketTunnel", "project-extension.yml"), "utf8"));

const appName = Object.keys(spec.targets).find(
  (k) => spec.targets[k].type === "application" && String(spec.targets[k].platform ?? "").includes("iOS"),
);
if (!appName) throw new Error("No iOS application target in project.yml");
const app = spec.targets[appName];

// 1. The extension target
const ext = snippet.targets.PacketTunnel;
ext.settings.base.PRODUCT_BUNDLE_IDENTIFIER = `${conf.identifier}.PacketTunnel`;
if (team) ext.settings.base.DEVELOPMENT_TEAM = team;
else delete ext.settings.base.DEVELOPMENT_TEAM;
spec.targets.PacketTunnel = ext;

// 2. Hook it into the existing app target (merge, don't replace)
const extras = snippet.targets.Umbra_iOS;
app.entitlements = extras.entitlements;
app.dependencies = app.dependencies ?? [];
for (const dep of extras.dependencies) {
  const key = dep.target ?? dep.sdk ?? dep.framework;
  if (!app.dependencies.some((d) => (d.target ?? d.sdk ?? d.framework) === key)) app.dependencies.push(dep);
}

// 3. Without a team (CI), build without code signing; the .ipa gets re-signed later
if (!team) {
  spec.settings = spec.settings ?? {};
  spec.settings.base = {
    ...(spec.settings.base ?? {}),
    CODE_SIGNING_ALLOWED: "NO",
    CODE_SIGNING_REQUIRED: "NO",
    CODE_SIGN_IDENTITY: "",
  };
}

writeFileSync(specPath, YAML.stringify(spec));
console.log(`✔ PacketTunnel added to ${appName} (${conf.identifier}.PacketTunnel)`);
execFileSync("xcodegen", ["generate", "--spec", specPath], { cwd: appleDir, stdio: "inherit" });
